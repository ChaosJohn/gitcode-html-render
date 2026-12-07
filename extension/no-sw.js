/**
 * no-sw.js —— MAIN world 注入（document_start，所有 gitcode frame）
 *
 * 禁止 gitcode 注册 Service Worker：网站 SW 会用自己的缓存应答 iframe
 * 文档请求（带原始 X-Frame-Options 头），绕过 DNR 头修改，导致 iframe
 * 被拒。这里把 register 覆盖为永远 reject 的空操作，配合 DNR 对 sw.js
 * 脚本的拦截（rules.json 规则 3），确保清理后的 SW 不会再次复活。
 *
 * 注意：这会让 gitcode 在本浏览器中失去 SW 缓存加速（纯性能优化，
 * 站点功能不受影响）。
 */
(() => {
  try {
    window.__bibNoSw = true;
    if (navigator.serviceWorker && navigator.serviceWorker.register) {
      navigator.serviceWorker.register = () =>
        Promise.reject(
          new DOMException(
            "Browser-in-Browser: gitcode service worker is disabled",
            "NotSupportedError"
          )
        );
    }
  } catch {
    /* 某些上下文可能冻结了 navigator，忽略 */
  }
})();
