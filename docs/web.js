/**
 * web.js —— 网页版（GitHub Pages）browser-in-browser
 *
 * 与扩展版（extension/app.js）同构，但取数方式不同：
 * - raw.gitcode.com 无 CORS、Content-Type 恒为 text/plain → 不能直接 iframe
 * - gitcode.com 主站带 X-Frame-Options → 不能嵌入 iframe
 * - api.gitcode.com 反射任意 Origin 的 CORS → 网页可直接 fetch
 *
 * 因此：
 * 1. 文件内容由 API（/api/v5/repos/{owner}/{repo}/contents/{path}）取 base64 解码
 * 2. 用 blob: URL（type=text/html）交给 iframe 渲染
 * 3. gitcode 仓库/目录用自建文件浏览器 UI 展示（目录树 + 文件列表）
 * 4. blob: URL 里相对路径资源不可用 → 注入 <base> 绝对化（指向 raw.gitcode.com 对应路径）
 *
 * 支持的地址栏输入：
 * - gitcode 仓库/目录/文件页（blob/tree/raw 任意形式）→ 浏览或渲染
 * - raw.gitcode.com/.../*.html → 直接渲染
 * - 其它 https:// 网址 → iframe 直接嵌（能嵌就显示，不能嵌提示）
 */

/* ---------------- 与扩展版一致的 UI 骨架 ---------------- */

/** 地址栏下拉的快捷地址 */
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

/** @type {{id:string,title:string,url:string,kind:string,frame:HTMLElement,el:HTMLElement}[]} */
const tabs = [];
let activeId = null;
let seq = 0;

/* ---------------- 工具函数 ---------------- */

function normalizeUrl(input) {
  const s = (input || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  // gitcode.com/... 形式（无协议）补 https，避免被当 owner/repo 简写
  if (/^(www\.)?(gitcode\.com|raw\.gitcode\.com)\//i.test(s))
    return "https://" + s;
  // 允许 owner/repo(/path) 简写
  if (/^[\w.-]+\/[\w.-]+(\/.*)?$/i.test(s)) return "https://gitcode.com/" + s;
  return "https://" + s;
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
    if (!last) return u.hostname;
    return name;
  } catch {
    return url || "新标签页";
  }
}

function displayUrl(url) {
  return (url || "").replace(/^blob:/, "");
}

/** 解析 gitcode 各形态 URL → { owner, repo, branch, path, isFile }
 * 支持：
 * - https://gitcode.com/{owner}/{repo}
 * - .../tree/{branch}/path/to/dir
 * - .../blob/{branch}/path/to/file
 * - https://raw.gitcode.com/{owner}/{repo}/raw/{branch}/path/to/file
 */
function parseGitUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const h = u.hostname;
  if (h !== "gitcode.com" && h !== "raw.gitcode.com" && !h.endsWith(".gitcode.com"))
    return null;

  let parts = u.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  if (h === "raw.gitcode.com") {
    // /{owner}/{repo}/raw/{branch}/path...
    if (parts.length >= 4 && parts[2] === "raw") {
      return {
        owner: parts[0],
        repo: parts[1],
        branch: parts[3],
        path: parts.slice(4).join("/"),
        isFile: true,
      };
    }
    return null;
  }

  // gitcode.com 形态
  if (parts.length < 2) return { owner: parts[0] || "", repo: parts[1] || "", branch: "", path: "", isFile: false };
  const owner = parts[0];
  const repo = parts[1];
  const kind = parts[2]; // tree | blob | undefined
  if (kind === "tree" && parts.length >= 3) {
    return { owner, repo, branch: parts[3] || "", path: parts.slice(4).join("/"), isFile: false };
  }
  if (kind === "blob" && parts.length >= 3) {
    return { owner, repo, branch: parts[3] || "", path: parts.slice(4).join("/"), isFile: true };
  }
  return { owner, repo, branch: "", path: "", isFile: false };
}

const API = "https://api.gitcode.com/api/v5";

async function apiFetch(url) {
  const r = await fetch(url);
  if (!r.ok) {
    if (r.status === 429) {
      throw new Error("GitCode API 限流（429），请稍等 1-2 分钟后重试");
    }
    let msg = r.status + " " + r.statusText;
    try {
      const j = await r.json();
      if (j && (j.message || j.error_message)) msg = j.message || j.error_message;
    } catch {}
    if (r.status === 401 || r.status === 403) {
      throw new Error("仓库不可匿名访问（私有/受限仓库仅支持扩展版）：" + msg);
    }
    throw new Error(msg);
  }
  return r.json();
}

