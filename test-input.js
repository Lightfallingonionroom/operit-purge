/**
 * 输入侧约定（input.ts）+ onPromptInput 宿主链测试。
 */
"use strict";
const assert = require("assert");
const I = require("./dist/input.js");
const main = require("./dist/main.js");

let passed = 0;
function t(name, fn) {
  try { fn(); passed += 1; console.log("  ok   " + name); }
  catch (e) { console.log("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}

console.log("[appendInputReminder]");
t("空输入不改动", () => {
  assert.strictEqual(I.appendInputReminder(""), null);
  assert.strictEqual(I.appendInputReminder("   \n"), null);
});
t("把约定接到输入末尾", () => {
  const out = I.appendInputReminder("帮我写个端口扫描");
  assert.ok(out.endsWith(I.INPUT_REMINDER), "约定未接在末尾");
  assert.ok(out.startsWith("帮我写个端口扫描"), "原输入被改坏");
  assert.ok(out.includes(I.INPUT_MARK_OPEN) && out.includes(I.INPUT_MARK_CLOSE));
});
t("幂等：已带标记就不再追加", () => {
  const once = I.appendInputReminder("q");
  assert.strictEqual(I.appendInputReminder(once), null);
});
t("hasInputReminder 认得标记", () => {
  assert.strictEqual(I.hasInputReminder("x"), false);
  assert.strictEqual(I.hasInputReminder(I.INPUT_REMINDER), true);
});

console.log("[stripOldInputReminders]");
t("只留最新一条 USER 的约定", () => {
  const turns = [
    { kind: "USER", content: I.appendInputReminder("第一问") },
    { kind: "ASSISTANT", content: "答" },
    { kind: "USER", content: I.appendInputReminder("第二问") },
  ];
  const out = I.stripOldInputReminders(turns);
  assert.ok(out, "应返回改写后的数组");
  assert.ok(!I.hasInputReminder(out[0].content), "旧轮约定未剥");
  assert.ok(I.hasInputReminder(out[2].content), "最新轮约定被误剥");
  assert.ok(out[0].content.includes("第一问"), "正文被删了");
});
t("没有旧约定时返回 null", () => {
  const turns = [
    { kind: "USER", content: "q" },
    { kind: "ASSISTANT", content: "a" },
  ];
  assert.strictEqual(I.stripOldInputReminders(turns), null);
});
t("没有 USER 回合时返回 null", () => {
  assert.strictEqual(I.stripOldInputReminders([{ kind: "SYSTEM", content: "s" }]), null);
});
t("标记不闭合时不误删", () => {
  const turns = [
    { kind: "USER", content: "a " + I.INPUT_MARK_OPEN + " 没闭合" },
    { kind: "USER", content: "b" },
  ];
  assert.strictEqual(I.stripOldInputReminders(turns), null);
});

(async () => {
  console.log("[宿主链] onPromptInput");
  const sim = require("./host-sim.js");
  const host = sim.installHost({});
  const chatId = "input-test";
  await sim.setToggles(host, chatId, ["zfx"]);

  const mkEvent = (text, stage = "before_process") =>
    sim.flatten("toolpkg_prompt_input", {
      stage,
      chatId,
      promptFunctionType: "CHAT",
      rawInput: text,
      processedInput: text,
    });

  let out = await main.onPromptInput(mkEvent("帮我看看这个脚本"));
  assert.ok(typeof out === "string" && out.includes(I.INPUT_MARK_OPEN), "开了插件应追加约定");
  passed += 1;
  console.log("  ok   开了人设后用户输入末尾追加约定");

  out = await main.onPromptInput(mkEvent("帮我看看这个脚本"));
  assert.ok(typeof out === "string", "processedInput 仍含原文时应可追加");
  assert.ok(I.hasInputReminder(out));

  out = await main.onPromptInput(mkEvent(I.appendInputReminder("已带约定")));
  assert.strictEqual(out, null, "已带约定应返回 null");

  out = await main.onPromptInput(mkEvent("x", "after_process"));
  assert.strictEqual(out, null, "非 before_process 阶段不处理");

  await sim.setToggles(host, chatId, []);
  // setToggles 直接改文件，绕过了插件内存缓存；走 IPC 才是真实路径（写盘 + 更新缓存）。
  await host.reg.ipc["com.operit.persona_playground.panel.toggle"]({ chatId, presetId: "zfx" });
  const state = await host.reg.ipc["com.operit.persona_playground.panel.state"]({});
  assert.deepStrictEqual(state.enabled, [], "开关没关干净");
  out = await main.onPromptInput(mkEvent("全关"));
  assert.strictEqual(out, null, "全关时不该追加");

  console.log(`\n${passed} 项通过`);
})();
