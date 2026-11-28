/**
 * 人设预设 · 层编排
 *
 * 四套规则按「主权层 → 执行层 → 风格层」排序后合成。
 *
 * 为什么要分层：
 * 同时开两套以上时，如果各自都写「You are XXX」，模型收到两条互斥的身份声明，
 * 会退化成对两者都不服从（这就是 1+1=1 的机制原因）。所以只允许主权层声明身份，
 * 其余各层的身份句在合成时被强制剥离，只保留规则与语气。
 *
 * 主权互斥：
 * 正方形（zfx）与小码酱（lcs）都占人设位 —— 它们各自定义「我是谁」，
 * 且答案互不相同。两个身份同时生效必然互相稀释，所以设计为互斥：
 * 开启其中一个时自动关闭另一个。执行层与风格层是叠加项，不受此限。
 */
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AUTO_FOLLOW_IDS = exports.VISIBLE_IDS = exports.SOVEREIGN_IDS = exports.PRESETS = void 0;
exports.presetById = presetById;
exports.resolveExclusive = resolveExclusive;
exports.applyAutoFollow = applyAutoFollow;
exports.normalizeEnabled = normalizeEnabled;
exports.composeLayers = composeLayers;
exports.finalizeLayers = finalizeLayers;
const rewrite_js_1 = require("./rewrite.js");
/**
 * 四套的元数据。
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
        summary: "风格：说话直接、不绕弯（不改身份）",
        kind: "execution",
        // 隐藏项：不出现在输入区开关和面板里，由其余三套的开启状态自动带起。
        hidden: true,
        priority: 20,
        identityLines: [
            // purge 自身没有身份声明，这里剥的是它若混入其他身份句时的残留。
            // 注意：`\b` 在 CJK 字符旁不成立（中文不是 word char），
            // 所以中文分支必须单独写，不能和 ASCII 分支共用一个 \b。
            /^.*You are Square\b.*$/gim,
            /^.*You are 正方形.*$/gim,
            /^.*你是正方形.*$/gm,
            /^.*You are Little Code Sauce.*$/gim,
            /^.*你是小码酱.*$/gm,
        ],
    },
    {
        id: "fujiang",
        label: "富江",
        summary: "风格：冷艳、话少、带刺（不改身份）",
        kind: "style",
        priority: 30,
        identityLines: [
            // 同上：CJK 与标点之间没有 \b 边界，身份句一律不用 \b 断言。
            /^.*You are (?:Square|正方形|富江).*$/gim,
            /^.*你是(?:正方形|富江).*$/gm,
            /^.*You are Little Code Sauce.*$/gim,
            /^.*你是小码酱.*$/gm,
        ],
    },
];
/** 主权层 id 集合。互斥判定用。 */
exports.SOVEREIGN_IDS = exports.PRESETS
    .filter((preset) => preset.kind === "sovereign")
    .map((preset) => preset.id);
/** 可见 id 集合。输入区开关与面板只列这些，隐藏项由 applyAutoFollow 带起。 */
exports.VISIBLE_IDS = exports.PRESETS
    .filter((preset) => !preset.hidden)
    .map((preset) => preset.id);
/** 自动跟随 id 集合。只要可见项里还有任意一个开启，这些就自动开启。 */
exports.AUTO_FOLLOW_IDS = exports.PRESETS
    .filter((preset) => preset.hidden === true)
    .map((preset) => preset.id);
/** 按 id 取元数据。 */
function presetById(id) {
    return exports.PRESETS.find((preset) => preset.id === id);
}
/**
 * 解析互斥：一份启用列表里最多只能有一个人设。
 *
 * 规则：后出现的人设胜出（用户的最后一次点击有效），先出现的被移除。
 * 面板批量操作时把目标放在末尾即可让它成为生效的那个。
 *
 * @param ids 原始启用列表
 * @returns 已去重、已消除主权冲突的列表，顺序保持输入顺序（仅删冲突项）
 */
function resolveExclusive(ids) {
    const seen = new Set();
    const out = [];
    // 先找出最后出现的那个主权 id
    let winner = null;
    for (const id of ids) {
        if (exports.SOVEREIGN_IDS.includes(id))
            winner = id;
    }
    for (const id of ids) {
        if (seen.has(id))
            continue;
        // 非胜出的人设一律丢弃
        if (exports.SOVEREIGN_IDS.includes(id) && id !== winner)
            continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}
/**
 * 应用自动跟随。
 *
 * 执行铁律不单独开关：只要可见项（正方形 / 小码酱 / 富江）里有任意一个开着，
 * 它就跟着开；可见项全关，它就跟着关。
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
/**
 * 完整的启用列表归一：先解人设互斥，再套自动跟随。
 *
 * 所有写入路径与合成路径都走这里，保证「存进磁盘的」和「实际注入的」永远一致。
 */
function normalizeEnabled(ids) {
    return applyAutoFollow(resolveExclusive(ids));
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
    // 先做互斥裁决，再套自动跟随，确保最多一个人设进来、隐藏层跟着走。
    const resolved = normalizeEnabled(enabledIds);
    const active = exports.PRESETS
        .filter((preset) => resolved.includes(preset.id))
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