/** 目录列表：GET /repos/{owner}/{repo}/contents/{path}?ref={branch} */
async function listDir(owner, repo, path, ref) {
  // 注意：contents 根目录（无 path）匿名请求会被 401，用 "/." 规避
  const p = "/" + (path || ".").split("/").filter((x) => x && x !== ".").map(encodeURIComponent).join("/") || "/.";
  const q = new URLSearchParams();
  if (ref) q.set("ref", ref);
  const j = await apiFetch(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${p}?` + q);
  if (!Array.isArray(j)) throw new Error("API 返回非目录列表");
  return j;
}

/** 文件内容：返回 base64（API 的 content 字段） */
async function fetchFileRaw(owner, repo, path, ref) {
  const p = path.split("/").map(encodeURIComponent).join("/");
  const q = new URLSearchParams();
  if (ref) q.set("ref", ref);
  const j = await apiFetch(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${p}?` + q);
  if (j.type !== "file") throw new Error("目标不是文件");
  return { base64: (j.content || "").replace(/\s+/g, ""), name: j.name, size: j.size, encoding: j.encoding };
}

/** base64 → Uint8Array（支持 UTF-8 二进制安全） */
function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** 探测默认分支：仓库元数据接口匿名会 401，改用 branches 列表（多数仓库匿名可用），失败则回落 main */
async function detectDefaultBranch(owner, repo) {
  try {
    const j = await apiFetch(
      `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`
    );
    if (Array.isArray(j) && j.length) {
      const main = j.find((b) => b.name === "main" || b.name === "master");
      return (main || j[0]).name;
    }
  } catch {}
  return "main";
}

/* ---------------- HTML 渲染（blob: URL） ---------------- */

/** 给 HTML 注入 <base>，让相对路径资源指向 raw.gitcode.com 同目录 */
function injectBase(html, owner, repo, branch, dirPath) {
  const base = `https://raw.gitcode.com/${owner}/${repo}/raw/${branch}/${dirPath ? dirPath + "/" : ""}`;
  const baseTag = `<base href="${base}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n${baseTag}`);
  }
  return baseTag + "\n" + html;
}

/** 取文件并生成 blob: URL（html → text/html + <base>；其它类型按 MIME 直接给） */
async function loadGitFileBlob(owner, repo, branch, path) {
  const { base64, encoding } = await fetchFileRaw(owner, repo, path, branch);
  if (encoding && encoding !== "base64")
    throw new Error("API 返回了非 base64 编码: " + encoding);
  const bytes = base64ToBytes(base64);
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (ext === "html" || ext === "htm") {
    let text = new TextDecoder().decode(bytes);
    text = injectBase(text, owner, repo, branch, path.split("/").slice(0, -1).join("/"));
    return {
      url: URL.createObjectURL(new Blob([text], { type: "text/html" })),
      mime: "text/html",
    };
  }
  const mime = {
    md: "text/plain",
    json: "application/json",
    css: "text/css",
    js: "text/javascript",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
    pdf: "application/pdf",
  }[ext];
  if (!mime) throw new Error("暂不支持渲染 ." + ext + " 文件");
  return { url: URL.createObjectURL(new Blob([bytes], { type: mime })), mime };
}

/* ---------------- 内部 tab 管理 ---------------- */

let soloMode = false;

function updateSoloMode() {
  if (tabs.length > 1) soloMode = false;
  document.body.classList.toggle("solo", soloMode && tabs.length <= 1);
}

function createTab(url, { activate = true } = {}) {
  const id = "tab-" + ++seq;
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

  // 内容载体：iframe 或文件浏览器容器，按需创建
  const frame = document.createElement("iframe");
  frame.className = "frame";
  frame.dataset.id = id;
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-popups " +
      "allow-popups-to-escape-sandbox allow-downloads allow-modals " +
      "allow-pointer-lock allow-presentation"
  );
  viewportEl.appendChild(frame);

  const ph = document.createElement("div");
  ph.className = "frame-ph";
  ph.innerHTML =
    '<div class="ph-icon">🗃?</div>' +
    '<div class="ph-text">空白标签页<br>在地址栏输入 gitcode 仓库地址并回车，<br>或点击输入框从快捷地址列表选择</div>';
  viewportEl.appendChild(ph);

  const tab = { id, title, url: url || "", kind: "blank", frame, ph, el };
  tabs.push(tab);

  if (activate) activateTab(id);
  updateSoloMode();
  if (url) route(tab, url); // 异步装载内容
  return tab;
}

