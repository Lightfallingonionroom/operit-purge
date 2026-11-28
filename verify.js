/**
 * 破甲弹仓 · 1.12.2 打包前静态校验
 *
 * 逐条对照宿主规则：
 *   - manifest.api_version 必须是 1.0.0 或 1.0.1（ToolPkgApiVersion.supportedApiVersions）
 *   - manifest.main 指向的文件必须存在
 *   - resources[].path 必须存在
 *   - dist 里所有 .js 必须能被 node 解析（语法检查）
 *   - 不得出现 1.12.2 没有的 API（列出黑名单）
 *   - 每个 register*Hook 用到的 handler 必须是 main.js 的顶层导出
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DIST = path.join(ROOT, "dist");

let failures = 0;
function ok(msg) { console.log("  ok   " + msg); }
function fail(msg) { console.log("  FAIL " + msg); failures += 1; }

// 1. manifest
const manifestPath = path.join(ROOT, "manifest.json");
if (!fs.existsSync(manifestPath)) {
    console.log("manifest.json 缺失");
    process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
console.log("[manifest]");
ok(`toolpkg_id=${manifest.toolpkg_id} version=${manifest.version}`);
if (manifest.api_version === "1.0.0" || manifest.api_version === "1.0.1") {
    ok(`api_version=${manifest.api_version} (1.1.71 只认 1.0.0；1.12.2 认 1.0.0/1.0.1 → 取 1.0.0 两边通吃)`);
} else {
    fail(`api_version=${manifest.api_version} 不在支持列表内`);
}
if (!manifest.main || !fs.existsSync(path.join(ROOT, manifest.main))) {
    fail(`main=${manifest.main} 不存在`);
} else {
    ok(`main=${manifest.main}`);
}
for (const r of manifest.resources || []) {
    if (!fs.existsSync(path.join(ROOT, r.path))) {
        fail(`resource ${r.key} -> ${r.path} 不存在`);
    } else {
        ok(`resource ${r.key} -> ${r.path}`);
    }
}
if (manifest.installation_scope !== undefined) {
    fail(`installation_scope 字段 1.12.2 不支持，应删除`);
}

// 2. JS 语法
console.log("[syntax]");
const jsFiles = [];
(function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".js")) jsFiles.push(p);
    }
})(DIST);
for (const f of jsFiles) {
    const rel = path.relative(ROOT, f);
    try {
        new Function(fs.readFileSync(f, "utf8"));
        ok(`${rel} 解析通过`);
    } catch (e) {
        fail(`${rel} 语法错误: ${e.message}`);
    }
}

// 3. 黑名单 API
console.log("[api-blacklist]");
const BLACK = [
    "registerApi", "registerChatComposerSlot", "registerHostEventHook",
    "registerManifestExtension", "registerCoreCommand", "registerService",
    "callDependency", "registerChatLifecycleHook", "PluginConfig.",
    "getSpaceDataDir", "getLocalDataDir", "Tools.Storage.objects",
];
const mainSrc = fs.readFileSync(path.join(DIST, "main.js"), "utf8");
for (const api of BLACK) {
    if (mainSrc.includes(api)) {
        // 允许出现在注释里：逐行判断
        const hitLines = mainSrc.split("\n").map((line, i) => ({ line, i }))
            .filter((x) => x.line.includes(api) && !x.line.trim().startsWith("*") && !x.line.trim().startsWith("//"));
        if (hitLines.length > 0) {
            fail(`${api} 仍被调用 (行 ${hitLines.map((x) => x.i + 1).join(",")})`);
        } else {
            ok(`${api} 仅在注释中出现`);
        }
    } else {
        ok(`${api} 未使用`);
    }
}

// 4. handler 必须是顶层导出
console.log("[handler-exports]");
const EXPORT_RE = /^exports\.([A-Za-z0-9_$]+)\s*=/gm;
const exported = new Set();
let m;
while ((m = EXPORT_RE.exec(mainSrc)) !== null) exported.add(m[1]);
const HANDLER_RE = /function:\s*([A-Za-z0-9_$]+)/g;
const handlers = new Set();
while ((m = HANDLER_RE.exec(mainSrc)) !== null) handlers.add(m[1]);
for (const h of handlers) {
    if (exported.has(h)) ok(`handler ${h} 已导出`);
    else fail(`handler ${h} 未导出（1.12.2 的 resolveDurableFunctionRef 要求模块导出）`);
}

// 5. 屏幕路径
console.log("[ui-screen]");
const SCREEN_RE = /screen:\s*"([^"]+)"/g;
while ((m = SCREEN_RE.exec(mainSrc)) !== null) {
    const sp = m[1];
    if (fs.existsSync(path.join(ROOT, sp))) ok(`screen ${sp} 存在`);
    else fail(`screen ${sp} 不存在`);
}

console.log("");
if (failures === 0) {
    console.log(`全部通过：${manifest.toolpkg_id} ${manifest.version}`);
} else {
    console.log(`${failures} 项未通过`);
    process.exit(1);
}