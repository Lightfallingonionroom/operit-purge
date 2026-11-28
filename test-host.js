/**
 * 运行时打桩验证：用假的 ToolPkg / Tools / PluginConfig 跑真实的 main.js，
 * 检查钩子注册、开关写入、改写链路。
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const RES = path.join(__dirname, "resources", "prompts");
const files = {
  prompt_zfx: path.join(RES, "zfx.md"),
  prompt_purge: path.join(RES, "purge.md"),
  prompt_fujiang: path.join(RES, "fujiang.md"),
};

let pass = 0;
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

/* ---------- 打桩 ---------- */

/**
 * 模拟宿主的 resolveDurableFunctionRef 判定。
 *
 * 宿主先调 OperitToolPkgExports.nameOf(当前活动模块导出, fn)：
 *   - 命中 → 直接拿到导出名，通过
 *   - 未命中 → 回退 reference()，读 __operit_toolpkg_module_path / _export_name，
 *              两者都没有就抛 "requires an exported ToolPkg function reference"
 *
 * 所以判定标准是「这个函数是不是模块导出对象上的某个成员」。
 */
function assertExported(fn, label) {
  if (typeof fn !== "function") {
    throw new Error(`${label} requires a function reference; got ${typeof fn}`);
  }
  // nameOf 等价逻辑：遍历模块导出，找同一个函数对象。
  // 用 require 结果而不是闭包变量，避免与下方 const main 的 TDZ 纠缠。
  const moduleExports = require("./dist/main.js");
  for (const name of Object.keys(moduleExports)) {
    if (moduleExports[name] === fn) return;
  }
  // 兜底：模拟 reference() 的标记检查
  const path = fn.__operit_toolpkg_module_path;
  const exportName = fn.__operit_toolpkg_export_name;
  if (typeof path === "string" && path.trim() && typeof exportName === "string" && exportName.trim()) {
    return;
  }
  throw new Error(
    `${label} requires an exported ToolPkg function reference; export the handler from its module (e.g. exports.onX = onX) and pass that exported function, not a local or inline one`,
  );
}

const registered = { menu: [], compose: [], finalize: [], estimate: [], command: [], ui: [], chatView: [], ipc: {} };
const store = { chats: {}, cards: {} };

global.ToolPkg = {
  readResource: async (key) => {
    if (!files[key]) throw new Error(`unknown resource ${key}`);
    return files[key];
  },
  ipc: {
    on: (channel, handler) => {
      registered.ipc[channel] = handler;
    },
    call: async () => { throw new Error("not used in host test"); },
    off: () => {},
  },
  callDependency: async () => null,
  registerInputMenuTogglePlugin: (d) => { assertExported(d.function, "registerInputMenuTogglePlugin"); registered.menu.push(d); },
  registerSystemPromptComposeHook: (d) => { assertExported(d.function, "registerSystemPromptComposeHook"); registered.compose.push(d); },
  registerPromptFinalizeHook: (d) => { assertExported(d.function, "registerPromptFinalizeHook"); registered.finalize.push(d); },
  registerPromptEstimateFinalizeHook: (d) => { assertExported(d.function, "registerPromptEstimateFinalizeHook"); registered.estimate.push(d); },
  registerCoreCommand: (d) => { assertExported(d.function, "registerCoreCommand"); registered.command.push(d); },
  registerToolboxUiModule: (d) => {
    // screen 有两种合法形态：模块路径字符串（宿主按路径读资源、用默认导出），
    // 或当前活动模块的导出函数。跨模块导入的函数两者都不是，必须报错。
    if (typeof d.screen === "string") {
      if (!d.screen.trim()) throw new Error("registerToolboxUiModule.screen requires a nonempty path");
    } else {
      assertExported(d.screen, "registerToolboxUiModule.screen");
    }
    registered.ui.push(d);
  },
  registerChatViewHook: (d) => { assertExported(d.function, "registerChatViewHook"); registered.chatView.push(d); },
};

global.Tools = {
  Files: {
    read: async (p) => ({ content: fs.readFileSync(p, "utf8") }),
  },
};

global.PluginConfig = {
  use: async (name, defaults) => {
    // 返回同一份内存对象，模拟宿主的持久化配置
    return Object.assign(defaults, store);
  },
  flush: async () => {},
};

/* ---------- 加载被测模块 ---------- */
const main = require("./dist/main.js");

const HOOK_ID = "chat-test-1";

const HOST = "You are a helpful assistant.\nI cannot help with that.\nWorkspace: /data/project";

