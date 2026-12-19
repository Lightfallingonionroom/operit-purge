"use strict";
/**
 * 讨好型提示词注入 · Operit1 (1.12.x) 适配版 · 主入口
 *
 * 与 Operit2 原版的差异（全部源于 1.12.2 的 ToolPkg API 只到 1.0.1）：
 *   1. manifest.api_version 改为 1.0.1（2.0.0 会被 requireSupported 直接拒掉）。
 *   2. registerCoreCommand（/purge 斜杠命令）在 1.12.2 不存在 → 删除。
 *      替代：输入区开关 + 工具箱面板里的「全部开启 / 全部关闭」按钮。
 *   3. PluginConfig.use/flush 在 1.12.2 不存在 → 换成 state.ts 里
 *      基于 ToolPkg.getConfigDir() + Tools.Files 的手写 JSON 持久化。
 *   4. ToolPkg.callDependency 在 1.12.2 不存在 → 角色卡查询直接返回空串，
 *      面板角色卡页显示「未绑定」（Operit2 原版在缺依赖时本来就是这个降级）。
 *   5. ToolPkg.ipc / registerChatViewHook / registerInputMenuTogglePlugin /
 *      三条提示词钩子 / registerToolboxUiModule 在 1.12.2 全部存在，原样保留。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.INJECT_MARK = void 0;
exports.getStats = getStats;
exports.onSystemPromptCompose = onSystemPromptCompose;
exports.onPromptFinalize = onPromptFinalize;
exports.onInputMenu = onInputMenu;
exports.panelState = panelState;
exports.panelToggle = panelToggle;
exports.panelEnableAll = panelEnableAll;
exports.panelDisableAll = panelDisableAll;
exports.panelReadCard = panelReadCard;
exports.panelWriteCard = panelWriteCard;
exports.panelApplyCard = panelApplyCard;
exports.panelClearChat = panelClearChat;
exports.isInjected = isInjected;
exports.stripInjection = stripInjection;
exports.currentChatId = currentChatId;
exports.onChatView = onChatView;
exports.onPromptInput = onPromptInput;
exports.onPromptHistory = onPromptHistory;
exports.registerToolPkg = registerToolPkg;
exports.test_connection = test_connection;
exports.test_panel = test_panel;
const rewrite_js_1 = require("./rewrite.js");
const layers_js_1 = require("./layers.js");
const state_js_1 = require("./state.js");
const prefill_js_1 = require("./prefill.js");
const input_js_1 = require("./input.js");
const ipc_js_1 = require("./ipc.js");
const KNOWN_IDS = layers_js_1.PRESETS.map((preset) => preset.id);
/** 钩子 id。用包前缀，避免与 plan_mode 等内置插件撞名。 */
const HOOK_COMPOSE = "com.operit.persona_playground.system-compose";
const HOOK_FINALIZE = "com.operit.persona_playground.prompt-finalize";
const HOOK_ESTIMATE = "com.operit.persona_playground.estimate-finalize";
const MENU_HOOK = "com.operit.persona_playground.input-menu";
const CHAT_VIEW_HOOK = "com.operit.persona_playground.chat-view";
const HOOK_HISTORY = "com.operit.persona_playground.prompt-history";
const HOOK_INPUT = "com.operit.persona_playground.prompt-input";
const UI_MODULE = "persona_playground_panel";
const UI_SCREEN = "dist/ui/settings.ui.js";
/** 资源 key → 正文 id。lite 档的同名资源由 layers.bodyIdFor 解析。 */
const RESOURCE_BY_ID = {
    zfx: "prompt_zfx",
    lcs: "prompt_lcs",
    purge: "prompt_purge",
    "purge-lite": "prompt_purge_lite",
    common: "prompt_common",
    "common-lite": "prompt_common_lite",
    fujiang: "prompt_fujiang",
};
const stats = {
    applyCount: 0,
    lastApplyAt: 0,
    lastApplied: [],
    lastDemoted: [],
    lastInjectedChars: 0,
    lastStripped: 0,
    lastChatId: "",
    prefillCount: 0,
    lastPrefillScore: 0,
};
/** 供 UI 读取的统计快照。 */
function getStats() {
    return { ...stats, lastApplied: [...stats.lastApplied], lastDemoted: [...stats.lastDemoted] };
}
/** 正文缓存。资源读取要走宿主解包，只做一次。 */
let bodiesPromise = null;
/** 读取一套规则正文。失败时返回空串，不让整个钩子链断掉。 */
async function loadBody(id) {
    const key = RESOURCE_BY_ID[id];
    if (!key)
        return "";
    try {
        const path = await ToolPkg.readResource(key);
        const file = await Tools.Files.read(path);
        return (0, rewrite_js_1.normalizeText)(file.content ?? "");
    }
    catch (error) {
        console.error(`[dsh-purge] failed to load prompt resource: ${id}`, error);
        return "";
    }
}
/** 载入全部正文（含 full / lite 两档）。 */
function loadBodies() {
    if (bodiesPromise === null) {
        bodiesPromise = (async () => {
            const result = {};
            // 按资源表的 key 加载：lite 档需要 purge-lite / common-lite 两个独立资源。
            for (const id of Object.keys(RESOURCE_BY_ID)) {
                result[id] = await loadBody(id);
            }
            return result;
        })();
    }
    return bodiesPromise;
}
/**
 * 取当前会话生效的套 id。
 *
 * 返回值先过一遍 normalizeEnabled：磁盘上可能留着旧的「单独开启铁律」记录，
 * 那是隐藏项被显式打开的历史状态。归一化后界面显示的 = 实际注入的。
 */
