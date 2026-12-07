/**
 * app.js —— browser-in-browser 工具页逻辑
 *
 * 双模式：
 * - 扩展模式（在 chrome-extension:// 页面中打开）：chrome.runtime 可用。
 *   支持全局拦截回调（bib:open-raw）与地址栏跟踪（bib:frame-location）。
 * - 独立模式（直接双击 index.html 打开）：无扩展 API，功能降级
 *   （无法拦截新标签、无法跟踪 iframe 内导航；raw HTML 因 Content-Type
 *   为 text/plain 且无 CORS，只能显示纯文本）。
 */

const HAS_EXT = !!(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);

/** 地址栏下拉的快捷地址（可按需增删） */
const QUICK_URLS = [
  {
    title: "Cangjie 语言提案 · proposals",
    url: "https://gitcode.com/Cangjie/proposal/tree/main/proposals",
  },
  {
    title: "CangjiePL · wikishare",
    url: "https://gitcode.com/CangjiePL/wikishare",
  },
];

const tabsEl = document.getElementById("tabs");
const newBtn = document.getElementById("newtab");
const reloadBtn = document.getElementById("reload");
const addrEl = document.getElementById("addr");
const modeEl = document.getElementById("mode");
const viewportEl = document.getElementById("viewport");
const edgeEl = document.getElementById("edge-trigger");

/** @type {{id:string,title:string,url:string,token:string,frame:HTMLIFrameElement,el:HTMLElement}[]} */
const tabs = [];
let activeId = null;
let seq = 0;

/* ---------------- 工具函数 ---------------- */

function normalizeUrl(input) {
  const s = (input || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  // 其它自定义 scheme 原样保留，否则补 https://
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  return "https://" + s;
}

/** 给 URL 盖上内部 tab 的 token，并对 gitcode 域名加缓存穿透参数
 * （规避磁盘缓存 / 304 重验证响应绕过 DNR 头修改的潜在行为） */
function stampToken(url, token) {
  if (!/^https?:/i.test(url)) return url;
  let base = url.split("#")[0];
  try {
    const u = new URL(base);
    const h = u.hostname;
    if (h === "gitcode.com" || h.endsWith(".gitcode.com")) {
      u.searchParams.set("_bibts", String(Date.now()));
      base = u.toString();
    }
  } catch {}
  return base + "#bib=" + token;
}

/** 展示用 URL：去掉 token 与缓存穿透参数 */
function displayUrl(url) {
  let u = (url || "").replace(/#bib=[^&]*/, "");
  u = u.replace(/[?&]_bibts=\d+/g, "");
  u = u.replace(/\?$/, "");
  return u || url;
}

function guessTitle(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1];
    let name = last ? last : u.hostname;
    try {
      name = decodeURIComponent(name);
    } catch {}
    if (name === u.hostname) return u.hostname;
    return name;
  } catch {
    return url || "新标签页";
  }
}

function isRenderableRawHtml(url) {
  try {
    const u = new URL(url);
    return (
      u.hostname === "raw.gitcode.com" && /\.html?$/i.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/* ---------------- 内部 tab 管理 ---------------- */

/* 沉浸模式（solo）：拦截自动新建的工具页（#open=...）只渲染单个 HTML，
 * 不显示 tabbar/地址栏；一旦内部 tab 多于 1 个则自动恢复完整界面（不可逆），
 * 鼠标移到顶部边缘可随时临时呼出界面。 */
let soloMode = false;

function updateSoloMode() {
  if (tabs.length > 1) soloMode = false;
  document.body.classList.toggle("solo", soloMode && tabs.length <= 1);
}

function createTab(url, { activate = true } = {}) {
  const id = "tab-" + ++seq;
  const token = "t" + seq + "-" + Math.random().toString(36).slice(2, 8);
  const title = url ? guessTitle(url) : "新标签页";

  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.id = id;
  el.innerHTML =
    '<span class="t"></span><button class="x" title="关闭标签页">&times;</button>';
  el.querySelector(".t").textContent = title;
  el.addEventListener("click", () => activateTab(id));
  el.querySelector(".x").addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(id);
  });
  tabsEl.appendChild(el);

  const frame = document.createElement("iframe");
  frame.className = "frame";
  frame.dataset.id = id;
  // sandbox：保留正常功能所需权限，但禁止 iframe 内页面用 top.location 破框劫持工具页
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-popups " +
      "allow-popups-to-escape-sandbox allow-downloads allow-modals " +
      "allow-pointer-lock allow-presentation"
  );
  if (url) frame.src = stampToken(url, token);
  viewportEl.appendChild(frame);

  // 空白标签页占位提示
  const ph = document.createElement("div");
  ph.className = "frame-ph";
  ph.innerHTML =
    '<div class="ph-icon">🗃?</div>' +
    '<div class="ph-text">空白标签页<br>在地址栏输入网址并回车，<br>或点击输入框从快捷地址列表选择</div>';
  viewportEl.appendChild(ph);

  const tab = { id, title, url: url || "", token, frame, ph, el };
  tabs.push(tab);

  if (activate) activateTab(id);
  if (url) armWatchdog(url, token);
  updateSoloMode();
  return tab;
}

