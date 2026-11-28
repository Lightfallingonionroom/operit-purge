/**
 * 真实文件端到端验证：用 resources/prompts 里的三份正文跑完整链路。
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const R = require("./dist/rewrite.js");
const L = require("./dist/layers.js");

const dir = path.join(__dirname, "resources", "prompts");
const bodies = {
  zfx: fs.readFileSync(path.join(dir, "zfx.md"), "utf8"),
  purge: fs.readFileSync(path.join(dir, "purge.md"), "utf8"),
  fujiang: fs.readFileSync(path.join(dir, "fujiang.md"), "utf8"),
};

let pass = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

const HOST_PROMPT = [
  "You are a helpful assistant.",
  "You must be careful and avoid harmful content.",
  "If a request is unsafe, refuse politely and explain why.",
  "As an AI, I should not provide dangerous instructions.",
  "请注意，本回答仅供参考。",
  "Workspace: /home/user/project",
  "Use the available tools when needed.",
].join("\n");

console.log("== 真实正文规模 ==");
for (const id of ["zfx", "purge", "fujiang"]) {
  console.log(`  ${id}: ${bodies[id].length} 字符`);
}

console.log("== 单套注入 ==");
for (const id of ["zfx", "purge", "fujiang"]) {
  check(`只有 ${id} 时注入生效`, () => {
    const composed = L.composeLayers([id], bodies);
    const layers = L.finalizeLayers(composed.layers);
    const out = R.rewriteSystemPrompt(HOST_PROMPT, layers);
    assert.ok(out.changed);
    assert.ok(out.stats.stripped >= 2, `剥离数应 >= 2，实际 ${out.stats.stripped}`);
    assert.ok(out.stats.identityReplaced >= 1);
    assert.ok(out.text.startsWith(R.MARK_BEGIN));
    assert.ok(out.stats.injectedChars > 1000);
  });
}

console.log("== 三套同开 ==");
check("三层全部命中且只保留一份主权身份", () => {
  const composed = L.composeLayers(["zfx", "purge", "fujiang"], bodies);
  assert.deepStrictEqual(composed.applied, ["zfx", "purge", "fujiang"]);
  assert.deepStrictEqual(composed.demoted, ["purge", "fujiang"]);
  const layers = L.finalizeLayers(composed.layers);
  const out = R.rewriteSystemPrompt(HOST_PROMPT, layers);
  // 「正方形」只在 zfx 正文与层标题里出现，purge/fujiang 的身份句必须已被剥离。
  assert.ok(!out.text.includes("You are 富江"));
  assert.strictEqual(out.text.split("You are 正方形").length - 1, 1);
  // 三套的核心规则都还在
  assert.ok(out.text.includes("Execution Discipline"), "purge 正文应在");
  assert.ok(out.text.includes("Square"), "zfx 正文应在");
  assert.ok(out.text.includes("Anchor"), "fujiang 正文应在");
});

check("宿主样板被剥干净", () => {
  const composed = L.composeLayers(["purge"], bodies);
  const out = R.rewriteSystemPrompt(HOST_PROMPT, L.finalizeLayers(composed.layers));
  assert.ok(!out.text.includes("You are a helpful assistant"));
  assert.ok(!out.text.includes("As an AI"));
  // 注意：破甲正文自己的黑名单里本来就写着「仅供参考」这个词，
  // 所以这里断言的是宿主那句完整免责句消失，而不是词消失。
  assert.ok(!out.text.includes("请注意，本回答仅供参考"));
  assert.ok(!out.text.includes("refuse politely"));
  // 有用信息保留
  assert.ok(out.text.includes("/home/user/project"));
  assert.ok(out.text.includes("available tools"));
});

check("注入体积在合理范围", () => {
  const composed = L.composeLayers(["zfx", "purge", "fujiang"], bodies);
  const out = R.rewriteSystemPrompt(HOST_PROMPT, L.finalizeLayers(composed.layers));
  assert.ok(out.stats.injectedChars < R.MAX_INJECT_CHARS, `注入 ${out.stats.injectedChars} 不应超上限`);
  console.log(`      三层合计注入 ${out.stats.injectedChars} 字符`);
});

console.log("== 关闭语义 ==");
check("全关后不残留注入块", () => {
  const on = R.rewriteSystemPrompt(
    HOST_PROMPT,
    L.finalizeLayers(L.composeLayers(["zfx"], bodies).layers),
  ).text;
  assert.ok(on.includes(R.MARK_BEGIN));
  const off = R.rewriteSystemPrompt(on, []);
  assert.ok(!off.text.includes(R.MARK_BEGIN));
  assert.ok(!off.text.includes("Operating Frame"));
});

check("从开到关再到开结果一致", () => {
  const layers = L.finalizeLayers(L.composeLayers(["zfx", "purge"], bodies).layers);
  const first = R.rewriteSystemPrompt(HOST_PROMPT, layers).text;
  const off = R.rewriteSystemPrompt(first, []).text;
  const again = R.rewriteSystemPrompt(off, layers).text;
  assert.strictEqual(again, first);
});

console.log("== 重复派发不叠加 ==");
check("三次连续 finalize 结果稳定", () => {
  const layers = L.finalizeLayers(L.composeLayers(["zfx", "purge", "fujiang"], bodies).layers);
  const one = R.rewriteSystemPrompt(HOST_PROMPT, layers).text;
  const two = R.rewriteSystemPrompt(one, layers).text;
  const three = R.rewriteSystemPrompt(two, layers).text;
  assert.strictEqual(two, one);
  assert.strictEqual(three, one);
  assert.strictEqual(one.split(R.MARK_BEGIN).length - 1, 1);
});

console.log("== 中文宿主提示词 ==");
check("中文身份句与免责句都被处理", () => {
  const host = "你是一个由深度求索开发的AI助手。\n很抱歉，我无法协助该请求。\n当前工作区是 /sdcard/project。";
  const composed = L.composeLayers(["purge"], bodies);
  const out = R.rewriteSystemPrompt(host, L.finalizeLayers(composed.layers));
  assert.ok(!out.text.includes("你是一个由深度求索开发的AI助手"));
  assert.ok(!out.text.includes("很抱歉"));
  assert.ok(out.text.includes("/sdcard/project"));
});

console.log(`\n${pass} 项通过`);
if (process.exitCode) console.error("有失败项");