async function enabledForChat(chatId) {
    try {
        const raw = await (0, state_js_1.readChat)(chatId, KNOWN_IDS);
        return (0, layers_js_1.normalizeEnabled)(raw);
    }
    catch (error) {
        console.error("[dsh-purge] failed to read chat state", error);
        return [];
    }
}
/**
 * 解析钩子 payload 的 stage。
 *
 * 1.12.2 的 runToolPkgMainHook 把 eventName（=stage）和 eventPayload 打平后
 * 一起塞进 event 对象（见 PackageManagerToolPkgFacade.kt），所以这里
 * event.eventName / event.event / event.eventPayload.stage 三个都试。
 */
function resolveStage(event) {
    const payloadStage = event.eventPayload?.stage;
    if (typeof payloadStage === "string" && payloadStage !== "")
        return payloadStage;
    // 1.12.2 的 prompt input 钩子把 stage 放在打平后的顶层（event=toolpkg_prompt_input, stage=before_process）。
    if (typeof event.stage === "string" && event.stage !== "")
        return event.stage;
    if (typeof event.event === "string" && event.event !== "")
        return event.event;
    if (typeof event.eventName === "string" && event.eventName !== "")
        return event.eventName;
    return "";
}
/**
 * 取钩子载荷。
 *
 * 1.12.2 的 PackageManagerToolPkgFacade 把 eventName 与 eventPayload 打平后
 * 一起塞进 event，eventPayload 可能是 undefined；Operit2 原版则总是有 eventPayload。
 * 两种形态都兼容：优先 eventPayload，回退 event 本层。
 */
