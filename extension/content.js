/**
 * content.js —— 注入 gitcode.com / *.gitcode.com 的所有 frame
 *
 * 作用：iframe 内页面加载完成后，把当前 href 上报给 background；
 * background 会按 (tabId, frameId) 记住 token 并转发给宿主 browser-in-browser
 * 工具页，用于更新对应内部 tab 的地址栏。
 *
 * 说明：gitcode 主站的 SPA 路由跳转（history.pushState）不会重新触发本脚本，
 * 因此纯前端路由切换的地址栏更新以页面实际加载为准。
 */

(() => {
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) {
    return;
  }
  const host = location.hostname;
  if (host !== "gitcode.com" && !host.endsWith(".gitcode.com")) return;

  const send = () => {
    try {
      chrome.runtime.sendMessage({
        type: "bib:frame-href",
        href: location.href,
      });
    } catch {
      /* 扩展上下文可能已失效（如扩展刚被重载），忽略 */
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", send, { once: true });
  } else {
    send();
  }

  /* gitcode SW 缓存修复：注销 Service Worker + 清空 CacheStorage
   * （由 background 在隐藏后台 tab 中触发） */
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "bib:cleanup-sw") return;
      (async () => {
        try {
          let swCount = 0;
          try {
            const regs = await navigator.serviceWorker.getRegistrations();
            for (const r of regs) await r.unregister();
            swCount = regs.length;
          } catch {}
          let cacheCount = 0;
          try {
            if (window.caches) {
              const keys = await caches.keys();
              for (const k of keys) {
                await caches.delete(k);
                cacheCount++;
              }
            }
          } catch {}
          sendResponse({ ok: true, sw: swCount, caches: cacheCount });
        } catch (e) {
          sendResponse({ ok: false, error: e && e.message });
        }
      })();
      return true; // 异步 sendResponse
    });
  } catch {}
})();
