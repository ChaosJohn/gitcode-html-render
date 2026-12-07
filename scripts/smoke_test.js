/**
 * smoke_test.js —— 用 Node 桩掉 chrome.* API，验证 background.js 的拦截逻辑。
 * 运行：node scripts/smoke_test.js
 */

const assert = require("assert");

/* ---------- chrome API 桩 ---------- */

const listeners = {
  tabsCreated: [],
  tabsUpdated: [],
  tabsRemoved: [],
  runtimeMessage: [],
  actionClicked: [],
};

const state = {
  tabs: new Map(), // id -> {id, url, ...}
  nextTabId: 100,
  sentMessages: [], // {tabId, msg}
  createdTabs: [],
  removedTabs: [],
  updatedTabs: [],
  sendReply: {}, // tabId -> shouldListenerExist
};

global.chrome = {
  runtime: {
    getURL: (p) => "chrome-extension://testext/" + p,
    onMessage: { addListener: (fn) => listeners.runtimeMessage.push(fn) },
  },
  tabs: {
    onCreated: { addListener: (fn) => listeners.tabsCreated.push(fn) },
    onUpdated: {
      addListener: (fn) =>
        listeners.tabsUpdated.push((id, change, tab) => fn(id, change, tab)),
    },
    onRemoved: { addListener: (fn) => listeners.tabsRemoved.push(fn) },
    query: async (q) => {
      const all = [...state.tabs.values()].filter((t) =>
        (t.url || "").includes("chrome-extension://testext/index.html")
      );
      if (q && q.active) return all.filter((t) => t.active);
      return all;
    },
    get: async (id) => {
      const t = state.tabs.get(id);
      if (!t) throw new Error("No tab with id " + id);
      return t;
    },
    sendMessage: async (tabId, msg) => {
      state.sentMessages.push({ tabId, msg });
      if (!state.sendReply[tabId]) throw new Error("no receiver");
      return undefined;
    },
    update: async (id, props) => {
      state.updatedTabs.push({ id, props });
      const t = state.tabs.get(id);
      if (t) Object.assign(t, props);
      return state.tabs.get(id);
    },
    remove: async (id) => {
      state.removedTabs.push(id);
      state.tabs.delete(id);
    },
    create: async (props) => {
      const t = { id: state.nextTabId++, ...props };
      state.tabs.set(t.id, t);
      state.createdTabs.push(t);
      return t;
    },
  },
  windows: {
    update: async () => ({}),
  },
  action: {
    onClicked: { addListener: (fn) => listeners.actionClicked.push(fn) },
  },
  declarativeNetRequest: {
    updateDynamicRules: async () => ({}),
  },
};

require("../extension/background.js");

const RAW =
  "https://raw.gitcode.com/ChaosJohn/slides/raw/main/pcre2-rpath-delivery-seg-review.html";

async function tick() {
  await new Promise((r) => setTimeout(r, 20));
}