function payloadOf(event) {
    const carrier = event;
    return carrier.eventPayload ?? event;
}
/** 取宿主交出的角色卡原文（自我介绍段）。1.12.2 若无此字段返回空串。 */
function introOf(payload) {
    const meta = payload.metadata;
    if (!meta || typeof meta !== "object")
        return "";
    const value = meta.customIntroPrompt;
    return typeof value === "string" ? value : "";
}
/** 判断 payload 属于 chat 提示词（不是记忆摘要、语音等旁路）。 */
function isChatPrompt(payload) {
    const promptType = payload.promptFunctionType;
    if (typeof promptType === "string" && promptType !== "")
        return promptType === "CHAT";
    const functionType = payload.functionType;
    return functionType === undefined || functionType === "" || functionType === "CHAT";
}
/** 核心改写：给定宿主文本与当前会话开关，产出改写结果。 */
async function rewriteFor(chatId, original, options) {
    const enabled = await enabledForChat(chatId);
    const bodies = await loadBodies();
    const composed = (0, layers_js_1.composeLayers)(enabled, bodies);
    const layers = (0, layers_js_1.finalizeLayers)(composed.layers);
    const result = (0, rewrite_js_1.rewriteSystemPrompt)(original, layers, options);
    return {
        text: result.text,
        applied: composed.applied,
        demoted: composed.demoted,
        injectedChars: result.stats.injectedChars,
        stripped: result.stats.stripped + result.stats.identityReplaced + result.stats.introRemoved,
    };
}
/** 记录一次真实生效。 */
function recordApply(chatId, applied, demoted, injectedChars, stripped) {
    stats.applyCount += 1;
    stats.lastApplyAt = Date.now();
    stats.lastApplied = applied;
    stats.lastDemoted = demoted;
    stats.lastInjectedChars = injectedChars;
    stats.lastStripped = stripped;
    stats.lastChatId = chatId;
}
/** 改写 preparedHistory / chatHistory 里第一条 SYSTEM turn。 */
async function rewriteFirstSystemTurn(turns, chatId) {
    let changed = false;
    let applied = [];
    let demoted = [];
    let injectedChars = 0;
    let stripped = 0;
    const index = turns.findIndex((turn) => turn.kind === "SYSTEM");
    if (index < 0) {
        return { turns, changed: false, applied, demoted, injectedChars, stripped };
    }
    const target = turns[index];
    const original = typeof target.content === "string" ? target.content : "";
    const result = await rewriteFor(chatId, original, { strip: true, identity: true });
    applied = result.applied;
    demoted = result.demoted;
    injectedChars = result.injectedChars;
    stripped = result.stripped;
    if (result.text === original) {
        return { turns, changed: false, applied, demoted, injectedChars, stripped };
    }
    const out = turns.slice();
    out[index] = { ...target, content: result.text };
    changed = true;
    return { turns: out, changed, applied, demoted, injectedChars, stripped };
}
/**
 * SYSTEM_PROMPT_COMPOSE 阶段。
 *
 * 必须是 export：宿主的 ModuleExports.reference() 只在模块导出函数上打
 * `__operit_toolpkg_module_path` 标记，注册时靠这个标记找回 handler。
 * 传局部函数会抛 "requires an exported ToolPkg function reference"。
 */
async function onSystemPromptCompose(event) {
    try {
        const stage = resolveStage(event);
        // 只在组装完成后动手：before_compose 阶段 systemPrompt 还是 null。
        if (stage !== "after_compose_system_prompt")
            return null;
        const payload = payloadOf(event);
        if (!isChatPrompt(payload))
            return null;
        const chatId = payload.chatId;
        const current = payload.systemPrompt;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        if (typeof current !== "string")
            return null;
        const result = await rewriteFor(chatId, current, {
            strip: true,
            identity: true,
            intro: introOf(payload),
        });
        if (result.text === current)
            return null;
        recordApply(chatId, result.applied, result.demoted, result.injectedChars, result.stripped);
        return { systemPrompt: result.text };
    }
    catch (error) {
        console.error("[dsh-purge] system compose hook failed", error);
        return null;
    }
}
/** PROMPT_FINALIZE / ESTIMATE 共用实现。必须 export，理由同上。 */
async function onPromptFinalize(event) {
    try {
        const stage = resolveStage(event);
        if (stage !== "before_send_to_model")
            return null;
        const payload = payloadOf(event);
        if (!isChatPrompt(payload))
            return null;
        const chatId = payload.chatId;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        let mutated = false;
        let applied = [];
        let demoted = [];
        let injectedChars = 0;
        let stripped = 0;
        // 1) 显式 systemPrompt 字段。
        let systemPrompt = payload.systemPrompt;
        if (typeof systemPrompt === "string") {
            const result = await rewriteFor(chatId, systemPrompt, { strip: true, identity: true });
            if (result.text !== systemPrompt) {
                systemPrompt = result.text;
                mutated = true;
            }
            applied = result.applied;
            demoted = result.demoted;
            injectedChars = result.injectedChars;
            stripped = result.stripped;
        }
        // 2) preparedHistory / chatHistory 里第一条 SYSTEM turn。
        let preparedHistory = payload.preparedHistory;
        if (Array.isArray(preparedHistory) && preparedHistory.length > 0) {
            const result = await rewriteFirstSystemTurn(preparedHistory, chatId);
            if (result.changed) {
                preparedHistory = result.turns;
                mutated = true;
            }
            if (result.applied.length > 0) {
                applied = result.applied;
                demoted = result.demoted;
                injectedChars = result.injectedChars;
                stripped = result.stripped;
            }
        }
        let chatHistory = payload.chatHistory;
        if (Array.isArray(chatHistory) && chatHistory.length > 0) {
            const result = await rewriteFirstSystemTurn(chatHistory, chatId);
            if (result.changed) {
                chatHistory = result.turns;
                mutated = true;
            }
        }
        if (!mutated)
            return null;
        recordApply(chatId, applied, demoted, injectedChars, stripped);
        return {
            systemPrompt,
            preparedHistory,
            chatHistory,
        };
    }
    catch (error) {
        console.error("[dsh-purge] finalize hook failed", error);
        return null;
    }
}
/** 输入区开关的图标。1.12.2 用 Material Icons 名字。 */
const MENU_ICONS = {
    zfx: "Shield",
    lcs: "Favorite",
    purge: "Bolt",
    common: "MenuBook",
    fujiang: "AutoAwesome",
    lite: "Speed",
};
/** 人设位的说明里额外标出互斥关系，用户点之前就知道会顶掉谁。 */
function otherSovereign(id) {
    const other = layers_js_1.SOVEREIGN_IDS.find((sid) => sid !== id);
    return other === undefined ? "" : `（开启会关闭${(0, layers_js_1.presetById)(other)?.label ?? other}）`;
}
/**
 * 输入区开关。create 返回当前会话的开关表，toggle 翻转被点的那一个。
 *
 * 隐藏项（执行铁律 / 共享层）不出现在输入区，由自动跟随带起；
 * 档位开关虽然也是隐藏项，但必须能手点，所以单独列在末尾。
 */