function activateTab(id) {
  activeId = id;
  for (const t of tabs) {
    const on = t.id === id;
    t.el.classList.toggle("active", on);
    // 有 URL 的 tab 显示 iframe；空白 tab 显示占位提示
    const showFrame = on && !!t.url;
    t.frame.classList.toggle("active", showFrame);
    t.ph.classList.toggle("active", on && !t.url);
  }
  const tab = tabs.find((t) => t.id === id);
  addrEl.value = tab ? displayUrl(tab.url) : "";
  document.title = (tab ? tab.title + " - " : "") + "Browser-in-Browser";
}

/* ---------------- 加载看门狗（诊断 iframe 被拒） ----------------
 * gitcode 域页面加载成功时，content.js 会上报 bib:frame-location。
 * 若 8 秒内没有收到对应 token 的上报，大概率是 iframe 被拒
 * （反嵌规则未生效 / Chrome 版本限制），给出诊断提示。
 */
const watchdogs = new Map(); // token -> timer
const repairs = new Map(); // token -> 已自动修复次数
let repairPromise = null;
let badgeTimer = null;

function resetBadge() {
  if (!HAS_EXT) {
    renderModeBadge();
    return;
  }
  const v = chrome.runtime.getManifest().version;
  modeEl.textContent = "扩展模式 v" + v;
  modeEl.className = "ok";
  modeEl.title = "已连接扩展：全局拦截 raw.gitcode.com *.html 新标签并渲染；点击查看诊断";
}

/** 请 background 清理 gitcode SW 污染缓存（去重并发） */
function repairGitcodeSw() {
  if (!repairPromise) {
    repairPromise = chrome.runtime
      .sendMessage({ type: "bib:repair-sw" })
      .catch((e) => ({ ok: false, error: e && e.message }))
      .finally(() => {
        setTimeout(() => (repairPromise = null), 2000);
      });
  }
  return repairPromise;
}

function armWatchdog(url, token) {
  if (!HAS_EXT) return;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {}
  const isGit = host === "gitcode.com" || host.endsWith(".gitcode.com");
  disarmWatch(token);
  if (!isGit) return;
  watchdogs.set(
    token,
    setTimeout(async () => {
      watchdogs.delete(token);
      const tab = tabs.find((t) => t.token === token);

      // 第一次失败：自动修复 gitcode SW 污染缓存后重试
      if (!repairs.has(token)) {
        repairs.set(token, true);
        modeEl.textContent = "⚠ gitcode 页面加载超时，正在自动修复（清理其 SW 缓存）…";
        modeEl.className = "warn";
        try {
          await repairGitcodeSw();
        } catch {}
        if (tab && tabs.includes(tab)) {
          // 重新加载该内部 tab 的 iframe（带新的缓存穿透参数）
          tab.frame.src = stampToken(tab.url, tab.token);
          armWatchdog(tab.url, token);
        }
        return;
      }

      // 修复后仍失败：给出诊断提示
      modeEl.textContent = "⚠ iframe 加载未响应（自动修复无效）";
      modeEl.className = "warn";
      modeEl.title =
        "自动清理 gitcode Service Worker 缓存后仍失败。" +
        "请点角标打开诊断面板、点「重新探测」并复制结果反馈给开发者。";
    }, 12000)
  );
}

