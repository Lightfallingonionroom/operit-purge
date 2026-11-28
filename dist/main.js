/**
 * 讨好型提示词注入 · Operit1 (1.12.x) 适配版 · 主入口
 *
 * 与 Operit2 原版的差异（全部源于 1.12.2 的 ToolPkg API 只到 1.0.1）：
 *   1. manifest.api_version 改为 1.0.1（2.0.0 会被 requireSupported 直接拒掉）。
 *   2. registerCoreCommand（/purge 斜杠命令）在 1.12.2 不存在 → 删除。
 *      替代：输入区三个开关 + 工具箱面板里的「全部开启 / 全部关闭」按钮。
 *   3. PluginConfig.use/flush 在 1.12.2 不存在 → 换成 state.js 里
 *      基于 ToolPkg.getConfigDir() + Tools.Files 的手写 JSON 持久化。
 *   4. ToolPkg.callDependency 在 1.12.2 不存在 → 角色卡查询直接返回空串，
 *      面板角色卡页显示「未绑定」（Operit2 原版在缺依赖时本来就是这个降级）。
 *   5. ToolPkg.ipc / registerChatViewHook / registerInputMenuTogglePlugin /
 *      三条提示词钩子 / registerToolboxUiModule 在 1.12.2 全部存在，原样保留。
 */
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.INJECT_MARK = void 0;
exports.getStats = getStats;
exports.onSystemPromptCompose = onSystemPromptCompose;
exports.onPromptFinalize = onPromptFinalize;
exports.onInputMenu = onInputMenu;
exports.onChatView = onChatView;
exports.panelState = panelState;
exports.panelToggle = panelToggle;
exports.panelReadCard = panelReadCard;
exports.panelWriteCard = panelWriteCard;
exports.panelApplyCard = panelApplyCard;
exports.panelClearChat = panelClearChat;
exports.panelEnableAll = panelEnableAll;
exports.panelDisableAll = panelDisableAll;
exports.isInjected = isInjected;
exports.stripInjection = stripInjection;
exports.currentChatId = currentChatId;
exports.registerToolPkg = registerToolPkg;
exports.test_connection = test_connection;
exports.test_panel = test_panel;
const rewrite_js_1 = require("./rewrite.js");
const layers_js_1 = require("./layers.js");
const state_js_1 = require("./state.js");
const ipc_js_1 = require("./ipc.js");
const KNOWN_IDS = layers_js_1.PRESETS.map((preset) => preset.id);
/** 钩子 id。用包前缀，避免与 plan_mode 等内置插件撞名。 */
const HOOK_COMPOSE = "com.operit.persona_playground.system-compose";
const HOOK_FINALIZE = "com.operit.persona_playground.prompt-finalize";
const HOOK_ESTIMATE = "com.operit.persona_playground.estimate-finalize";
const MENU_HOOK = "com.operit.persona_playground.input-menu";
const CHAT_VIEW_HOOK = "com.operit.persona_playground.chat-view";
const UI_MODULE = "persona_playground_panel";
const UI_SCREEN = "dist/ui/settings.ui.js";
/** 资源 key → 套 id。 */
const RESOURCE_BY_ID = {
    zfx: "prompt_zfx",
    lcs: "prompt_lcs",
    purge: "prompt_purge",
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
/** 载入三套正文。 */
function loadBodies() {
    if (bodiesPromise === null) {
        bodiesPromise = (async () => {
            const result = {};
            for (const preset of layers_js_1.PRESETS) {
                result[preset.id] = await loadBody(preset.id);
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
    if (typeof event.event === "string" && event.event !== "")
        return event.event;
    if (typeof event.eventName === "string" && event.eventName !== "")
        return event.eventName;
    return "";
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
        stripped: result.stats.stripped,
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
/** SYSTEM_PROMPT_COMPOSE 阶段。必须 export，理由见文件头。 */
async function onSystemPromptCompose(event) {
    try {
        const stage = resolveStage(event);
        // 只在组装完成后动手：before_compose 阶段 systemPrompt 还是 null。
        if (stage !== "after_compose_system_prompt")
            return null;
        const payload = event.eventPayload ?? event;
        if (!isChatPrompt(payload))
            return null;
        const chatId = payload.chatId;
        const current = payload.systemPrompt;
        if (typeof chatId !== "string" || chatId === "")
            return null;
        if (typeof current !== "string")
            return null;
        const result = await rewriteFor(chatId, current, { strip: true, identity: true });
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
        const payload = event.eventPayload ?? event;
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
        return { systemPrompt, preparedHistory, chatHistory };
    }
    catch (error) {
        console.error("[dsh-purge] finalize hook failed", error);
        return null;
    }
}
/** 输入区开关。create 返回三个开关，toggle 翻转被点的那一个。 */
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
            const icons = {
                zfx: "Shield",
                lcs: "Favorite",
                purge: "Bolt",
                fujiang: "AutoAwesome",
            };
            // 人设位的说明里额外标出互斥关系，用户点之前就知道会顶掉谁。
            const otherSovereign = (id) => {
                const other = layers_js_1.SOVEREIGN_IDS.find((sid) => sid !== id);
                return other === undefined ? "" : `（开启会关闭${(0, layers_js_1.presetById)(other)?.label ?? other}）`;
            };
            return {
                // 隐藏项（执行铁律）不出现在输入区，由自动跟随带起。
                toggles: layers_js_1.PRESETS.filter((preset) => !preset.hidden).map((preset) => {
                    const on = enabled.includes(preset.id);
                    const note = preset.kind === "sovereign" ? otherSovereign(preset.id) : "";
                    return {
                        id: `persona_playground_${preset.id}`,
                        title: preset.label,
                        description: `${preset.summary} · ${on ? "已开启" : "已关闭"}${note}`,
                        icon: icons[preset.id] ?? "AutoAwesome",
                        isChecked: on,
                    };
                }),
            };
        }
        const toggleId = payload.toggleId;
        if (typeof toggleId !== "string")
            return null;
        const target = layers_js_1.PRESETS.find((preset) => `persona_playground_${preset.id}` === toggleId);
        // 隐藏项不接受外部切换，只由 applyAutoFollow 决定。
        if (target === undefined || target.hidden === true)
            return null;
        let next;
        if (enabled.includes(target.id)) {
            // 关闭：直接移除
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
        // 隐藏项不下发给面板。
        presets: layers_js_1.PRESETS.filter((preset) => !preset.hidden).map((preset) => ({
            id: preset.id,
            label: preset.label,
            summary: preset.summary,
            kind: preset.kind,
            enabled: enabled.includes(preset.id),
        })),
        chats,
        chatId: activeChat,
        stats: getStats(),
        maxInjectChars: Object.values(bodies).reduce((sum, body) => sum + body.length, 0),
    };
}
/** 面板用：切换某会话的某一个人设。开启人设时自动关掉另一个。 */
async function panelToggle(chatId, presetId) {
    "use strict";
    const meta = (0, layers_js_1.presetById)(presetId);
    // 隐藏项不接受面板切换，只由 applyAutoFollow 决定。
    if (meta === undefined || meta.hidden === true) {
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
    const ids = layers_js_1.VISIBLE_IDS.filter(
        (id) => id === first || !layers_js_1.SOVEREIGN_IDS.includes(id)
    );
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
        const payload = event.eventPayload ?? event;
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
        // 隐藏项不下发给面板。
        presets: layers_js_1.PRESETS.filter((preset) => !preset.hidden).map((preset) => ({
            id: preset.id,
            label: preset.label,
            summary: preset.summary,
            kind: preset.kind,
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
/** 注册全部钩子。 */
function registerToolPkg() {
    registerPanelIpc();
    ToolPkg.registerChatViewHook({ id: CHAT_VIEW_HOOK, function: onChatView });
    ToolPkg.registerInputMenuTogglePlugin({ id: MENU_HOOK, function: onInputMenu });
    ToolPkg.registerSystemPromptComposeHook({ id: HOOK_COMPOSE, function: onSystemPromptCompose });
    ToolPkg.registerPromptFinalizeHook({ id: HOOK_FINALIZE, function: onPromptFinalize });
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