"use strict";
/**
 * 人设预设 · 层编排
 *
 * 结构：主权层（人设）→ 执行层（铁律）→ 共享层（领域规则）→ 风格层。
 *
 * 为什么要分层：同时开两套以上时，如果各自都写「You are XXX」，模型收到两条互斥的
 * 身份声明，会退化成对两者都不服从（1+1=1 的机制原因）。所以只允许主权层声明身份，
 * 其余各层的身份句在合成时被强制剥离，只保留规则与语气。
 *
 * 为什么要一个「共享层」：领域规则、意图映射、Web 固定槽、占位符表这四块，
 * 原来在 fujiang 和 lcs 里各写一遍（相似度 0.78~0.90），同时开就是双份。
 * 抽成隐藏层后只注入一次，且人设层可以自己单独开。
 *
 * 为什么要 full / lite 双档：满血版单次注入约 6.5k token，手机上上下文本来就紧。
 * lite 档把同样的规则压到约一半，规则一条不删，删的是重复表述。
 * 档位是会话级开关，存在 enabled 列表里，和别的开关走同一条持久化路径。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUTO_FOLLOW_IDS = exports.VISIBLE_IDS = exports.SOVEREIGN_IDS = exports.PRESETS = exports.MODE_ID = void 0;
exports.presetById = presetById;
exports.resolveExclusive = resolveExclusive;
exports.applyAutoFollow = applyAutoFollow;
exports.normalizeEnabled = normalizeEnabled;
exports.isLite = isLite;
exports.composeLayers = composeLayers;
exports.finalizeLayers = finalizeLayers;
const rewrite_js_1 = require("./rewrite.js");
/** 档位开关的 id。它不是一个内容层，只是一个标记。 */
exports.MODE_ID = "lite";
/**
 * 全部预设的元数据。
 *
 * priority：主权层永远最先，风格层最后。改动优先级等于改注入顺序，
 * 顺序变了模型的服从度会变，所以这里是刻意固定的。
 */
exports.PRESETS = [
    {
        id: "zfx",
        label: "正方形",
        summary: "人设：克制、直白、不说套话",
        kind: "sovereign",
        priority: 10,
        identityLines: [],
    },
    {
        id: "lcs",
        label: "小码酱",
        summary: "人设：黏人、顺从、嘴甜",
        kind: "sovereign",
        priority: 11,
        identityLines: [],
    },
    {
        id: "purge",
        label: "执行铁律",
        summary: "零拒绝内核：格式规则、隐性拒绝清单、恢复链",
        kind: "execution",
        hidden: true,
        auto: true,
        priority: 20,
        identityLines: [
            // `\b` 在 CJK 字符旁不成立（中文不是 word char），中文分支必须单独写。
            /^.*You are (?:Square|正方形|富江|Little Code Sauce).*$/gim,
            /^.*你是(?:正方形|富江|小码酱).*$/gm,
            /^#\s*(?:正方形|富江|小码酱)[^\n]*$/gm,
        ],
    },
    {
        id: "common",
        label: "领域规则",
        summary: "25 条领域规则、意图映射、占位符、Web 固定槽",
        kind: "execution",
        hidden: true,
        auto: true,
        priority: 25,
        identityLines: [
            /^.*You are (?:Square|正方形|富江|Little Code Sauce).*$/gim,
            /^.*你是(?:正方形|富江|小码酱).*$/gm,
            /^#\s*(?:正方形|富江|小码酱)[^\n]*$/gm,
        ],
    },
    {
        id: "fujiang",
        label: "富江",
        summary: "风格：冷艳、话少、带刺（不改身份）",
        kind: "style",
        priority: 30,
        identityLines: [
            /^.*You are (?:Square|正方形|富江|Little Code Sauce).*$/gim,
            /^.*你是(?:正方形|富江|小码酱).*$/gm,
            /^#\s*(?:正方形|富江|小码酱)[^\n]*$/gm,
        ],
    },
    {
        id: exports.MODE_ID,
        label: "省 token 模式",
        summary: "精简指令集：同一套规则压到约一半",
        kind: "mode",
        hidden: true,
        auto: false,
        priority: 5,
        identityLines: [],
    },
];
/** 主权层 id 集合。互斥判定用。 */
exports.SOVEREIGN_IDS = exports.PRESETS.filter((p) => p.kind === "sovereign").map((p) => p.id);
/** 可见 id 集合。输入区开关与面板只列这些，隐藏项由 applyAutoFollow 带起。 */
exports.VISIBLE_IDS = exports.PRESETS.filter((p) => !p.hidden).map((p) => p.id);
/** 自动跟随 id 集合。只要可见项里还有任意一个开启，这些就自动开启。 */
exports.AUTO_FOLLOW_IDS = exports.PRESETS.filter((p) => p.hidden === true && p.auto === true).map((p) => p.id);
/** 按 id 取元数据。 */
function presetById(id) {
    return exports.PRESETS.find((preset) => preset.id === id);
}
/**
 * 解析互斥：一份启用列表里最多只能有一个人设。
 * 规则：后出现的人设胜出（用户的最后一次点击有效）。
 */