function disarmWatch(token) {
  const t = watchdogs.get(token);
  if (t) {
    clearTimeout(t);
    watchdogs.delete(token);
    repairs.delete(token); // 成功加载后允许未来再次自动修复
    if (!watchdogs.size) {
      // 全部加载成功后恢复角标（延迟，避免闪烁）
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(resetBadge, 800);
    }
  }
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  disarmWatch(tab.token);
  tab.frame.remove();
  tab.ph.remove();
  tab.el.remove();
  if (activeId === id) {
    if (tabs.length) {
      activateTab(tabs[Math.min(idx, tabs.length - 1)].id);
    } else {
      if (soloMode) soloMode = false; // 沉浸页关闭唯一 tab 后恢复完整界面
      createTab(); // 关掉最后一个 tab 时自动开一个空白 tab
    }
  }
  updateSoloMode();
}

function navigateActiveTab(rawInput) {
  const url = normalizeUrl(rawInput);
  const tab = tabs.find((t) => t.id === activeId);
  if (!url || !tab) return;
  tab.url = url;
  tab.title = guessTitle(url);
  tab.el.querySelector(".t").textContent = tab.title;
  tab.frame.src = stampToken(url, tab.token);
  // 从空白占位切换到 iframe 内容
  tab.ph.classList.remove("active");
  if (tab.id === activeId) {
    tab.frame.classList.add("active");
  }
  addrEl.value = displayUrl(url);
  document.title = tab.title + " - Browser-in-Browser";
  armWatchdog(url, tab.token);
}

function reloadActiveTab() {
  const tab = tabs.find((t) => t.id === activeId);
  if (!tab || !tab.frame.src) return;
  // 重新赋值 src 触发重载（跨域 iframe 无法调用其内部 reload）
  tab.frame.src = tab.frame.src;
}

/* ---------------- 事件绑定 ---------------- */

newBtn.addEventListener("click", () => createTab());
reloadBtn.addEventListener("click", reloadActiveTab);

/* ---------------- 地址栏快捷地址下拉 ---------------- */

const addrMenu = document.getElementById("addr-menu");
let menuItems = [];
let menuIndex = -1;

function hideAddrMenu() {
  addrMenu.hidden = true;
  menuIndex = -1;
}

function highlightAddrMenu() {
  const children = addrMenu.children;
  for (let i = 0; i < children.length; i++) {
    children[i].classList.toggle("hl", i === menuIndex);
  }
}

function renderAddrMenu(filter) {
  const q = (filter || "").trim().toLowerCase();
  menuItems = QUICK_URLS.filter(
    (it) => !q || it.title.toLowerCase().includes(q) || it.url.toLowerCase().includes(q)
  );
  addrMenu.innerHTML = "";
  menuIndex = -1;
  if (!menuItems.length) {
    hideAddrMenu();
    return;
  }
  for (const it of menuItems) {
    const d = document.createElement("div");
    d.className = "addr-item";
    d.innerHTML = '<div class="t1"></div><div class="t2"></div>';
    d.querySelector(".t1").textContent = it.title;
    d.querySelector(".t2").textContent = displayUrl(it.url);
    // mousedown + preventDefault：避免输入框先 blur 导致点击丢失
    d.addEventListener("mousedown", (e) => {
      e.preventDefault();
      pickAddrItem(it);
    });
    addrMenu.appendChild(d);
  }
  addrMenu.hidden = false;
}

function pickAddrItem(it) {
  hideAddrMenu();
  navigateActiveTab(it.url);
  addrEl.blur();
}

addrEl.addEventListener("focus", () => {
  addrEl.select();
  renderAddrMenu(addrEl.value);
});
addrEl.addEventListener("input", () => renderAddrMenu(addrEl.value));
addrEl.addEventListener("blur", () => setTimeout(hideAddrMenu, 150));

addrEl.addEventListener("keydown", (e) => {
  const open = !addrMenu.hidden;
  if (open && e.key === "ArrowDown") {
    e.preventDefault();
    menuIndex = Math.min(menuIndex + 1, menuItems.length - 1);
    highlightAddrMenu();
    return;
  }
  if (open && e.key === "ArrowUp") {
    e.preventDefault();
    menuIndex = Math.max(menuIndex - 1, 0);
    highlightAddrMenu();
    return;
  }
  if (e.key === "Enter") {
    if (open && menuIndex >= 0 && menuItems[menuIndex]) {
      pickAddrItem(menuItems[menuIndex]);
    } else {
      hideAddrMenu();
      navigateActiveTab(addrEl.value);
      addrEl.blur();
    }
  } else if (e.key === "Escape") {
    hideAddrMenu();
    addrEl.blur();
  }
});

