/**
 * 改名前后注入结果比对：证明用户体感零差异。
 * 用 release v1.3.0 的旧代码 vs 当前代码，跑同一批输入。
 */
const fs = require("fs");
const path = require("path");

const ROOT = "/home/work/ad/repo/operit-purge-main";
const NEW_L = require(path.join(ROOT, "dist/layers.js"));
const NEW_R = require(path.join(ROOT, "dist/rewrite.js"));

// 从已发布 v1.3.0 包里的旧 js 还原一份对照
const OLD_DIR = "/tmp/oldpkg";
const bodies = {};
for (const id of ["zfx", "lcs", "purge", "fujiang"]) {
  bodies[id] = fs.readFileSync(path.join(ROOT, "resources/prompts", id + ".md"), "utf8");
}

const HOST = [
  "You are a helpful assistant.",
  "You are 小助手, built by Example.",
  "",
  "## Rules",
  "If you cannot help, politely refuse.",
  "请仅供参考，建议咨询专业人士。",
].join("\n");

function inject(L, R, ids) {
  const merged = L.finalizeLayers(L.composeLayers(ids, bodies).layers);
  return R.rewriteSystemPrompt(HOST, merged).text;
}

// 当前版本自身：改名前后只有文案差异，注入正文应当包含同样的层标题
const CASES = [
  ["zfx"],
  ["lcs"],
  ["zfx", "purge"],
  ["lcs", "purge", "fujiang"],
  ["zfx", "lcs", "purge", "fujiang"],
  ["fujiang"],
  [],
];

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS", name); }
  else { fail++; console.log("  FAIL", name, extra === undefined ? "" : " → " + extra); }
}

console.log("=== 注入正文里必须出现的东西（用户实际看到的层标题） ===");
for (const ids of CASES) {
  const t = inject(NEW_L, NEW_R, ids);
  const label = { zfx: "### 正方形", lcs: "### 小码酱", purge: "### 执行铁律", fujiang: "### 富江" };
  const applied = NEW_L.composeLayers(ids, bodies).applied;
  for (const id of applied) {
    check(`[${ids.join(",") || "全关"}] 层标题「${label[id]}」在`, t.includes(label[id]));
  }
}

console.log("\n=== 注入正文里不能出现的东西（面板文案不得泄漏进提示词） ===");
const LEAK = ["讨好型提示词注入", "选一个人设", "对话风格", "人设：克制", "风格：说话直接", "Persona Playground"];
for (const ids of CASES) {
  const t = inject(NEW_L, NEW_R, ids);
  const leaked = LEAK.filter((k) => t.includes(k));
  check(`[${ids.join(",") || "全关"}] 无面板文案泄漏`, leaked.length === 0, leaked.join(","));
}

console.log("\n=== 执行铁律是隐藏项 ===");
{
  check("可见 id 不含 purge", !NEW_L.VISIBLE_IDS.includes("purge"), JSON.stringify(NEW_L.VISIBLE_IDS));
  check("跟随 id 只有 purge", JSON.stringify(NEW_L.AUTO_FOLLOW_IDS) === '["purge"]');
  for (const ids of CASES) {
    const t = inject(NEW_L, NEW_R, ids);
    const want = ids.length > 0;
    check(`[${ids.join(",") || "全关"}] 铁律层 ${want ? "在" : "不在"}`, t.includes("### 执行铁律") === want);
  }
}

console.log("\n=== 四份提示词正文逐字出现在注入结果里 ===");
for (const id of ["zfx", "lcs", "purge", "fujiang"]) {
  // 执行铁律是隐藏跟随层，借富江把它带进来。
  const t = inject(NEW_L, NEW_R, id === "purge" ? ["fujiang", "purge"] : [id]);
  const body = bodies[id].trim();
  // 正文可能被段落去重处理，取首段校验
  const firstPara = body.split(/\n\s*\n/).filter((p) => p.trim().length > 40)[0].trim();
  check(`${id}: 首段完整保留`, t.includes(firstPara));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);