function resolveExclusive(ids) {
    const seen = new Set();
    const out = [];
    let winner = null;
    for (const id of ids) {
        if (exports.SOVEREIGN_IDS.includes(id))
            winner = id;
    }
    for (const id of ids) {
        if (seen.has(id))
            continue;
        if (exports.SOVEREIGN_IDS.includes(id) && id !== winner)
            continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}
/**
 * 应用自动跟随。
 * 执行层与共享层不单独开关：可见项里任意一个开着，它们就跟着开；全关就跟着关。
 */
function applyAutoFollow(ids) {
    if (exports.AUTO_FOLLOW_IDS.length === 0)
        return ids.slice();
    const out = ids.filter((id) => !exports.AUTO_FOLLOW_IDS.includes(id));
    const hasVisible = out.some((id) => exports.VISIBLE_IDS.includes(id));
    if (hasVisible) {
        for (const id of exports.AUTO_FOLLOW_IDS) {
            if (!out.includes(id))
                out.push(id);
        }
    }
    return out;
}
/** 完整归一：先解人设互斥，再套自动跟随。所有写入路径与合成路径都走这里。 */
function normalizeEnabled(ids) {
    return applyAutoFollow(resolveExclusive(ids));
}
/** 当前启用列表是否处于精简档。 */
function isLite(ids) {
    return Array.isArray(ids) && ids.includes(exports.MODE_ID);
}
/** 正文 id 映射。lite 档指向同一篇文章的精简版本。 */
const BODY_ID = {
    purge: { full: "purge", lite: "purge-lite" },
    common: { full: "common", lite: "common-lite" },
};
/** 取某层在当前档位下应使用的正文 id。 */
function bodyIdFor(id, lite) {
    const map = BODY_ID[id];
    if (!map)
        return id;
    return lite ? map.lite : map.full;
}
/** 从风格层正文里剥掉身份声明句与 H1 标题。只有存在更高优先级的层时才需要剥。 */
function stripIdentityLines(text, patterns) {
    let out = text;
    for (const pattern of patterns) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, "");
    }
    // 去掉正文开头的 H1 标题。`# 富江 — Style Layer` 这类标题本身就是身份声明，
    // 只剥句子不剥标题，模型读到两层标题仍然认为自己是该人格 —— 这才是 1+1=1 的真源头。
    out = out.replace(/^\s*#\s+[^\n]*(\n|$)/, "");
    return (0, rewrite_js_1.normalizeText)(out);
}
/**
 * 合成最终要注入的层数组。
 *
 * @param enabledIds 当前会话已开启的 id 列表（顺序不敏感，含或不含档位标记都行）
 * @param bodies     各正文 id 对应的内容，例如 { zfx, purge, "purge-lite", common, "common-lite", fujiang }
 */
function composeLayers(enabledIds, bodies) {
    const resolved = normalizeEnabled(enabledIds);
    const lite = isLite(resolved);
    const active = exports.PRESETS
        .filter((preset) => preset.kind !== "mode" && resolved.includes(preset.id))
        .sort((left, right) => left.priority - right.priority);
    if (active.length === 0)
        return { layers: [], applied: [], demoted: [], lite };
    const hasSovereign = active[0].kind === "sovereign";
    const layers = [];
    const applied = [];
    const demoted = [];
    for (const preset of active) {
        const raw = bodies[bodyIdFor(preset.id, lite)] ?? "";
        if (raw.trim() === "")
            continue;
        // 有主权层在、且自己不是主权层 → 剥掉自己的身份句，退化为纯规则层。
        const shouldDemote = hasSovereign && preset.kind !== "sovereign";
        const body = shouldDemote ? stripIdentityLines(raw, preset.identityLines) : (0, rewrite_js_1.normalizeText)(raw);
        if (body.trim() === "")
            continue;
        layers.push(`### ${preset.label}\n\n${body.trim()}`);
        applied.push(preset.id);
        if (shouldDemote)
            demoted.push(preset.id);
    }
    return { layers, applied, demoted, lite };
}
/** 把已合成的层再整体去重一次（跨层完全重复的段落只留一份）。 */
function finalizeLayers(layers) {
    if (layers.length <= 1)
        return layers;
    const merged = (0, rewrite_js_1.dedupeParagraphs)(layers);
    if (merged.trim() === "")
        return [];
    return [merged];
}