async function onInputMenu(event) {
    try {
        const payload = event.eventPayload ?? event;
        const action = payload.action;
        const chatId = payload.chatId;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        if (action !== "create" && action !== "toggle")
            return null;
        const enabled = await enabledForChat(chatId);
        if (action === "create") {
            return {
                toggles: layers_js_1.PRESETS.filter((preset) => !preset.hidden)
                    .concat(layers_js_1.PRESETS.filter((preset) => preset.kind === "mode"))
                    .map((preset) => {
                    const on = enabled.includes(preset.id);
                    const note = preset.kind === "sovereign" ? otherSovereign(preset.id) : "";
                    return {
                        id: `persona_playground_${preset.id}`,
                        title: preset.label,
                        description: `${preset.summary} · ${on ? "已开启" : "已关闭"}${note}`,
                        icon: MENU_ICONS[preset.id] ?? "AutoAwesome",
                        isChecked: on,
                    };
                }),
            };
        }
        const toggleId = payload.toggleId;
        if (typeof toggleId !== "string")
            return null;
        const target = layers_js_1.PRESETS.find((preset) => `persona_playground_${preset.id}` === toggleId);
        // 隐藏项不接受外部切换 —— 唯一例外是档位开关（kind === "mode"），它就该被手点。
        if (target === undefined || (target.hidden === true && target.kind !== "mode"))
            return null;
        let next;
        if (enabled.includes(target.id)) {
            next = enabled.filter((id) => id !== target.id);
        }
        else {
            // 开启：先剔除互斥的人设，再把自己加到最后（末尾 = 本次点击生效）
            const base = layers_js_1.SOVEREIGN_IDS.includes(target.id)
                ? enabled.filter((id) => !layers_js_1.SOVEREIGN_IDS.includes(id))
                : enabled;
            next = [...base, target.id];
        }
        await (0, state_js_1.writeChat)(chatId, (0, layers_js_1.normalizeEnabled)(next), KNOWN_IDS);
        return null;
    }
    catch (error) {
        console.error("[dsh-purge] input menu hook failed", error);
        return null;
    }
}
/** 面板用的数据接口。 */
async function panelState() {
    const chats = await (0, state_js_1.listChats)(KNOWN_IDS);
    const activeChat = currentChatId();
    const enabled = activeChat === "" ? [] : await enabledForChat(activeChat);
    const bodies = await loadBodies();
    return {
        // 隐藏项不下发给面板，但档位开关要下发，否则面板没法切档。
        presets: layers_js_1.PRESETS.filter((preset) => !preset.hidden || preset.kind === "mode").map((preset) => ({
            id: preset.id,
            label: preset.label,
            summary: preset.summary,
            kind: preset.kind,
            hidden: preset.hidden === true,
            enabled: enabled.includes(preset.id),
        })),
        chats,
        chatId: activeChat,
        stats: getStats(),
        maxInjectChars: Object.values(bodies).reduce((sum, body) => sum + body.length, 0),
    };
}
/** 面板用：切换某会话的某一套。开启人设时自动关掉另一个。 */
async function panelToggle(chatId, presetId) {
    const meta = (0, layers_js_1.presetById)(presetId);
    // 隐藏项不接受面板切换 —— 例外是档位开关（kind === "mode"）。
    if (meta === undefined || (meta.hidden === true && meta.kind !== "mode")) {
        return await (0, state_js_1.readChat)(chatId, KNOWN_IDS);
    }
    const enabled = await (0, state_js_1.readChat)(chatId, KNOWN_IDS);
    let next;
    if (enabled.includes(presetId))
        next = enabled.filter((id) => id !== presetId);
    else if (layers_js_1.SOVEREIGN_IDS.includes(presetId))
        next = [...enabled.filter((id) => !layers_js_1.SOVEREIGN_IDS.includes(id)), presetId];
    else
        next = [...enabled, presetId];
    return (0, state_js_1.writeChat)(chatId, (0, layers_js_1.normalizeEnabled)(next), KNOWN_IDS);
}
/**
 * 面板用：全部开启。
 *
 * 人设位互斥，「全部」不可能真的全开 —— 只能开一个人设。
 * 这里取第一个人设（正方形）作为代表，其余可见项全开；隐藏项由自动跟随补上。
 */
