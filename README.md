# gitcode-html-render

在 **browser-in-browser**（浏览器里的浏览器）中渲染 GitCode 仓库里的 HTML 文件。

GitCode 的 blob 页面（如 `https://gitcode.com/ChaosJohn/slides/blob/main/xxx.html`）只展示源码，点击“源码”按钮会用新标签打开 `raw.gitcode.com/...` 的纯文本——因为 raw 服务返回的 `Content-Type` 是 `text/plain`，浏览器不会渲染。

本项目提供两种使用方式：

## 网页版（推荐，无需安装任何东西）

**在线地址**：`https://chaosjohn.github.io/gitcode-html-render/`

- 输入 gitcode 仓库 / 目录地址（如 `gitcode.com/Cangjie/proposal/tree/main/proposals`）→ 内置文件浏览器逐级浏览，点击 HTML 文件直接渲染
- 直接粘贴 `raw.gitcode.com/.../xxx.html` 链接 → 立即渲染
- **直链分享**：`.../#open=<编码后的文件URL>` 打开即沉浸式渲染该文件，适合把某个 HTML 文件直接分享给别人看
- 原理：GitCode API（`api.gitcode.com`）对匿名请求开放 CORS，网页直接读取公开仓库内容（base64 解码），用 `blob:` URL 在 iframe 中以 `text/html` 渲染；HTML 中注入 `<base>` 指向 raw 同目录，使相对路径的图片/CSS/JS 仍可加载
- 限制：仅支持**公开仓库**；私有/受限仓库（如 `CangjiePL/wikishare`）API 返回 403，网页版无法读取——请用下方扩展版（登录态 + DNR 头改写不受此限）

## 扩展版（完整功能）

提供带 **tabbar + 地址栏 + iframe** 的 browser-in-browser 工具，并**全局拦截** `raw.gitcode.com` 的 `*.html` 新标签，转入工具内新 tab 用 iframe 直接渲染。

### 安装

1. Chrome / Edge 打开 `chrome://extensions`（Edge 为 `edge://extensions`）
2. 右上角开启 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本仓库的 `extension/` 目录
4. 点击工具栏中的扩展图标即可打开 / 聚焦 browser-in-browser

### 使用

- **新建标签页默认空白**（显示占位提示，不加载任何地址）。
- 地址栏：输入网址回车即在本 tab 的 iframe 中打开（自动补 `https://`）；获得焦点时自动弹出**快捷地址列表**（输入时实时过滤，↑/↓ 选择，点击或回车即在当前 tab 打开）。快捷列表在 `extension/app.js` 顶部的 `QUICK_URLS` 中增删。
- `+` 新建空白 tab，`×` 关闭，`⟳` 重载。
- **沉浸模式**：非工具内打开的 HTML（拦截自动新建的工具页，如从正常浏览的 gitcode 页面点“源码”）只显示渲染内容，不显示 tabbar/地址栏；鼠标移到顶部边缘可临时呼出界面；当该工具页接收到第二个内部 tab 时自动恢复完整界面。
- **拦截（全局）**：无论你在浏览器哪里——正常浏览 gitcode.com、或在工具 iframe 内浏览 gitcode 时——只要触发新标签打开 `raw.gitcode.com/.../*.html`（如点击文件页右上角“源码”按钮、`Ctrl/Cmd+点击`、中键、`window.open`），扩展都会：
  1. 按就近原则落入工具实例：opener 是工具页 → 落入它；否则最近活跃的工具页；没有 → 自动新开一个工具标签页；
  2. 在该工具的 tabbar 中**新开一个内部 tab** 并激活，iframe 直接渲染 HTML；
  3. 移除 / 原地替换被拦截的原生标签页。
- iframe 内的导航（扩展模式下，gitcode 域内的页面加载）会同步更新对应内部 tab 的地址栏。

## 目录结构

```
├── extension/            # 整个目录即浏览器扩展（MV3，Chrome / Edge 通用）
│   ├── manifest.json
│   ├── background.js     # service worker：全局拦截 + 就近落入 + 地址栏跟踪中继
│   ├── content.js        # 注入 gitcode 所有 frame，上报 iframe 内导航
│   ├── no-sw.js          # MAIN world 注入：禁止 gitcode 注册 Service Worker
│   ├── rules.json        # declarativeNetRequest：Content-Type 改写 / XFO 剔除 / sw.js 拦截
│   ├── index.html        # 工具页
│   ├── app.js            # 工具页逻辑（tabbar / 地址栏 / iframe 管理）
│   ├── style.css
│   └── icons/
├── docs/                 # GitHub Pages 网页版（https://chaosjohn.github.io/gitcode-html-render/）
│   ├── index.html
│   ├── web.js            # 网页版逻辑（GitCode API 取数 + blob 渲染 + 文件浏览器）
│   └── style.css
├── .github/workflows/deploy-pages.yml  # push main 自动部署 Pages
└── scripts/gen_icons.py  # 图标生成脚本（无第三方依赖）
```

## 双模式说明

