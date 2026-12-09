/**
 * background.js —— MV3 service worker
 *
 * 职责：
 * 1. 全局拦截：任何新标签 / 主框架导航若为 raw.gitcode.com 的 *.html(htm) 链接，
 *    则转入 browser-in-browser 工具页渲染，并移除/替换被拦截的原生 tab。
 * 2. 就近落入：opener 是工具实例 → 落入它；否则最近活跃的工具实例；都没有则新开。
 * 3. 地址栏跟踪中继：接收 content.js 上报的 frame URL，按 (tabId, frameId) 记住
 *    内部 tab 的 token，转发给宿主工具页（跨 frame 导航后 token 也能续上）。
 */

const RAW_HOST = "raw.gitcode.com";
const TOOL_PAGE = "index.html";
const TOOL_URL = chrome.runtime.getURL(TOOL_PAGE);
const GIT_HOSTS = ["gitcode.com", ".gitcode.com"];

/** raw.gitcode.com 上路径以 .html/.htm 结尾的 URL */
function isRawHtmlUrl(u) {
  try {
    const url = new URL(u);
    return (
      url.protocol === "https:" &&
      url.hostname === RAW_HOST &&
      /\.html?$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** 是否是 browser-in-browser 工具页（扩展页或 file:// 打开的同名页面） */
function isToolUrl(u) {
  return (
    typeof u === "string" &&
    ((u.startsWith("chrome-extension://") && u.endsWith("/" + TOOL_PAGE)) ||
      (u.startsWith("file://") && u.endsWith("/" + TOOL_PAGE)))
  );
}

/** 已处理过的被拦截 tab id，防止 onCreated/onUpdated 重复触发 */
const handled = new Set();
/** tabId:frameId -> 内部 tab token（用于跨 frame 导航后的地址栏跟踪） */
const frameTokens = new Map();

chrome.tabs.onRemoved.addListener((tabId) => {
  handled.delete(tabId);
  for (const key of frameTokens.keys()) {
    if (key.startsWith(tabId + ":")) frameTokens.delete(key);
  }
});

/* ---------------- 动态规则镜像（自愈） ----------------
 * 与 rules.json 中的静态规则相同。每次 service worker 启动时重新注册，
 * 即使静态规则因故未更新（Chrome 缓存、重载不生效等）也能保证规则生效。
 * 动态/静态规则重复应用同一修改是幂等的，无冲突。
 */
const MIRROR_RULES = [
  {
    id: 101,
    priority: 1,
    action: {
      type: "modifyHeaders",
      responseHeaders: [
        { header: "Content-Type", operation: "set", value: "text/html; charset=utf-8" },
      ],
    },
    condition: {
      regexFilter: "^https://raw\\.gitcode\\.com/.+\\.html?(\\?|#|$)",
      resourceTypes: ["main_frame", "sub_frame"],
    },
  },
  {
    id: 102,
    priority: 1,
    action: {
      type: "modifyHeaders",
      responseHeaders: [
        { header: "X-Frame-Options", operation: "remove" },
        { header: "Content-Security-Policy", operation: "remove" },
      ],
    },
    condition: {
      urlFilter: "||gitcode.com/",
      resourceTypes: ["main_frame", "sub_frame"],
    },
  },
  {
    id: 103,
    priority: 1,
    action: {
      type: "block",
    },
    condition: {
      regexFilter: "^https://gitcode\\.com/(sw|service-worker)\\.js",
    },
  },
];

try {
  chrome.declarativeNetRequest
    .updateDynamicRules({
      removeRuleIds: MIRROR_RULES.map((r) => r.id),
      addRules: MIRROR_RULES,
    })
    .catch((e) => console.error("动态规则注册失败", e));
} catch (e) {
  console.error("动态规则注册异常", e);
}

/* ---------------- 登录态 Cookie 注入 ----------------
 * 工具页（chrome-extension:// 源）里的跨站 iframe 默认不带
 * SameSite=Lax/Strict 的 Cookie，gitcode 的登录态在 iframe 中不可见，
 * 登录后才能看的仓库/受限仓库（如 wikishare）会 403。
 *
 * 解法：用 chrome.cookies 读取 gitcode 会话 Cookie，通过 DNR 会话规则
 * （ID 105）对发往 gitcode.com 的请求强制 set Cookie 头。
 * - 覆盖 main_frame/sub_frame/xmlhttprequest 等全部资源类型
 *   （iframe 内 SPA 的 XHR 也能拿到登录态）
 * - cookie 变化（登录/登出/续期）时自动刷新规则
 * - 用户正常浏览 gitcode.com 的顶层请求本来就在发送同一批 cookie，
 *   覆盖为相同值无副作用；iframe 中的请求则因此获得登录态
 */
const COOKIE_RULE_ID = 105;

async function refreshCookieRule() {
  if (!chrome.cookies) return;
  try {
    const all = [];
    for (const domain of GIT_HOSTS) {
      const list = await chrome.cookies.getAll({ domain });
      all.push(...list);
    }
    // 按 (name, domain, path) 去重（domain 与 .domain 两次查询会重叠）
    const seen = new Map();
    for (const c of all) seen.set(c.name + "|" + c.domain + "|" + c.path, c);
    const cookieHeader = [...seen.values()]
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");

    const rules = cookieHeader
      ? [
          {
            id: COOKIE_RULE_ID,
            priority: 1,
            action: {
              type: "modifyHeaders",
              requestHeaders: [
                { header: "Cookie", operation: "set", value: cookieHeader },
              ],
            },
            condition: {
              urlFilter: "||gitcode.com/",
              resourceTypes: [
                "main_frame",
                "sub_frame",
                "xmlhttprequest",
                "script",
                "stylesheet",
                "image",
                "font",
                "media",
                "websocket",
                "webbundle",
                "other",
              ],
            },
          },
        ]
      : [];

    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [COOKIE_RULE_ID],
      addRules: rules,
    });
    console.log(
      "[bib] cookie 规则已刷新：" +
        (cookieHeader ? seen.size + " 条 cookie" : "无 cookie（未登录）")
    );
  } catch (e) {
    console.error("cookie 规则刷新失败", e);
  }
}

// SW 启动 + cookie 变化（登录/登出/续期）时刷新
refreshCookieRule();
if (chrome.cookies && chrome.cookies.onChanged) {
  chrome.cookies.onChanged.addListener((change) => {
    const d = change.cookie.domain || "";
    if (d === "gitcode.com" || d.endsWith(".gitcode.com")) {
      refreshCookieRule();
    }
  });
}

/* ---------------- 拦截 ---------------- */

chrome.tabs.onCreated.addListener((tab) => {
  maybeIntercept(tab, "created").catch(console.error);
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  // 只关心主框架 URL 变化（change.url / pendingUrl 出现时）
  if (change.url || change.pendingUrl) {
    maybeIntercept(tab, "updated").catch(console.error);
  }
});

async function maybeIntercept(tab, via) {
  if (!tab || typeof tab.id !== "number" || handled.has(tab.id)) return;
  const url = tab.pendingUrl || tab.url || "";
  if (!isRawHtmlUrl(url)) return;
  handled.add(tab.id);
  console.log("[bib] maybeIntercept via=" + via, url.slice(0, 90), "openerTabId=" + tab.openerTabId);
  const toolUrl = TOOL_URL + "#open=" + encodeURIComponent(url);

  // 若新标签是由某个工具实例（含其 iframe 内的页面）通过 window.open / _blank
  // 打开的：无论 URL 是创建时就有（created）还是转场后才出现（updated，
  // Chrome 157 中 window.open(RAW) 的标签页会先以 about:blank 创建），
  // 都优先“就近落入”该工具实例，而不是另开工具页。
  if (typeof tab.openerTabId === "number") {
    try {
      const opener = await chrome.tabs.get(tab.openerTabId);
      if (isToolUrl(opener.url)) {
        await chrome.tabs.sendMessage(opener.id, { type: "bib:open-raw", url });
        await chrome.tabs.update(opener.id, { active: true });
        try {
          await chrome.windows.update(opener.windowId, { focused: true });
        } catch {}
        try {
          await chrome.tabs.remove(tab.id);
        } catch {}
        return;
      }
    } catch {
      /* opener 可能已关闭；继续后续路径 */
    }
  }

  if (via === "updated") {
    // 主框架导航进入 raw HTML（地址栏直达、本 tab 内链接跳转等）：
    // 原地把该标签页替换为工具页，由工具页渲染 raw HTML
    try {
      await chrome.tabs.update(tab.id, { url: toolUrl });
    } catch {
      /* tab 可能已消失 */
    }
    return;
  }

  // 新建标签页（window.open / target=_blank / 中键 / Ctrl+点击 等）：
  // 按“就近落入”原则选择工具实例
  let target = await findToolTab(tab.openerTabId);
  console.log("[bib] created 路径 target=", target ? target.id + " " + String(target.url).slice(0, 60) : "null");

  if (target) {
    try {
      // 通知工具页在 tabbar 中新开一个内部 tab
      await chrome.tabs.sendMessage(target.id, { type: "bib:open-raw", url });
      await chrome.tabs.update(target.id, { active: true });
      try {
        await chrome.windows.update(target.windowId, { focused: true });
      } catch {}
    } catch {
      // 工具页可能还没加载完（无监听者），回退为直接新建
      target = null;
    }
  }

  if (!target) {
    // 没有可用的工具实例：新建一个工具标签页，用 hash 携带初始 raw URL
    await chrome.tabs.create({ url: toolUrl });
  }

  // 移除被拦截的原生标签页
  try {
    await chrome.tabs.remove(tab.id);
  } catch {}
}

/** 就近寻找工具实例：opener 优先 → 活跃的优先 → 最近访问的优先 */
async function findToolTab(openerTabId) {
  if (typeof openerTabId === "number") {
    try {
      const opener = await chrome.tabs.get(openerTabId);
      if (isToolUrl(opener.url)) return opener;
    } catch {}
  }
  let all;
  try {
    all = await chrome.tabs.query({ url: "chrome-extension://*/" + TOOL_PAGE });
  } catch {
    return null;
  }
  if (!all.length) return null;
  const active = all.find((t) => t.active);
  if (active) return active;
  return all
    .slice()
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
}

/* ---------------- 工具栏按钮：打开 / 聚焦工具页 ---------------- */

chrome.action.onClicked.addListener(async () => {
  try {
    const t = await findToolTab();
    if (t) {
      await chrome.tabs.update(t.id, { active: true });
      try {
        await chrome.windows.update(t.windowId, { focused: true });
      } catch {}
      return;
    }
    await chrome.tabs.create({ url: TOOL_URL });
  } catch (e) {
    console.error(e);
  }
});

/* ---------------- 地址栏跟踪中继 ---------------- */

/* ---------------- gitcode Service Worker 缓存修复 ----------------
 * gitcode 注册的 sw.js 会用自己的缓存应答 iframe 文档请求（带原始
 * X-Frame-Options），完全绕过 DNR 头修改，导致 iframe 被拒。
 * 修复：开一个隐藏后台 tab，由 content script 注销 SW + 清空其
 * CacheStorage（旧缓存条目带有被污染的响应头），然后关闭 tab。
 */
let cleanupInFlight = null;
let lastCleanupAt = 0;

async function cleanupGitcodeSw() {
  const tab = await chrome.tabs.create({
    url: "https://gitcode.com/?_bibswclean=" + Date.now(),
    active: false,
  });
  // 等 tab 加载完成（SW 可能让页面秒开，无所谓，content script 能跑就行）
  await new Promise((resolve) => {
    const listener = (tabId, info) => {
      if (tabId === tab.id && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    setTimeout(resolve, 20000); // 兑底超时
  });
  let result = { ok: false, error: "content script 无响应" };
  for (let i = 0; i < 3; i++) {
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: "bib:cleanup-sw" });
      if (r && typeof r.ok === "boolean") {
        result = r;
        break;
      }
    } catch {}
    await new Promise((r2) => setTimeout(r2, 800));
  }
  try {
    await chrome.tabs.remove(tab.id);
  } catch {}
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return;

  // 工具页请求修复 gitcode SW 缓存（30 秒冷却，避免慢加载误判时反复开隐藏 tab）
  if (msg.type === "bib:repair-sw") {
    if (Date.now() - lastCleanupAt < 30000) {
      sendResponse({ ok: true, skipped: true, reason: "recently repaired" });
      return;
    }
    if (!cleanupInFlight) {
      cleanupInFlight = cleanupGitcodeSw()
        .then((r) => {
          lastCleanupAt = Date.now();
          return r;
        })
        .finally(() => {
          cleanupInFlight = null;
        });
    }
    cleanupInFlight.then(sendResponse);
    return true; // 异步响应
  }

  // 地址栏跟踪中继
  if (msg.type === "bib:frame-href" && sender.tab) {
    const key = sender.tab.id + ":" + sender.frameId;
    const m = /[#&]bib=([^&]+)/.exec(msg.href || "");
    if (m) frameTokens.set(key, m[1]);
    const token = m ? m[1] : frameTokens.get(key);

    if (token) {
      chrome.tabs
        .sendMessage(sender.tab.id, {
          type: "bib:frame-location",
          url: msg.href,
          token,
        })
        .catch(() => {});
    }
  }
});