/* ---------------- 扩展模式：拦截回调 + 地址栏跟踪 ---------------- */

if (HAS_EXT) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg.type !== "string") return;

    // background 拦截到 raw HTML 新标签 → 在工具内新开一个内部 tab
    if (msg.type === "bib:open-raw" && typeof msg.url === "string") {
      console.log("[bib] 工具页收到 open-raw", msg.url.slice(0, 80));
      createTab(msg.url);
      return;
    }

    // 某 iframe 加载完成 → 按 token 定位内部 tab，更新地址栏/标题
    if (msg.type === "bib:frame-location" && typeof msg.token === "string") {
      disarmWatch(msg.token);
      const tab = tabs.find((t) => t.token === msg.token);
      if (tab && typeof msg.url === "string") {
        tab.url = msg.url;
        tab.title = guessTitle(displayUrl(msg.url));
        tab.el.querySelector(".t").textContent = tab.title;
        if (tab.id === activeId) {
          addrEl.value = displayUrl(tab.url);
          document.title = tab.title + " - Browser-in-Browser";
        }
      }
    }
  });
}

/* ---------------- 状态角标 ---------------- */

/* 沉浸模式呼出：鼠标接近顶部边缘 → 临时显示界面；
 * 移入内容区/点击内容/超时后自动收起（真实鼠标用 mouseleave 即时收起，
 * 超时兑底覆盖无头合成事件不触发 leave 的情况） */
let peekTimer = null;

function showPeek() {
  document.body.classList.add("peek");
  clearTimeout(peekTimer);
  peekTimer = setTimeout(hidePeek, 4000);
}

function hidePeek() {
  document.body.classList.remove("peek");
  clearTimeout(peekTimer);
}

const barsEl = [document.getElementById("tabstrip"), document.getElementById("toolbar")];

edgeEl.addEventListener("mouseenter", showPeek);
edgeEl.addEventListener("mouseleave", (e) => {
  // 若移入的是 tabbar/地址栏本体，保持呼出
  const rt = e.relatedTarget;
  if (rt && barsEl.some((b) => b === rt || b.contains(rt))) return;
  hidePeek();
});
barsEl.forEach((b) =>
  b.addEventListener("mouseleave", (e) => {
    const rt = e.relatedTarget;
    if (rt && (edgeEl === rt || edgeEl.contains(rt))) return;
    hidePeek();
  })
);
viewportEl.addEventListener("click", hidePeek);
document.addEventListener("mousemove", (e) => {
  // 指针已明显离开顶部区域（如进入 iframe 内容）→ 收起
  if (document.body.classList.contains("peek") && e.clientY > 90) hidePeek();
});

function renderModeBadge() {
  if (HAS_EXT) {
    const v = chrome.runtime.getManifest().version;
    modeEl.textContent = "扩展模式 v" + v;
    modeEl.className = "ok";
    modeEl.title = "点击查看诊断信息";
    return;
  }
  modeEl.textContent = "独立模式";
  modeEl.className = "warn";
  modeEl.title =
    "未加载扩展：无法拦截新标签、无法跟踪 iframe 内导航；" +
    "raw.gitcode.com 的 HTML 因 Content-Type: text/plain 且无 CORS，" +
    "iframe 中只会显示纯文本。加载扩展目录可获得完整功能。";
}

/* ---------------- 诊断面板 ----------------
 * 从用户浏览器内收集真实数据：UA、静态/动态规则状态、
 * 实际匹配到的 DNR 规则、以及 iframe 探测是否成功。
 */
const diagEl = document.getElementById("diag");
const diagOutEl = document.getElementById("diag-out");

