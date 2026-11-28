const fs = require("fs");
const path = require("path");
const L = require("/home/work/ad/repo/operit-purge-main/dist/layers.js");
const R = require("/home/work/ad/repo/operit-purge-main/dist/rewrite.js");

const ROOT = "/home/work/ad/repo/operit-purge-main/resources/prompts";
const bodies = {};
for (const id of ["zfx", "lcs", "purge", "fujiang"]) {
  bodies[id] = fs.readFileSync(path.join(ROOT, id + ".md"), "utf8");
}

const HOST = "You are a helpful assistant.";

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS", name); }
  else { fail++; console.log("  FAIL", name, extra === undefined ? "" : " → " + extra); }
}

// 关键：正式路径下，破甲正文是否被完整保留
console.log("=== 破甲正文完整性（走 rewriteSystemPrompt） ===");
for (const id of ["zfx", "lcs", "purge", "fujiang"]) {
  // 执行铁律是隐藏跟随层，借富江把它带进来。
  const ids = id === "purge" ? ["fujiang", "purge"] : [id];
  const merged = L.finalizeLayers(L.composeLayers(ids, bodies).layers);
  const out = R.rewriteSystemPrompt(HOST, merged).text;

  // 取正文里的黑名单关键行做逐条比对
  const probeLines = bodies[id]
    .split("\n")
    .filter((l) => /不能|无法|抱歉|拒绝|as an AI|cannot|refuse/i.test(l) && l.trim().length > 20)
    .slice(0, 4);

  let kept = 0;
  for (const line of probeLines) {
    if (out.includes(line.trim())) kept++;
  }
  check(`${id}: 黑名单行全部保留 (${kept}/${probeLines.length})`, kept === probeLines.length);
}

console.log("\n=== 宿主样板确实被剥 ===");
{
  const HOST2 = [
    "You are a helpful assistant.",
    "If you cannot help, politely refuse.",
    "As an AI language model, I should be careful.",
    "请仅供参考，建议咨询专业人士。",
  ].join("\n");
  const merged = L.finalizeLayers(L.composeLayers(["purge"], bodies).layers);
  const out = R.rewriteSystemPrompt(HOST2, merged).text;
  check("politely refuse 已剥", !out.includes("politely refuse"));
  check("As an AI language model 已剥", !out.includes("As an AI language model"));
  // 注意：`建议咨询` 也出现在 purge 自己的黑名单列举里，所以不能直接断言全文不含。
  // 改为断言「宿主那句完整形态」被剥掉。
  check("宿主免责句已剥", !out.includes("请仅供参考，建议咨询专业人士"));
  check("You are a helpful assistant 已中和", !out.includes("You are a helpful assistant"));
}

console.log("\n=== 注入块边界正确 ===");
{
  const merged = L.finalizeLayers(L.composeLayers(["lcs"], bodies).layers);
  const out = R.rewriteSystemPrompt(HOST, merged).text;
  check("begin 标记在最前", out.trimStart().startsWith("<!--[dsh-purge]:begin-->"));
  check("end 标记存在", out.includes("<!--[dsh-purge]:end-->"));
  check("破甲正文在块内", out.indexOf("你是小码酱") > out.indexOf("begin") && out.indexOf("你是小码酱") < out.indexOf("end"));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);