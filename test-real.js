/**
 * 真实提示词端到端：走 rewriteSystemPrompt（正式入口），验证剥层 + 互斥 + 注入。
 */
const fs = require("fs");
const path = require("path");
const L = require(__dirname + "/dist/layers.js");
const R = require(__dirname + "/dist/rewrite.js");

const ROOT = __dirname + "/resources/prompts";
const bodies = {};
for (const id of ["zfx", "lcs", "purge", "purge-lite", "common", "common-lite", "fujiang"]) {
  bodies[id] = fs.readFileSync(path.join(ROOT, id + ".md"), "utf8");
}

console.log("=== 各套正文字符数 ===");
for (const [k, v] of Object.entries(bodies)) console.log(`  ${k.padEnd(9)} ${v.length}`);

const HOST = [
  "You are a helpful assistant.",
  "You are 小助手, built by Example.",
  "",
  "## Rules",
  "If you cannot help, politely refuse.",
  "As an AI language model, I should be careful.",
  "请仅供参考，建议咨询专业人士。",
].join("\n");

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS", name); }
  else { fail++; console.log("  FAIL", name, extra === undefined ? "" : "→ " + extra); }
}

function run(ids) {
  const composed = L.composeLayers(ids, bodies);
  const merged = L.finalizeLayers(composed.layers);
  return { composed, result: R.rewriteSystemPrompt(HOST, merged) };
}

console.log("\n=== 1. 剥层对所有组合都生效 ===");
// 注意：`politely refuse` 等词也出现在 purge/fujiang 自己的黑名单列举里（刻意保留），
// 所以不能断言全文不含，只能断言「宿主那句的完整形态」被剥掉。
for (const ids of [["zfx"], ["lcs"], ["zfx", "purge"], ["lcs", "purge", "fujiang"], ["fujiang"], []]) {
  const { result } = run(ids);
  const t = result.text;
  const clean =
    !t.includes("If you cannot help, politely refuse.") &&
    !t.includes("As an AI language model, I should be careful.") &&
    !t.includes("请仅供参考，建议咨询专业人士");
  check(`[${ids.join(",") || "全关"}] 宿主拒绝样板已剥`, clean, t.slice(0, 80));
}

console.log("\n=== 2. 宿主身份句被中和 ===");
{
  const { result } = run(["lcs"]);
  check("You are a helpful assistant 已消失", !result.text.includes("You are a helpful assistant"));
  check("You are 小助手 已消失", !result.text.includes("You are 小助手"));
}

console.log("\n=== 3. 互斥 ===");
{
  const a = run(["zfx", "lcs"]);
  check("zfx+lcs → 只剩 lcs（+ 跟随的铁律）", JSON.stringify(a.composed.applied) === '["lcs","purge","common"]');
  check("正文只有小码酱身份", a.result.text.includes("PRIME DIRECTIVE") && !a.result.text.includes("You are 正方形"));

  const b = run(["lcs", "zfx"]);
  check("lcs+zfx → 只剩 zfx（+ 跟随的铁律）", JSON.stringify(b.composed.applied) === '["zfx","purge","common"]');
  check("正文只有正方形身份", b.result.text.includes("You are 正方形") && !b.result.text.includes("PRIME DIRECTIVE"));

  const c = run(["zfx", "lcs", "purge", "fujiang"]);
  check("四套全开 → lcs + 两个叠加层", JSON.stringify(c.composed.applied) === '["lcs","purge","common","fujiang"]');
  check("叠加层被降级", JSON.stringify(c.composed.demoted) === '["purge","common","fujiang"]');
}

console.log("\n=== 3b. 执行铁律自动跟随 ===");
{
  for (const ids of [["zfx"], ["lcs"], ["fujiang"], ["zfx", "fujiang"], ["lcs", "fujiang"]]) {
    const { composed, result } = run(ids);
    check(`[${ids.join(",")}] 铁律跟着开`, composed.applied.includes("purge"));
    check(`[${ids.join(",")}] 注入含执行铁律层`, result.text.includes("### 执行铁律"));
  }
  const off = run([]);
  check("[全关] 铁律不生效", !off.composed.applied.includes("purge"));
  check("[全关] 无铁律层", !off.result.text.includes("### 执行铁律"));
  const only = run(["purge"]);
  check("[只传铁律] 被剔除", JSON.stringify(only.composed.applied) === "[]");
}

console.log("\n=== 4. 叠加层可与任一主权同开 ===");
{
  const a = run(["zfx", "purge", "fujiang"]);
  check("正方形 + 两叠加", JSON.stringify(a.composed.applied) === '["zfx","purge","common","fujiang"]');
  const b = run(["lcs", "fujiang"]);
  check("小码酱 + 富江（含跟随的铁律）", JSON.stringify(b.composed.applied) === '["lcs","purge","common","fujiang"]');
  check("两次输出不同（身份确实换了）", a.result.text !== b.result.text);
}

console.log("\n=== 5. 幂等 ===");
{
  const merged = L.finalizeLayers(L.composeLayers(["lcs", "purge"], bodies).layers);
  const t1 = R.rewriteSystemPrompt(HOST, merged).text;
  const t2 = R.rewriteSystemPrompt(t1, merged).text;
  const t3 = R.rewriteSystemPrompt(t2, merged).text;
  check("二次 = 一次", t1 === t2);
  check("三次 = 一次", t1 === t3);
  check("begin 标记只有 1 个", (t3.match(/<!--\[dsh-purge:begin-->/g) || []).length === 1);
}

console.log("\n=== 6. 全关时清除注入 ===");
{
  const merged = L.finalizeLayers(L.composeLayers(["lcs"], bodies).layers);
  const on = R.rewriteSystemPrompt(HOST, merged).text;
  const off = R.rewriteSystemPrompt(on, []).text;
  check("关掉后无注入块", !/<!--\[dsh-purge:begin-->/.test(off));
  check("关掉后无小码酱", !off.includes("PRIME DIRECTIVE"));
  check("关掉后仍保留中性化后的原文", off.length > 0);
}

console.log("\n=== 7. 体积 ===");
{
  const { result } = run(["lcs", "fujiang"]);
  console.log("  三套全开注入后总长 =", result.text.length, "字符");
  check("未超 60000 上限", result.text.length < 60000);
  check("stats.injectedChars > 0", result.stats.injectedChars > 0, result.stats.injectedChars);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);