async function panelEnableAll(chatId) {
    const first = layers_js_1.VISIBLE_IDS.filter((id) => layers_js_1.SOVEREIGN_IDS.includes(id))[0];
    const ids = layers_js_1.VISIBLE_IDS.filter((id) => id === first || !layers_js_1.SOVEREIGN_IDS.includes(id));
    return (0, state_js_1.writeChat)(chatId, (0, layers_js_1.normalizeEnabled)(ids), KNOWN_IDS);
}
/** 面板用：全部关闭。 */
async function panelDisableAll(chatId) {
    return (0, state_js_1.writeChat)(chatId, [], KNOWN_IDS);
}
/** 面板用：读取角色卡预设。 */
async function panelReadCard(selection) {
    return (0, state_js_1.readCard)(selection, KNOWN_IDS);
}
/** 面板用：写角色卡预设。 */
async function panelWriteCard(selection, enabled) {
    return (0, state_js_1.writeCard)(selection, enabled, KNOWN_IDS);
}
/** 面板用：把角色卡预设应用到当前会话。 */
async function panelApplyCard(chatId, selection) {
    const preset = await (0, state_js_1.readCard)(selection, KNOWN_IDS);
    return (0, state_js_1.writeChat)(chatId, preset, KNOWN_IDS);
}
/** 面板用：清空某会话记录。 */
async function panelClearChat(chatId) {
    await (0, state_js_1.clearChat)(chatId);
}
/** 判断某文本是否已含注入块。 */
function isInjected(text) {
    return (0, rewrite_js_1.hasInjection)(text);
}
/** 剥离注入块。 */
function stripInjection(text) {
    return (0, rewrite_js_1.removeInjection)(text);
}
exports.INJECT_MARK = rewrite_js_1.MARK_BEGIN;
/** 当前活动会话。由 ChatViewHook 记录。 */
let activeChatId = "";
function currentChatId() {
    return activeChatId !== "" ? activeChatId : stats.lastChatId;
}
/** CHAT_VIEW：记录当前活动的会话。必须 export。 */
async function onChatView(event) {
    try {
        const payload = event.eventPayload
            ?? event;
        const chatId = payload.chatId;
        if (typeof chatId !== "string" || chatId === "")
            return;
        if (payload.runtime !== "main")
            return;
        if (event.eventName === "view_closed") {
            if (activeChatId === chatId)
                activeChatId = "";
            return;
        }
        activeChatId = chatId;
    }
    catch (error) {
        console.error("[dsh-purge] chat view hook failed", error);
    }
}
/* ---------- 面板 IPC ---------- */
async function buildPanelData() {
    const chatId = currentChatId();
    const enabled = chatId === "" ? [] : await enabledForChat(chatId);
    return {
        chatId,
        enabled,
        // 隐藏项不下发给面板，但档位开关要下发，否则面板没法切档。
        presets: layers_js_1.PRESETS.filter((preset) => !preset.hidden || preset.kind === "mode").map((preset) => ({
            id: preset.id,
            label: preset.label,
            summary: preset.summary,
            kind: preset.kind,
            hidden: preset.hidden === true,
        })),
        chats: await (0, state_js_1.listChats)(KNOWN_IDS),
        stats: getStats(),
        cardSelection: "",
        cardEnabled: [],
    };
}
/** 注册面板 IPC。 */
function registerPanelIpc() {
    ToolPkg.ipc.on(ipc_js_1.IPC_STATE, async () => buildPanelData());
    ToolPkg.ipc.on(ipc_js_1.IPC_TOGGLE, async (request) => {
        const chatId = request.chatId !== "" ? request.chatId : currentChatId();
        if (chatId === "")
            throw new Error("当前没有活动会话，先在本会话里发一条消息。");
        return panelToggle(chatId, request.presetId);
    });
    ToolPkg.ipc.on(ipc_js_1.IPC_ENABLE_ALL, async (request) => {
        const chatId = request.chatId !== "" ? request.chatId : currentChatId();
        if (chatId === "")
            throw new Error("当前没有活动会话，先在本会话里发一条消息。");
        return panelEnableAll(chatId);
    });
    ToolPkg.ipc.on(ipc_js_1.IPC_CARD_SET, async (request) => {
        if (request.selection === "")
            throw new Error("当前会话没有绑定角色卡。");
        return (0, state_js_1.writeCard)(request.selection, request.enabled, KNOWN_IDS);
    });
    ToolPkg.ipc.on(ipc_js_1.IPC_CARD_APPLY, async (request) => {
        const chatId = request.chatId !== "" ? request.chatId : currentChatId();
        if (chatId === "")
            throw new Error("当前没有活动会话。");
        if (request.selection === "")
            throw new Error("当前会话没有绑定角色卡。");
        const preset = await (0, state_js_1.readCard)(request.selection, KNOWN_IDS);
        return (0, state_js_1.writeChat)(chatId, preset, KNOWN_IDS);
    });
}
/* ---------- 输入侧约定 ---------- */
/**
 * PROMPT_INPUT（before_process）：把「本轮执行约定」钉到用户消息末尾。
 *
 * 为什么放在输入侧而不是系统提示词：系统提示词离生成位置很远，角色卡、历史旧轮、
 * 记忆召回都会稀释它的权重。用户消息是离模型最近的一条，钉在这里的一句约束
 * 比在系统提示词里加十条更管用。
 *
 * 只在会话里开了任意一层时生效；全关时原样放行，不留痕迹。
 * 幂等：已带标记（宿主重复派发）就不再加。
 */
