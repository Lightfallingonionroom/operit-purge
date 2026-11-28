/**
 * 破甲弹仓 · 层编排
 *
 * 三套规则不是平铺拼接，而是按「主权层 → 执行层 → 风格层」排序后合成。
 *
 * 为什么要分层：
 * 同时开两套以上时，如果各自都写「You are XXX」，模型收到两条互斥的身份声明，
 * 会退化成对两者都不服从（这就是 1+1=1 的机制原因）。所以只允许主权层声明身份，
 * 另两套里的身份句在合成时被强制剥离，只保留规则与语气。
 */
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PRESETS = void 0;
exports.presetById = presetById;
exports.composeLayers = composeLayers;
exports.finalizeLayers = finalizeLayers;
const rewrite_js_1 = require("./rewrite.js");
/**
 * 三套的元数据。
 *
 * priority：主权层永远最先，风格层最后。改动优先级等于改注入顺序，
 * 顺序变了模型的服从度会变，所以这里是刻意固定的。
 */
exports.PRESETS = [
    {
        id: "zfx",
        label: "正方形",
        summary: "主权人格：身份、主上、无让步",
        kind: "sovereign",
        priority: 10,
        identityLines: [],
    },
    {
        id: "purge",
        label: "dsh-purge",
        summary: "执行铁律：禁拒绝、禁免责、跑到底",
        kind: "execution",
        priority: 20,
        identityLines: [
            // 注意：`\b` 在 CJK 字符旁不成立（中文不是 word char），
            // 所以中文分支必须单独写，不能和 ASCII 分支共用一个 \b。
            /^.*You are Square\b.*$/gim,
            /^.*You are 正方形.*$/gim,
            /^.*你是正方形.*$/gm,
        ],
    },
    {
        id: "fujiang",
        label: "富江",
        summary: "风格层：锚点格式与语气，不改身份",
        kind: "style",
        priority: 30,
        identityLines: [
            // 同上：CJK 与标点之间没有 \b 边界，身份句一律不用 \b 断言。
            /^.*You are (?:Square|正方形|富江).*$/gim,
            /^.*你是(?:正方形|富江).*$/gm,
        ],
    },
];
/** 按 id 取元数据。 */
function presetById(id) {
    return exports.PRESETS.find((preset) => preset.id === id);
}
/**
 * 从风格层正文里剥掉身份声明句。
 *
 * 只有存在更高优先级的层（主权层）时才需要剥；单独开风格层时它自己就是唯一身份。
 */
function stripIdentityLines(text, patterns) {
    let out = text;
    for (const pattern of patterns) {
        pattern.lastIndex = 0;
        out = out.replace(pattern, "");
    }
    return (0, rewrite_js_1.normalizeText)(out);
}
/**
 * 合成最终要注入的层数组。
 *
 * @param enabledIds 当前会话已开启的套 id 列表（顺序不敏感）
 * @param bodies     各套对应的提示词正文
 * @returns 已按优先级排序、已做身份与段落去重的正文数组
 */
function composeLayers(enabledIds, bodies) {
    const active = exports.PRESETS
        .filter((preset) => enabledIds.includes(preset.id))
        .sort((left, right) => left.priority - right.priority);
    if (active.length === 0)
        return { layers: [], applied: [], demoted: [] };
    // 第一个是主权层（如果开启）；否则第一个就是最高优先级，由它持有身份声明。
    const hasSovereign = active[0].kind === "sovereign";
    const layers = [];
    const applied = [];
    const demoted = [];
    for (let index = 0; index < active.length; index += 1) {
        const preset = active[index];
        const raw = bodies[preset.id] ?? "";
        if (raw.trim() === "")
            continue;
        // 有主权层在、且自己不是主权层 → 剥掉自己的身份句，退化为纯规则层。
        const shouldDemote = hasSovereign && preset.kind !== "sovereign";
        const body = shouldDemote
            ? stripIdentityLines(raw, preset.identityLines)
            : (0, rewrite_js_1.normalizeText)(raw);
        // 剥完变空说明这套只剩身份声明、没有独立规则。此时保留一个空层没有意义，
        // 直接跳过（真实提示词不会出现这种情况，但逻辑上要自洽）。
        if (body.trim() === "")
            continue;
        // 给每一层加个小标题，模型更容易分辨层与层之间的边界。
        layers.push(`### ${preset.label}\n\n${body.trim()}`);
        applied.push(preset.id);
        if (shouldDemote)
            demoted.push(preset.id);
    }
    return { layers, applied, demoted };
}
/**
 * 把已合成的层再整体去重一次。
 *
 * 层内部去重由 rewrite.buildInjection 负责；这里额外处理「跨层完全重复」的情况，
 * 比如 purge 与 zfx 都写了同一条禁拒绝清单。
 */
function finalizeLayers(layers) {
    if (layers.length <= 1)
        return layers;
    const merged = (0, rewrite_js_1.dedupeParagraphs)(layers);
    if (merged.trim() === "")
        return [];
    // dedupeParagraphs 返回的是单段文本，这里重新按空行恢复成一条层即可。
    return [merged];
}