/**
 * 破甲弹仓 · 打包脚本
 *
 * 产出：com.operit.persona_playground.toolpkg（zip 格式，根目录直接放 manifest.json）
 * 排除：verify.js / build.js / *.md / *.ts / 任何开发期文件
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = __dirname;
const OUT = path.join(ROOT, "com.operit.persona_playground.toolpkg");

// 先跑校验
try {
    const out = execFileSync("node", [path.join(ROOT, "verify.js")], { encoding: "utf8" });
    if (!/全部通过/.test(out)) {
        console.error(out);
        process.exit(1);
    }
} catch (e) {
    console.error("verify 失败：", e.stdout || e.message);
    process.exit(1);
}

// 收集要打包的文件
const files = [];
(function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "verify.js" || entry.name === "build.js") continue;
        const p = path.join(dir, entry.name);
        const rel = path.relative(ROOT, p);
        if (entry.isDirectory()) walk(p);
        else files.push(rel);
    }
})(ROOT);

const INCLUDE = [
    "manifest.json",
    /^dist\/.*\.js$/,
    /^resources\/.*/,
];
const picked = files.filter((f) => INCLUDE.some((re) => typeof re === "string" ? f === re : re.test(f)));

// 写 zip（python zipfile，避免依赖系统 zip）
const script = `
import zipfile, os, sys
root = ${JSON.stringify(ROOT)}
out = ${JSON.stringify(OUT)}
files = ${JSON.stringify(picked)}
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in files:
        z.write(os.path.join(root, f), f)
print("wrote", out, os.path.getsize(out), "bytes", len(files), "files")
`;
fs.writeFileSync(path.join(ROOT, ".pack.py"), script);
try {
    console.log(execFileSync("python3", [path.join(ROOT, ".pack.py")], { encoding: "utf8" }));
} finally {
    fs.unlinkSync(path.join(ROOT, ".pack.py"));
}
for (const f of picked) console.log("  +", f);