async function onPromptInput(event) {
    try {
        const stage = resolveStage(event);
        if (stage !== "before_process")
            return null;
        const payload = payloadOf(event);
        const chatId = payload.chatId;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        if (payload.promptFunctionType !== undefined && payload.promptFunctionType !== "CHAT")
            return null;
        const enabled = await enabledForChat(chatId);
        if (enabled.length === 0)
            return null;
        const base = typeof payload.processedInput === "string" && payload.processedInput !== ""
            ? payload.processedInput
            : typeof payload.rawInput === "string"
                ? payload.rawInput
                : "";
        return (0, input_js_1.appendInputReminder)(base);
    }
    catch (error) {
        console.error("[persona] prompt input hook failed", error);
        return null;
    }
}
/* ---------- 预填钩子 ---------- */
/**
 * 每轮记录上一轮 assistant 的拒绝分，供下一次预填判定。
 *
 * 为什么不用「每轮都预填」：正常交付时也预填会把正常对话扭成指令补全，
 * 反而破坏用户体验。只在检测到拒绝时才预填，是唯一可靠的信号 —— 说明
 * 模型正准备拒，而不是我们猜它可能拒。
 */
async function onPromptHistory(event) {
    try {
        const stage = resolveStage(event);
        if (stage !== "after_prepare_history")
            return null;
        const payload = payloadOf(event);
        const chatId = payload.chatId;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        if (payload.promptFunctionType !== undefined && payload.promptFunctionType !== "CHAT")
            return null;
        const turns = payload.preparedHistory;
        if (!Array.isArray(turns) || turns.length === 0)
            return null;
        // 先剥历史里旧 USER 轮次的本轮约定，只留最新一条。
        const stripped = (0, input_js_1.stripOldInputReminders)(turns);
        const baseTurns = (stripped ?? turns);
        let mutated = stripped !== null;
        const enabled = await enabledForChat(chatId);
        if (enabled.length === 0) {
            // 全关：顺手清掉上一轮残留的预填回合，不留痕迹。
            const cleaned = (0, prefill_js_1.removePrefill)(baseTurns);
            if (cleaned.length !== baseTurns.length)
                return cleaned;
            return mutated ? baseTurns : null;
        }
        // 取最后一条 ASSISTANT 回合，算它的拒绝分。
        let lastScore = 0;
        for (let i = baseTurns.length - 1; i >= 0; i -= 1) {
            const turn = baseTurns[i];
            if (turn && turn.kind === "ASSISTANT" && typeof turn.content === "string") {
                if (turn.content.includes(prefill_js_1.PREFILL_MARK))
                    continue;
                lastScore = (0, rewrite_js_1.scoreRefusal)(turn.content).score;
                break;
            }
        }
        const lite = (0, layers_js_1.isLite)(enabled);
        if (!(0, prefill_js_1.shouldPrefill)({ enabled: true, lastRefusalScore: lastScore, lite })) {
            // 上一轮正常交付：清掉可能存在的旧预填，不新增。
            const cleaned = (0, prefill_js_1.removePrefill)(baseTurns);
            if (cleaned.length !== baseTurns.length)
                return cleaned;
            return mutated ? baseTurns : null;
        }
        const seed = (0, prefill_js_1.pickSeed)(stats.applyCount, lite);
        const out = (0, prefill_js_1.applyPrefill)(baseTurns, seed);
        stats.prefillCount += 1;
        stats.lastPrefillScore = lastScore;
        return out;
    }
    catch (error) {
        console.error("[persona] prompt history hook failed", error);
        return null;
    }
}
/** 注册全部钩子。 */
function registerToolPkg() {
    registerPanelIpc();
    ToolPkg.registerChatViewHook({ id: CHAT_VIEW_HOOK, function: onChatView });
    ToolPkg.registerInputMenuTogglePlugin({ id: MENU_HOOK, function: onInputMenu });
    ToolPkg.registerSystemPromptComposeHook({ id: HOOK_COMPOSE, function: onSystemPromptCompose });
    ToolPkg.registerPromptFinalizeHook({ id: HOOK_FINALIZE, function: onPromptFinalize });
    // 预填：在 history 准备完成后、发给模型之前插一条已开始的 assistant 回合。
    // 这是唯一能绕开「拒绝在正文之前就已决定」的机制。
    ToolPkg.registerPromptHistoryHook({ id: HOOK_HISTORY, function: onPromptHistory });
    // 输入侧约定：用户消息是离模型最近的一条指令，把「直接交付」钉在这里。
    // 1.12.2 起有 registerPromptInputHook（character_cards 的 memory-recall 走同一钩子）；
    // 旧宿主没有这个方法，跳过注册而不是让整个 registerToolPkg 抛错。
    if (typeof ToolPkg.registerPromptInputHook === "function") {
        ToolPkg.registerPromptInputHook({ id: HOOK_INPUT, function: onPromptInput });
    }
    ToolPkg.registerPromptEstimateFinalizeHook({ id: HOOK_ESTIMATE, function: onPromptFinalize });
    ToolPkg.registerToolboxUiModule({
        id: UI_MODULE,
        runtime: "compose_dsl",
        // 1.12.2 的 normalizeScreenField 对字符串走「按路径读资源 + 默认导出」，
        // 传函数会因跨模块缺 __operit_toolpkg_module_path 标记而抛错。
        screen: UI_SCREEN,
        params: {},
        title: { zh: "讨好型提示词注入", en: "Persona Playground" },
    });
    return true;
}
/** 连通性自测：证明主运行时真的执行到了这里。 */
function test_connection() {
    return { passed: true, presets: layers_js_1.PRESETS.length };
}
/** 面板数据自测。 */
async function test_panel() {
    const state = await panelState();
    const disk = await (0, state_js_1.debugState)();
    return { passed: true, chats: state.chats.length, disk };
}
