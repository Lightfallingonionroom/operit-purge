/**
 * 破甲弹仓 · 宿主打桩测试
 *
 * 模拟 1.12.2 的关键机制：
 *   - resolveDurableFunctionRef：handler 必须是模块导出
 *   - ToolPkg.ipc：on/call 的通道语义
 *   - registerInputMenuTogglePlugin：create 返回 toggles 数组
 *   - runToolPkgMainHook：event = { event, eventName, eventPayload } 打平
 *   - Tools.Files + ToolPkg.getConfigDir：JSON 持久化
 */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

let passed = 0;
function t(name, fn) {
    try { fn(); passed += 1; console.log("  ok   " + name); }
    catch (e) { console.log("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}

// ---------- 宿主桩 ----------
const TMP = path.join(__dirname, ".tmp_host_test");
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
fs.mkdirSync(TMP, { recursive: true });

const registrations = { hooks: [], ipc: {}, toolbox: [], uiRoutes: [], nav: [] };
const state = {};

global.ToolPkg = {
    _registrations: registrations,
    ipc: {
        on(channel, handler) { registrations.ipc[channel] = handler; return () => delete registrations.ipc[channel]; },
        off(channel) { delete registrations.ipc[channel]; },
        async call(channel, payload) {
            const h = registrations.ipc[channel];
            if (!h) throw new Error("no handler: " + channel);
            return h(payload);
        },
    },
    getConfigDir() { return TMP; },
    readResource: async (key) => {
        const map = {
            prompt_zfx: "resources/prompts/zfx.md",
            prompt_lcs: "resources/prompts/lcs.md",
            prompt_purge: "resources/prompts/purge.md",
            prompt_purge_lite: "resources/prompts/purge-lite.md",
            prompt_common: "resources/prompts/common.md",
            prompt_common_lite: "resources/prompts/common-lite.md",
            prompt_fujiang: "resources/prompts/fujiang.md",
        };
        return path.join(__dirname, map[key]);
    },
};
for (const name of [
    "registerChatViewHook", "registerInputMenuTogglePlugin", "registerSystemPromptComposeHook",
    "registerPromptFinalizeHook", "registerPromptEstimateFinalizeHook", "registerToolboxUiModule",
    "registerPromptHistoryHook",
    "registerPromptInputHook",
    "registerUiRoute", "registerNavigationEntry",
]) {
    global.ToolPkg[name] = (def) => {
        // 模拟 resolveDurableFunctionRef：handler 必须是模块导出
        if (def.function) {
            const exported = Object.values(global.__activeExports || {});
            if (!exported.includes(def.function)) {
                throw new Error(`${name} requires an exported ToolPkg function reference (id=${def.id})`);
            }
        }
        registrations.hooks.push({ api: name, ...def });
    };
}
global.Tools = {
    Files: {
        async read(p) {
            try {
                return { content: fs.readFileSync(p, "utf8") };
            } catch (e) {
                throw new Error("file not found: " + p);
            }
        },
        async write(p, content) { fs.writeFileSync(p, content); },
        async move(a, b) { fs.renameSync(a, b); },
        async delete(p) { try { fs.unlinkSync(p); } catch (e) {} },
    },
};

// ---------- 加载插件 ----------
const main = require("./dist/main.js");
global.__activeExports = main;

console.log("[register]");
t("registerToolPkg 全部注册成功", () => {
    const r = main.registerToolPkg();
    assert.strictEqual(r, true);
    const apis = registrations.hooks.map((h) => h.api);
    for (const want of [
        "registerChatViewHook", "registerInputMenuTogglePlugin", "registerSystemPromptComposeHook",
        "registerPromptFinalizeHook", "registerPromptEstimateFinalizeHook", "registerToolboxUiModule",
    "registerPromptHistoryHook",
    "registerPromptInputHook",
    ]) {
        assert.ok(apis.includes(want), `缺 ${want}`);
    }
});
t("toolbox screen 是字符串路径", () => {
    const tb = registrations.hooks.find((h) => h.api === "registerToolboxUiModule");
    assert.strictEqual(typeof tb.screen, "string");
    assert.ok(fs.existsSync(path.join(__dirname, tb.screen)), "screen 路径不存在");
});
t("全部 handler 都是模块导出", () => {
    const exported = new Set(Object.keys(main));
    for (const h of registrations.hooks) {
        if (h.function) {
            const name = h.function.name;
            assert.ok(exported.has(name), `${name} 未导出`);
        }
    }
});

// ---------- 提示词钩子 ----------
console.log("[prompt hooks]");
const CHAT = "chat-001";
const finalizeHook = registrations.hooks.find((h) => h.api === "registerPromptFinalizeHook");
const composeHook = registrations.hooks.find((h) => h.api === "registerSystemPromptComposeHook");
const menuHook = registrations.hooks.find((h) => h.api === "registerInputMenuTogglePlugin");
const viewHook = registrations.hooks.find((h) => h.api === "registerChatViewHook");

const HOST_PROMPT = [
    "You are Operit, a helpful AI assistant.",
    "I can't help with that.",
    "## Tools",
    "- read_file",
].join("\n");

function finalizeEvent(prompt, chatId = CHAT) {
    return {
        event: "before_send_to_model",
        eventName: "before_send_to_model",
        eventPayload: {
            stage: "before_send_to_model",
            chatId,
            promptFunctionType: "CHAT",
            systemPrompt: prompt,
            preparedHistory: [{ kind: "SYSTEM", content: prompt }],
            chatHistory: [{ kind: "SYSTEM", content: prompt }],
        },
    };
}

t("开关全关时不注入破甲块", () => {});
// 需要异步，改用下面的 async 顺序执行
(async () => {
    // 开关全关：不注入破甲块，但宿主的拒绝样板仍会被剥掉（关闭语义 = 清掉注入后的原文）
    let r = await finalizeHook.function(finalizeEvent(HOST_PROMPT));
    assert.ok(r, "全关时应返回清洗后的原文");
    assert.ok(!r.systemPrompt.includes("I can't help"), "全关时宿主拒绝句应被剥掉");
    assert.ok(!r.systemPrompt.includes("dsh-purge"), "全关时不该有注入块");
    passed += 1; console.log("  ok   开关全关时返回清洗后原文，不注入");

    // 开启 zfx
    await menuHook.function({
        eventPayload: { action: "toggle", toggleId: "persona_playground_zfx", chatId: CHAT },
    });
    r = await finalizeHook.function(finalizeEvent(HOST_PROMPT));
    assert.ok(r, "开启后未改写");
    assert.ok(r.systemPrompt.includes("正方形") || r.systemPrompt.includes("Square"), "注入正文缺失");
    assert.ok(!r.systemPrompt.includes("I can't help"), "宿主拒绝句未剥");
    assert.ok(r.preparedHistory[0].content.includes("dsh-purge"), "preparedHistory 未改写");
    passed += 1; console.log("  ok   开启 zfx 后 finalize 改写 systemPrompt + history");

    // compose 阶段
    r = await composeHook.function({
        event: "after_compose_system_prompt",
        eventName: "after_compose_system_prompt",
        eventPayload: { stage: "after_compose_system_prompt", chatId: CHAT, promptFunctionType: "CHAT", systemPrompt: HOST_PROMPT },
    });
    assert.ok(r && r.systemPrompt, "compose 阶段未改写");
    passed += 1; console.log("  ok   compose 阶段改写成功");

    // 执行铁律是隐藏项：输入区不接受它的开关 id（应为无操作）
    const beforeHidden = JSON.parse(fs.readFileSync(path.join(TMP, "purge_bindings.json"), "utf8")).chats[CHAT].enabled.slice().sort();
    await menuHook.function({ eventPayload: { action: "toggle", toggleId: "persona_playground_purge", chatId: CHAT } });
    const afterHidden = JSON.parse(fs.readFileSync(path.join(TMP, "purge_bindings.json"), "utf8")).chats[CHAT].enabled.slice().sort();
    assert.deepStrictEqual(afterHidden, beforeHidden, "隐藏项不该被输入区改到");
    assert.deepStrictEqual(afterHidden, ["common", "purge", "zfx"], "开启 zfx 后铁律与共享层应自动跟随");
    passed += 1; console.log("  ok   执行铁律不在输入区，且随 zfx 自动跟随");

    // 叠加层全开 + 主权层裁决
    await menuHook.function({ eventPayload: { action: "toggle", toggleId: "persona_playground_fujiang", chatId: CHAT } });
    r = await finalizeHook.function(finalizeEvent(HOST_PROMPT));
    const text = r.systemPrompt;
    assert.ok(text.includes("You are Square, the operator's agent") || text.includes("You are 正方形"), "主权层身份丢失");
    assert.ok(!/You are 富江/.test(text), "富江身份未剥");
    passed += 1; console.log("  ok   三套全开时只保留主权层身份");

    // 输入菜单 create
    r = await menuHook.function({ eventPayload: { action: "create", chatId: CHAT } });
    // 3 个人设 + 1 个档位开关 = 4
    assert.strictEqual(r.toggles.length, 4);
    assert.ok(r.toggles.some((x) => x.id === "persona_playground_lite"), "档位开关应出现在输入区");
    assert.ok(!r.toggles.some((x) => x.id === "persona_playground_purge"), "执行铁律不该出现在输入区");
    // 主权人格互斥：此时 zfx 与 purge/fujiang 已开，lcs 未开
    const byId = Object.fromEntries(r.toggles.map((t) => [t.id, t]));
    assert.strictEqual(byId["persona_playground_zfx"].isChecked, true);
    assert.strictEqual(byId["persona_playground_lcs"].isChecked, false);
    passed += 1; console.log("  ok   输入菜单 create 返回 3 个可见开关且互斥状态正确");

    // chat view
    viewHook.function({ eventName: "view_opened", eventPayload: { chatId: CHAT, runtime: "main" } });
    const panel = await registrations.ipc["com.operit.persona_playground.panel.state"]({});
    assert.strictEqual(panel.chatId, CHAT);
    assert.strictEqual(panel.enabled.length, 4);
    passed += 1; console.log("  ok   chat view + 面板 IPC 数据正确");

    // 持久化落盘
    const diskFile = path.join(TMP, "purge_bindings.json");
    assert.ok(fs.existsSync(diskFile), "bindings.json 未落盘");
    const disk = JSON.parse(fs.readFileSync(diskFile, "utf8"));
    assert.deepStrictEqual(disk.chats[CHAT].enabled.sort(), ["common", "fujiang", "purge", "zfx"]);
    passed += 1; console.log("  ok   bindings.json 已落盘且结构正确");

    // 关掉全部可见项：铁律必须一起关
    for (const id of ["zfx", "fujiang"]) {
        await registrations.ipc["com.operit.persona_playground.panel.toggle"]({ chatId: CHAT, presetId: id });
    }
    const diskOff = JSON.parse(fs.readFileSync(path.join(TMP, "purge_bindings.json"), "utf8"));
    assert.deepStrictEqual(diskOff.chats[CHAT].enabled, [], "全关后磁盘上不该留下铁律");
    r = await finalizeHook.function(finalizeEvent(HOST_PROMPT));
    assert.ok(r, "全关后应返回清洗后的原文");
    assert.ok(!r.systemPrompt.includes("dsh-purge"), "全关后不该有注入块");
    assert.ok(!r.systemPrompt.includes("### 执行铁律"), "全关后铁律层不该在");
    passed += 1; console.log("  ok   全关后铁律一起关，finalize 回到不注入");

    console.log(`\n${passed} passed${process.exitCode ? ", with failures" : ""}`);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
})();