function activateTab(id) {
  activeId = id;
  for (const t of tabs) {
    const on = t.id === id;
    t.el.classList.toggle("active", on);
    const showFrame = on && !!t.url;
    t.frame.classList.toggle("active", showFrame);
    if (t.browserEl) t.browserEl.classList.toggle("active", on && showFrame && t.kind === "browser");
    t.ph.classList.toggle("active", on && !t.url);
  }
  const tab = tabs.find((t) => t.id === id);
  addrEl.value = tab ? displayUrl(tab.url) : "";
  document.title = (tab ? tab.title + " - " : "") + "GitCode HTML Renderer";
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  if (tab.blobUrl) URL.revokeObjectURL(tab.blobUrl);
  tab.frame.remove();
  if (tab.browserEl) tab.browserEl.remove();
  tab.ph.remove();
  tab.el.remove();
  if (activeId === id) {
    if (tabs.length) {
      activateTab(tabs[Math.min(idx, tabs.length - 1)].id);
    } else {
      if (soloMode) soloMode = false;
      createTab();
    }
  }
  updateSoloMode();
}

/* ---------------- 路由：地址栏输入 → tab 内容 ---------------- */

/** 把 tab 装载为指定内容。kind: render(html 渲染) | browser(文件浏览器) | site(外部站点) */
async function route(tab, url) {
  tab.url = url;
  tab.title = guessTitle(url);
  tab.el.querySelector(".t").textContent = tab.title;
  addrEl.value = displayUrl(url);
  document.title = tab.title + " - GitCode HTML Renderer";

  // 释放旧 blob
  if (tab.blobUrl) {
    URL.revokeObjectURL(tab.blobUrl);
    tab.blobUrl = null;
  }

  const git = parseGitUrl(url);
  if (git && git.owner && git.repo) {
    if (git.isFile && /\.(html?|svg|png|jpe?g|gif|webp|pdf|json|css|js)$/i.test(git.path)) {
      await renderGitFile(tab, git);
    } else {
      await renderBrowser(tab, git);
    }
    return;
  }

  // 非 gitcode：iframe 直嵌
  renderSite(tab, url);
}

/** 渲染 gitcode 单文件（blob URL + iframe） */
async function renderGitFile(tab, git) {
  const ph = ensureBusy(tab);
  try {
    const branch = git.branch || (await detectDefaultBranch(git.owner, git.repo));
    const { url } = await loadGitFileBlob(git.owner, git.repo, branch, git.path);
    tab.blobUrl = url;
    tab.kind = "render";
    showFrame(tab);
    tab.frame.removeAttribute("srcdoc");
    tab.frame.src = url;
    setBusy(tab, null);
  } catch (e) {
    setBusy(tab, "❌ 加载失败：" + e.message);
    void ph;
  }
}

/** 渲染外部站点（能嵌就嵌，不能嵌提示） */
function renderSite(tab, url) {
  tab.kind = "site";
  showFrame(tab);
  tab.frame.removeAttribute("srcdoc");
  tab.frame.src = url;
  setBusy(tab, null);
}

/* ---------------- 文件浏览器 UI ---------------- */

function ensureBusy(tab) {
  if (!tab.browserEl) {
    const d = document.createElement("div");
    d.className = "browser";
    d.dataset.id = tab.id;
    viewportEl.appendChild(d);
    tab.browserEl = d;
  }
  return tab.browserEl;
}

function showFrame(tab) {
  if (tab.browserEl) {
    tab.browserEl.classList.remove("active");
    tab.browserEl.remove();
    tab.browserEl = null;
  }
  if (tab.id === activeId) {
    tab.ph.classList.remove("active");
    tab.frame.classList.add("active");
  }
}

function setBusy(tab, html) {
  const el = ensureBusy(tab);
  if (html === null) {
    // 隐藏 busy 界面（内容已在 iframe 中）
    if (tab.kind !== "browser") {
      el.classList.remove("active");
    }
    return;
  }
  tab.kind = "browser"; // 出错信息也在浏览器容器中展示
  el.innerHTML = html;
  if (tab.id === activeId) {
    tab.ph.classList.remove("active");
    tab.frame.classList.remove("active");
    el.classList.add("active");
  }
}