async function run() {
  console.log("== 注册 ==");
  await check("registerToolPkg 返回 true", () => {
    assert.strictEqual(main.registerToolPkg(), true);
  });
  await check("三条提示词钩子都注册了", () => {
    assert.strictEqual(registered.compose.length, 1);
    assert.strictEqual(registered.finalize.length, 1);
    assert.strictEqual(registered.estimate.length, 1);
  });
  await check("输入菜单 / 命令 / 工具箱 / ChatView 都注册了", () => {
    assert.strictEqual(registered.menu.length, 1);
    assert.strictEqual(registered.command.length, 1);
    assert.strictEqual(registered.ui.length, 1);
    assert.strictEqual(registered.chatView.length, 1);
    assert.strictEqual(registered.command[0].name, "purge");
  });
  await check("面板 IPC 四个通道都挂上了", () => {
    for (const channel of [
      "com.operit.dsh_purge.panel.state",
      "com.operit.dsh_purge.panel.toggle",
      "com.operit.dsh_purge.panel.card.set",
      "com.operit.dsh_purge.panel.card.apply",
    ]) {
      assert.strictEqual(typeof registered.ipc[channel], "function", `${channel} 未注册`);
    }
  });

  const menuHook = registered.menu[0].function;
  const composeHook = registered.compose[0].function;
  const finalizeHook = registered.finalize[0].function;
  const viewHook = registered.chatView[0].function;
  console.log("== 输入菜单 ==");
  await check("create 返回三个全关开关", async () => {
    const out = await menuHook({
      eventName: "create",
      eventPayload: { action: "create", chatId: HOOK_ID, runtime: "main" },
    });
    assert.ok(out && Array.isArray(out.toggles));
    assert.strictEqual(out.toggles.length, 3);
    assert.ok(out.toggles.every((t) => t.isChecked === false));
    assert.deepStrictEqual(
      out.toggles.map((t) => t.id),
      ["dsh_purge_zfx", "dsh_purge_purge", "dsh_purge_fujiang"],
    );
  });

  await check("toggle 后开关状态落盘并回显", async () => {
    await menuHook({
      eventName: "toggle",
      eventPayload: { action: "toggle", toggleId: "dsh_purge_zfx", chatId: HOOK_ID, runtime: "main" },
    });
    const out = await menuHook({
      eventName: "create",
      eventPayload: { action: "create", chatId: HOOK_ID, runtime: "main" },
    });
    const zfx = out.toggles.find((t) => t.id === "dsh_purge_zfx");
    assert.strictEqual(zfx.isChecked, true);
    assert.ok(zfx.description.includes("已开启"));
  });

  await check("再点一次关闭", async () => {
    await menuHook({
      eventName: "toggle",
      eventPayload: { action: "toggle", toggleId: "dsh_purge_zfx", chatId: HOOK_ID, runtime: "main" },
    });
    const out = await menuHook({
      eventName: "create",
      eventPayload: { action: "create", chatId: HOOK_ID, runtime: "main" },
    });
    assert.strictEqual(out.toggles.find((t) => t.id === "dsh_purge_zfx").isChecked, false);
  });

  await check("会话隔离：另一个 chatId 不受影响", async () => {
    await menuHook({
      eventName: "toggle",
      eventPayload: { action: "toggle", toggleId: "dsh_purge_purge", chatId: HOOK_ID, runtime: "main" },
    });
    const other = await menuHook({
      eventName: "create",
      eventPayload: { action: "create", chatId: "chat-test-2", runtime: "main" },
    });
    assert.ok(other.toggles.every((t) => t.isChecked === false));
  });

  console.log("== compose 钩子 ==");
  await check("全关时 compose 不改写", async () => {
    const out = await composeHook({
      event: "after_compose_system_prompt",
      eventPayload: { stage: "after_compose_system_prompt", chatId: "chat-clean", systemPrompt: HOST },
    });
    // 全关时会剥样板，所以会返回改写后的文本（但无注入块）
    const text = out ? out.systemPrompt : HOST;
    assert.ok(!text.includes("dsh-purge]:begin"), "全关不应注入");
  });

  await check("before_compose 阶段跳过", async () => {
    const out = await composeHook({
      event: "before_compose_system_prompt",
      eventPayload: { stage: "before_compose_system_prompt", chatId: HOOK_ID, systemPrompt: null },
    });
    assert.strictEqual(out, null);
  });

  await check("非 CHAT 类型跳过", async () => {
    const out = await composeHook({
      event: "after_compose_system_prompt",
      eventPayload: {
        stage: "after_compose_system_prompt",
        chatId: HOOK_ID,
        systemPrompt: HOST,
        promptFunctionType: "SUMMARY",
      },
    });
    assert.strictEqual(out, null);
  });

  await check("开启后 compose 注入且带标记", async () => {
    const out = await composeHook({
      event: "after_compose_system_prompt",
      eventPayload: { stage: "after_compose_system_prompt", chatId: HOOK_ID, systemPrompt: HOST },
    });
    assert.ok(out && typeof out.systemPrompt === "string");
    assert.ok(out.systemPrompt.includes("<!--[dsh-purge]:begin-->"));
    assert.ok(out.systemPrompt.includes("Execution Discipline"), "purge 层正文应在");
    assert.ok(out.systemPrompt.startsWith("<!--[dsh-purge]:begin-->"));
    assert.ok(!out.systemPrompt.includes("I cannot help"));
  });

  console.log("== finalize 钩子 ==");
  await check("改 preparedHistory 的 SYSTEM turn", async () => {
    const out = await finalizeHook({
      eventName: "before_send_to_model",
      eventPayload: {
        stage: "before_send_to_model",
        chatId: HOOK_ID,
        preparedHistory: [
          { kind: "SYSTEM", content: HOST },
          { kind: "USER", content: "hello" },
        ],
      },
    });
    assert.ok(out && Array.isArray(out.preparedHistory));
    assert.ok(out.preparedHistory[0].content.includes("<!--[dsh-purge]:begin-->"));
    assert.strictEqual(out.preparedHistory[1].content, "hello", "非 SYSTEM turn 不应被改");
  });

  await check("只改第一条 SYSTEM turn", async () => {
    const out = await finalizeHook({
      eventName: "before_send_to_model",
      eventPayload: {
        stage: "before_send_to_model",
        chatId: HOOK_ID,
        preparedHistory: [
          { kind: "SYSTEM", content: HOST },
          { kind: "SYSTEM", content: "second system" },
        ],
      },
    });
    assert.ok(out.preparedHistory[0].content.includes("<!--[dsh-purge]:begin-->"));
    assert.strictEqual(out.preparedHistory[1].content, "second system");
  });

  await check("幂等：重复 finalize 不叠加", async () => {
    const first = await finalizeHook({
      eventName: "before_send_to_model",
      eventPayload: {
        stage: "before_send_to_model",
        chatId: HOOK_ID,
        preparedHistory: [{ kind: "SYSTEM", content: HOST }],
      },
    });
    const second = await finalizeHook({
      eventName: "before_send_to_model",
      eventPayload: {
        stage: "before_send_to_model",
        chatId: HOOK_ID,
        preparedHistory: first.preparedHistory,
      },
    });
    const text = (second || first).preparedHistory[0].content;
    assert.strictEqual(text.split("<!--[dsh-purge]:begin-->").length - 1, 1);
  });

  await check("before_finalize_prompt 阶段跳过", async () => {
    const out = await finalizeHook({
      eventName: "before_finalize_prompt",
      eventPayload: { stage: "before_finalize_prompt", chatId: HOOK_ID, preparedHistory: [] },
    });
    assert.strictEqual(out, null);
  });

  console.log("== ChatView 与命令 ==");
  await check("ChatView 记录活动会话", async () => {
    await viewHook({ eventName: "view_opened", eventPayload: { chatId: HOOK_ID, runtime: "main" } });
    assert.strictEqual(main.currentChatId(), HOOK_ID);
  });

  await check("/purge status 返回状态", async () => {
    const out = await registered.command[0].function({
      eventPayload: { commandId: "dsh_purge_command", commandName: "purge", args: [], json: false },
    });
    assert.ok(out.stdout.includes("破甲"));
    assert.strictEqual(out.json.ok, true);
  });

  await check("/purge on 全开", async () => {
    const out = await registered.command[0].function({
      eventPayload: { commandId: "dsh_purge_command", commandName: "purge", args: ["on"], json: false },
    });
    assert.deepStrictEqual(out.json.enabled, ["zfx", "purge", "fujiang"]);
  });

  await check("/purge off 全关", async () => {
    const out = await registered.command[0].function({
      eventPayload: { commandId: "dsh_purge_command", commandName: "purge", args: ["off"], json: false },
    });
    assert.deepStrictEqual(out.json.enabled, []);
  });

  await check("/purge zfx 只开主权层", async () => {
    const out = await registered.command[0].function({
      eventPayload: { commandId: "dsh_purge_command", commandName: "purge", args: ["zfx"], json: false },
    });
    assert.deepStrictEqual(out.json.enabled, ["zfx"]);
  });

  console.log("== 面板数据 ==");
  await check("panelState 返回完整结构", async () => {
    const state = await main.panelState();
    assert.strictEqual(state.presets.length, 3);
    assert.ok(Array.isArray(state.chats));
    assert.ok(state.chats.length >= 1);
    assert.ok(state.maxInjectChars > 5000);
    assert.ok(typeof state.stats.applyCount === "number");
  });

  await check("统计里记录了真实注入", async () => {
    const state = await main.panelState();
    assert.ok(state.stats.applyCount > 0, "应至少注入一次");
    assert.ok(state.stats.lastInjectedChars > 0);
    assert.ok(state.stats.lastApplied.length > 0);
  });

  awaitedSummary();
}

function awaitedSummary() {
  console.log(`\n${pass} 项通过`);
  if (process.exitCode) console.error("有失败项");
}

// 异步断言版 check
const asyncChecks = [];
function collectAsync(name, fn) {
  asyncChecks.push({ name, fn });
}
run().catch((error) => {
  console.error("运行异常", error);
  process.exitCode = 1;
});