| 能力 | 网页版（GitHub Pages） | 扩展模式 | 独立模式（双击 `extension/index.html`） |
| --- | --- | --- | --- |
| 渲染 gitcode 公开仓库 HTML | ✅（API + blob URL） | ✅（DNR 改写 `Content-Type`） | ❌（`text/plain` 且无 CORS） |
| 浏览仓库目录 / 选择文件 | ✅（内置文件浏览器） | ✅（直接嵌 gitcode 页面） | ❌ |
| 渲染 gitcode 仓库内其它页面 | ❌（主站 XFO 不可嵌） | ✅ | ❌ |
| 登录后访问受限/私有仓库 | ❌（匿名 API） | ✅（浏览器登录态） | ❌ |
| 全局拦截 raw HTML 新标签 | ❌ | ✅ | ❌（无扩展 API） |
| 安装成本 | 零（打开网页即用） | 加载扩展目录 | 零但功能极少 |

## 实现原理

1. **Content-Type 改写**：`declarativeNetRequest` 静态规则把 `raw.gitcode.com/**/*.html` 响应的 `Content-Type: text/plain` 改写为 `text/html; charset=utf-8`，iframe 即可直接渲染（该域名无 `X-Frame-Options` / `frame-ancestors`，可嵌入）。
2. **主站反嵌解除**：`gitcode.com` 主站响应带 `X-Frame-Options: SAMEORIGIN`，会让 iframe 报 "refused to connect"。规则 2 在 `main_frame` / `sub_frame` 请求时移除 `X-Frame-Options` / `Content-Security-Policy` 响应头（仅限 gitcode.com 及其子域，不影响其它网站）。

   ⚠️ 另外，gitcode 注册的 Service Worker（`sw.js`）会用**自身缓存**直接应答文档请求（带原始 XFO 头），完全绕过 DNR。由于网站 JS 在每次页面加载时都会重新注册 SW，而其 `fetch()` 拿到的响应不经过我们的 DNR 头修改（缓存永远是脏的），仅靠清理会陷入循环。因此 v1.6.1 起：
   - 规则 3 拦截 `sw.js` 脚本请求 + MAIN world 注入脚本（`no-sw.js`）覆盖 `navigator.serviceWorker.register`，使 gitcode 的 SW 无法（重新）注册；
   - 看门狗检测到 iframe 加载失败时，自动开隐藏标签页注销已存在的 SW 并清空其 CacheStorage，然后重试。
   两者结合后只需一次清理即永久生效。代价：gitcode 在本浏览器中不再享受 SW 缓存加速（纯性能优化，站点功能无损）。
3. **动态规则镜像（自愈）**：service worker 启动时用 `updateDynamicRules` 重新注册同样的规则（ID 101/102），即使静态规则因故未生效也能工作。
4. **缓存穿透**：iframe 加载 gitcode 域 URL 时附加 `_bibts` 时间戳参数，避免磁盘缓存 / 304 重验证响应绕过 DNR 头修改。
5. **诊断面板**：点击工具页右上角版本角标，可查看浏览器 UA、规则集/动态规则状态、实际匹配记录，并可一键探测 gitcode.com iframe 是否可加载。
6. **加载看门狗**：gitcode 页面 8 秒内无加载上报时，角标变黄提示。
7. **全局拦截**：`chrome.tabs.onCreated` / `onUpdated` 捕获 `pendingUrl` / `url` 匹配 `raw.gitcode.com` 且路径以 `.html/.htm` 结尾的标签页。
8. **地址栏跟踪**：`content.js` 在 gitcode 域的所有 frame 加载后上报 `href`；`background.js` 按 `(tabId, frameId)` 记住内部 tab 的 token（token 由工具页以 `#bib=` 形式盖在 iframe src 的 hash 上，不影响服务端），跨 frame 导航后 token 也能续上，再转发回工具页更新对应内部 tab。

## 已知限制

- 拦截范围仅为 `raw.gitcode.com` 上路径以 `.html` / `.htm` 结尾的链接；其它文件类型不拦。
- raw 页面里**相对路径**引用的图片 / CSS / JS 会按 `raw.gitcode.com` 的路径解析，可能 404（受 GitCode raw 路径结构限制）。
- gitcode 主站的纯前端 SPA 路由跳转不会重新触发 content script，地址栏更新以实际页面加载为准。
- 非 gitcode 域名站点不会上报导航（地址栏不跟踪），且部分站点带 `X-Frame-Options` 会拒绝被 iframe 嵌入。
- **登录态（v1.7.0）**：扩展通过 `chrome.cookies` 读取 gitcode 会话 Cookie，用 DNR 会话规则强制注入到 iframe 对 gitcode 的全部请求（含页面内的 XHR）。跨站 iframe 默认不带 `SameSite=Lax/Strict` 的 Cookie，注入后 iframe 内呈现你的真实登录态，可访问登录后才能看的仓库（如受限的 `CangjiePL/wikishare`）。Cookie 变化（登录/登出/续期）自动刷新规则；注入仅作用于 gitcode.com 域，不会把 Cookie 泄给其它站点。
- 自动修复会短暂打开一个后台 gitcode 标签页（完成后自动关闭）；清理后 gitcode 站内 SW 缓存会被清空，属正常现象。
- 移除 CSP 响应头会弱化 iframe 内页面的 CSP 防护（仅限本工具 iframe 中的 gitcode 页面，且该站当前实际未下发 CSP）。