(async () => {
  // 场景 1：无工具实例 → 新建工具页并移除原生 tab
  {
    state.tabs.set(1, { id: 1, pendingUrl: RAW, url: "" });
    listeners.tabsCreated.forEach((fn) =>
      fn({ id: 1, pendingUrl: RAW, url: "", openerTabId: undefined })
    );
    await tick();
    assert.strictEqual(state.createdTabs.length, 1, "应新建一个工具页");
    assert.ok(
      state.createdTabs[0].url.startsWith(
        "chrome-extension://testext/index.html#open=" +
          encodeURIComponent(RAW)
      ),
      "新工具页应携带 #open= 参数，实际: " + state.createdTabs[0].url
    );
    assert.deepStrictEqual(state.removedTabs, [1], "应移除被拦截的原生 tab");
    console.log("场景 1 通过：无工具实例 → 自动新建工具页 + 移除原生 tab");
  }

  // 场景 2：opener 是工具页 → 消息就近落入该实例
  {
    state.sentMessages.length = 0;
    state.createdTabs.length = 0;
    state.removedTabs.length = 0;
    state.sendReply[10] = true;
    state.tabs.set(10, {
      id: 10,
      url: "chrome-extension://testext/index.html",
      active: true,
    });
    state.tabs.set(2, { id: 2, pendingUrl: RAW, url: "", openerTabId: 10 });
    listeners.tabsCreated.forEach((fn) =>
      fn({ id: 2, pendingUrl: RAW, url: "", openerTabId: 10 })
    );
    await tick();
    assert.strictEqual(
      state.sentMessages.length,
      1,
      "应向 opener 工具页发送 open-raw"
    );
    assert.strictEqual(state.sentMessages[0].tabId, 10);
    assert.strictEqual(state.sentMessages[0].msg.type, "bib:open-raw");
    assert.strictEqual(state.sentMessages[0].msg.url, RAW);
    assert.strictEqual(state.createdTabs.length, 0, "不应再新建工具页");
    assert.deepStrictEqual(state.removedTabs, [2]);
    console.log("场景 2 通过：opener 是工具页 → 就近落入");
  }

  // 场景 3：主框架导航进入 raw HTML → 原地替换为工具页
  {
    state.updatedTabs.length = 0;
    state.createdTabs.length = 0;
    state.removedTabs.length = 0;
    state.tabs.set(3, { id: 3, url: "https://gitcode.com/some/page" });
    listeners.tabsUpdated.forEach((fn) =>
      fn(3, { url: RAW }, { id: 3, url: RAW })
    );
    await tick();
    assert.strictEqual(state.updatedTabs.length, 1, "应原地更新该 tab");
    assert.ok(
      state.updatedTabs[0].props.url.includes("#open="),
      "原地替换为工具页 URL"
    );
    assert.strictEqual(state.removedTabs.length, 0, "不应移除该 tab");
    assert.strictEqual(state.createdTabs.length, 0, "不应新建 tab");
    console.log("场景 3 通过：主框架导航 → 原地替换为工具页");
  }

  // 场景 4：非 raw HTML URL 不拦截
  {
    state.createdTabs.length = 0;
    state.removedTabs.length = 0;
    state.tabs.set(4, {
      id: 4,
      pendingUrl: "https://raw.gitcode.com/a/b/raw/main/readme.md",
    });
    listeners.tabsCreated.forEach((fn) =>
      fn({ id: 4, pendingUrl: "https://raw.gitcode.com/a/b/raw/main/readme.md" })
    );
    await tick();
    assert.strictEqual(state.createdTabs.length, 0, "非 .html 不应拦截");
    assert.strictEqual(state.removedTabs.length, 0);
    console.log("场景 4 通过：非 raw HTML 链接不拦截");
  }

  // 场景 5：地址栏跟踪中继 —— 带 token 的 href 转发；不带 token 用记忆补全
  {
    state.sentMessages.length = 0;
    const [relay] = listeners.runtimeMessage;
    assert.ok(relay, "background 应注册 onMessage");

    // 5a: frame 加载时 href 带 token → 记住并转发
    relay(
      { type: "bib:frame-href", href: "https://gitcode.com/page#bib=t7-abc" },
      { tab: { id: 10 }, frameId: 3 }
    );
    await tick();
    assert.strictEqual(
      state.sentMessages[0].msg.type,
      "bib:frame-location"
    );
    assert.strictEqual(state.sentMessages[0].msg.token, "t7-abc");

    // 5b: 同一 frame 导航后 href 不带 token → 用记忆中的 token 补全
    state.sentMessages.length = 0;
    relay(
      { type: "bib:frame-href", href: "https://gitcode.com/next-page" },
      { tab: { id: 10 }, frameId: 3 }
    );
    await tick();
    assert.strictEqual(
      state.sentMessages[0].msg.token,
      "t7-abc",
      "跨 frame 导航后 token 应从记忆中补全"
    );
    console.log("场景 5 通过：地址栏跟踪中继 + token 记忆");
  }

  // 场景 6：content script 消息发到非工具 tab → 转发失败被吞掉，不抛错
  {
    state.sentMessages.length = 0;
    state.sendReply[99] = false;
    const [relay] = listeners.runtimeMessage;
    relay(
      { type: "bib:frame-href", href: "https://gitcode.com/x#bib=t9" },
      { tab: { id: 99 }, frameId: 0 }
    );
    await tick(); // 不应抛异常
    console.log("场景 6 通过：向无监听者的 tab 转发不抛错");
  }

  console.log("\n全部场景通过 ✅");
  process.exit(0);
})().catch((e) => {
  console.error("测试失败 ❌:", e.message);
  process.exit(1);
});