async function collectDiagText() {
  if (!HAS_EXT) return "独立模式：无诊断数据";
  const lines = [];
  const safe = async (label, fn) => {
    try {
      lines.push(label + ": " + JSON.stringify(await fn()));
    } catch (e) {
      lines.push(label + ": ERROR " + e.message);
    }
  };
  lines.push("浏览器: " + navigator.userAgent);
  lines.push("扩展版本: v" + chrome.runtime.getManifest().version);
  await safe("已启用静态规则集", () => chrome.declarativeNetRequest.getEnabledRulesets());
  await safe("动态规则 ID", async () =>
    (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id)
  );
  await safe("近期匹配到的规则 (规则ID@tab)", async () => {
    const res = await chrome.declarativeNetRequest.getMatchedRules();
    // 兼容不同 Chrome 版本的返回字段名（rulesWithMatchedInfo / matchedRules / rulesMatchedInfo）
    const list =
      res.rulesWithMatchedInfo || res.matchedRules || res.rulesMatchedInfo || [];
    if (!Array.isArray(list)) return JSON.stringify(res);
    return list.map((x) => {
      const id =
        (x.rule && (x.rule.ruleId ?? x.rule.id)) ?? x.ruleId ?? "?";
      return id + "@tab" + x.tabId;
    });
  });
  return lines.join("\n");
}

/** 探测 iframe 能否成功加载 gitcode.com（以 content script 上报为准） */
function probeGitcode() {
  if (!HAS_EXT) return Promise.resolve({ loaded: false, reason: "无扩展" });
  const token = "probe-" + Math.random().toString(36).slice(2, 10);
  return new Promise((resolve) => {
    let done = false;
    const listener = (msg) => {
      if (msg && msg.type === "bib:frame-location" && msg.token === token) {
        done = true;
        chrome.runtime.onMessage.removeListener(listener);
        clearTimeout(timer);
        resolve({ loaded: true, href: displayUrl(msg.url) });
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;left:-9999px;width:600px;height:400px";
    f.src = stampToken("https://gitcode.com/", token);
    document.body.appendChild(f);
    const timer = setTimeout(() => {
      if (!done) {
        chrome.runtime.onMessage.removeListener(listener);
        resolve({ loaded: false, reason: "12s 内未收到加载上报（iframe 疑似被拒）" });
      }
    }, 12000);
  });
}

async function refreshDiag(probeFirst) {
  diagOutEl.textContent = "正在收集…";
  let probeResult = "";
  if (probeFirst) {
    const r = await probeGitcode();
    probeResult =
      "探测 https://gitcode.com/: " +
      (r.loaded ? "✅ 成功加载" : "❌ 失败 — " + r.reason) +
      (r.href ? " (" + r.href + ")" : "") +
      "\n";
  }
  diagOutEl.textContent = probeResult + (await collectDiagText());
}

modeEl.addEventListener("click", () => {
  if (diagEl.hidden) {
    diagEl.hidden = false;
    refreshDiag(false);
  } else {
    diagEl.hidden = true;
  }
});
document.getElementById("diag-close").addEventListener("click", () => {
  diagEl.hidden = true;
});
document.getElementById("diag-probe").addEventListener("click", () => refreshDiag(true));
document.getElementById("diag-repair").addEventListener("click", async () => {
  const btn = document.getElementById("diag-repair");
  btn.disabled = true;
  btn.textContent = "修复中…";
  const r = await repairGitcodeSw();
  btn.disabled = false;
  btn.textContent = "修复 SW 缓存";
  diagOutEl.textContent =
    "修复结果: " + JSON.stringify(r) + "\n\n" + diagOutEl.textContent;
});
document.getElementById("diag-copy").addEventListener("click", async () => {
  const btn = document.getElementById("diag-copy");
  try {
    await navigator.clipboard.writeText(diagOutEl.textContent);
    btn.textContent = "已复制 ✓";
  } catch {
    btn.textContent = "复制失败，请手动选择";
  }
  setTimeout(() => (btn.textContent = "复制结果"), 1500);
});

/* ---------------- 启动 ---------------- */

function init() {
  renderModeBadge();

  // 从 hash 恢复被拦截的初始 URL（background 新建工具页时携带 #open=...）
  const m = /[#&]open=([^&]+)/.exec(location.hash);
  if (m) {
    let url = null;
    try {
      url = decodeURIComponent(m[1]);
    } catch {
      url = m[1];
    }
    // 沉浸模式：单文件渲染，隐藏 tabbar/地址栏；保留 hash 以便刷新后仍能恢复
    soloMode = true;
    createTab(url);
    updateSoloMode();
  } else {
    createTab(); // 默认空白标签页，不加载任何地址
  }
}

init();