const ICONS = { dir: "📁", file: "📄", html: "🌐", img: "🖼️", md: "📝" };
function fileIcon(item) {
  if (item.type === "dir") return ICONS.dir;
  const n = item.name.toLowerCase();
  if (n.endsWith(".html") || n.endsWith(".htm")) return ICONS.html;
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(n)) return ICONS.img;
  if (n.endsWith(".md")) return ICONS.md;
  return ICONS.file;
}

async function renderBrowser(tab, git) {
  const el = ensureBusy(tab);
  tab.kind = "browser";
  if (tab.id === activeId) {
    tab.ph.classList.remove("active");
    tab.frame.classList.remove("active");
    el.classList.add("active");
  }
  el.innerHTML = '<div class="busy">正在加载目录…</div>';
  try {
    const branch = git.branch || (await detectDefaultBranch(git.owner, git.repo));
    const items = await listDir(git.owner, git.repo, git.path, branch);

    // 面包屑
    const base = `https://gitcode.com/${git.owner}/${git.repo}`;
    const crumbs = [`<a href="#" data-u="${base}">${git.owner}/${git.repo}</a>`];
    if (git.path) {
      const segs = git.path.split("/");
      for (let i = 0; i < segs.length; i++) {
        const sub = base + "/tree/" + branch + "/" + segs.slice(0, i + 1).join("/");
        crumbs.push(`<a href="#" data-u="${sub}">${segs[i]}</a>`);
      }
    }

    // 排序：目录在前，名称次之
    items.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1
    );

    const rows = items
      .map((it) => {
        const u =
          base +
          (it.type === "dir" ? "/tree/" : "/blob/") +
          branch +
          "/" +
          it.path;
        // 目录列表 API 不返回 size（仅单文件接口有），留空即可
        return `<div class="frow" data-u="${u}"><span>${fileIcon(it)}</span><span class="fname">${escapeHtml(it.name)}</span><span class="fsize"></span></div>`;
      })
      .join("");

    el.innerHTML =
      `<div class="crumbs">${crumbs.join('<span class="sep">/</span>')} <span class="branch">@${escapeHtml(branch)}</span></div>` +
      `<div class="flist">${rows || '<div class="empty">空目录</div>'}</div>`;

    // 点击导航：html 文件 → 渲染；其它 → 继续浏览
    el.querySelectorAll("[data-u]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        route(tab, a.dataset.u);
      });
    });
    setBusy(tab, null);
  } catch (e) {
    el.innerHTML =
      `<div class="busy err">❌ 无法读取目录：${escapeHtml(e.message)}<br><br>` +
      `请确认仓库为<b>公开仓库</b>，且地址形如 <code>gitcode.com/{owner}/{repo}</code></div>`;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function fmtSize(n) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}

/* ---------------- 事件绑定（与扩展版一致） ---------------- */

newBtn.addEventListener("click", () => createTab());
reloadBtn.addEventListener("click", () => {
  const tab = tabs.find((t) => t.id === activeId);
  if (!tab || !tab.url) return;
  route(tab, tab.url);
});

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

function navigateActiveTab(rawInput) {
  const url = normalizeUrl(rawInput);
  const tab = tabs.find((t) => t.id === activeId);
  if (!url || !tab) return;
  route(tab, url);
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

/* ---------------- 状态角标 ---------------- */

function renderModeBadge() {
  modeEl.textContent = "网页版 · 无需安装扩展";
  modeEl.className = "ok";
  modeEl.title = "通过 GitCode API 读取公开仓库内容并本地渲染；支持 #open= 直链分享";
}

/* ---------------- 沉浸模式呼出（与扩展版一致） ---------------- */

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
  if (document.body.classList.contains("peek") && e.clientY > 90) hidePeek();
});

/* ---------------- 启动 ---------------- */

function init() {
  renderModeBadge();

  // #open=<gitcode url>：沉浸模式直链渲染（可分享）
  const m = /[#&]open=([^&]+)/.exec(location.hash);
  if (m) {
    let url = null;
    try {
      url = decodeURIComponent(m[1]);
    } catch {
      url = m[1];
    }
    soloMode = true;
    createTab(url);
    updateSoloMode();
  } else {
    createTab();
  }
}

init();
