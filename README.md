# gitcode-html-render

在 **browser-in-browser**（浏览器里的浏览器）中渲染 GitCode 仓库里的 HTML 文件。

GitCode 的 blob 页面（如 `https://gitcode.com/ChaosJohn/slides/blob/main/xxx.html`）只展示源码，点击“源码”按钮会用新标签打开 `raw.gitcode.com/...` 的纯文本——因为 raw 服务返回的 `Content-Type` 是 `text/plain`，浏览器不会渲染。

本项目提供一个带 **tabbar + 地址栏 + iframe** 的 browser-in-browser 工具，并通过浏览器扩展**全局拦截** `raw.gitcode.com` 的 `*.html` 新标签，转入工具内新 tab 用 iframe 直接渲染。

## 目录结构

```
├── extension/            # 整个目录即浏览器扩展（MV3，Chrome / Edge 通用）
│   ├── manifest.json
│   ├── background.js     # service worker：全局拦截 + 就近落入 + 地址栏跟踪中继
│   ├── content.js        # 注入 gitcode 所有 frame，上报 iframe 内导航
│   ├── rules.json        # declarativeNetRequest：raw HTML 的 Content-Type 改写为 text/html
│   ├── index.html        # 工具页（扩展页；直接双击也可作为纯静态页打开）
│   ├── app.js            # 工具页逻辑（tabbar / 地址栏 / iframe 管理）
│   ├── style.css
│   └── icons/
└── scripts/gen_icons.py  # 图标生成脚本（无第三方依赖）
```

## 安装扩展（推荐，完整功能）

1. Chrome / Edge 打开 `chrome://extensions`（Edge 为 `edge://extensions`）
2. 右上角开启 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本仓库的 `extension/` 目录
4. 点击工具栏中的扩展图标即可打开 / 聚焦 browser-in-browser

## 使用

- **新建标签页默认空白**（显示占位提示，不加载任何地址）。
- 地址栏：输入网址回车即在本 tab 的 iframe 中打开（自动补 `https://`）；获得焦点时自动弹出**快捷地址列表**（输入时实时过滤，↑/↓ 选择，点击或回车即在当前 tab 打开）。快捷列表在 `extension/app.js` 顶部的 `QUICK_URLS` 中增删。
- `+` 新建空白 tab，`×` 关闭，`⟳` 重载。
- **沉浸模式**：非工具内打开的 HTML（拦截自动新建的工具页，如从正常浏览的 gitcode 页面点“源码”）只显示渲染内容，不显示 tabbar/地址栏；鼠标移到顶部边缘可临时呼出界面；当该工具页接收到第二个内部 tab 时自动恢复完整界面。
- **拦截（全局）**：无论你在浏览器哪里——正常浏览 gitcode.com、或在工具 iframe 内浏览 gitcode 时——只要触发新标签打开 `raw.gitcode.com/.../*.html`（如点击文件页右上角“源码”按钮、`Ctrl/Cmd+点击`、中键、`window.open`），扩展都会：
  1. 按就近原则落入工具实例：opener 是工具页 → 落入它；否则最近活跃的工具页；没有 → 自动新开一个工具标签页；
  2. 在该工具的 tabbar 中**新开一个内部 tab** 并激活，iframe 直接渲染 HTML；
  3. 移除 / 原地替换被拦截的原生标签页。
- iframe 内的导航（扩展模式下，gitcode 域内的页面加载）会同步更新对应内部 tab 的地址栏。

## 双模式说明

| 能力 | 扩展模式 | 独立模式（双击 `extension/index.html`） |
| --- | --- | --- |
| tabbar / 地址栏 / iframe 浏览 | ✅ | ✅ |
| 全局拦截 raw HTML 新标签并渲染 | ✅ | ❌（无扩展 API） |
| raw HTML 渲染 | ✅（DNR 改写 `Content-Type`） | ❌（`text/plain` 且无 CORS，只显示纯文本） |
| iframe 内导航更新地址栏 | ✅（gitcode 域内） | ❌（同源策略限制） |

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
- **登录态**：iframe 属于跨站上下文，`SameSite=Lax/Strict` 的 Cookie 不会随 iframe 内请求发送，且若浏览器开启第三方 Cookie 拦截，登录态可能不可见——iframe 内的 gitcode 可能呈现未登录状态。如需要，可后续用 `chrome.cookies` + 动态规则转发 Cookie 来解决。
- 自动修复会短暂打开一个后台 gitcode 标签页（完成后自动关闭）；清理后 gitcode 站内 SW 缓存会被清空，属正常现象。
- 移除 CSP 响应头会弱化 iframe 内页面的 CSP 防护（仅限本工具 iframe 中的 gitcode 页面，且该站当前实际未下发 CSP）。
