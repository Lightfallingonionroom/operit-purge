/**
 * 破甲弹仓 · 主入口
 *
 * 只做四件事：
 *   1. 从包内资源加载三套规则正文（只读一次）。
 *   2. 挂三条提示词钩子，按 chatId 解析当前会话该用哪几套。
 *   3. 输入区贡献三个开关（按聊天独立生效）。
 *   4. 工具箱页面：角色卡预设 + 会话概览 + 实时命中统计。
 */

import {
  rewriteSystemPrompt,
  removeInjection,
  hasInjection,
  normalizeText,
  MARK_BEGIN,
} from "./rewrite.js";
import { PRESETS, composeLayers, finalizeLayers, presetById } from "./layers.js";
import {
  readChat,
  writeChat,
  readCard,
  writeCard,
  listChats,
  clearChat,
} from "./state.js";
import {
  IPC_STATE,
  IPC_TOGGLE,
  IPC_CARD_SET,
  IPC_CARD_APPLY,
  type PanelData,
} from "./ipc.js";

const KNOWN_IDS = PRESETS.map((preset) => preset.id);

/** 钩子 id。用包前缀，避免与 plan_mode / waifu 等内置插件撞名。 */
const HOOK_COMPOSE = "com.operit.dsh_purge.system-compose";
const HOOK_FINALIZE = "com.operit.dsh_purge.prompt-finalize";
const HOOK_ESTIMATE = "com.operit.dsh_purge.estimate-finalize";
const MENU_HOOK = "com.operit.dsh_purge.input-menu";
const CHAT_VIEW_HOOK = "com.operit.dsh_purge.chat-view";
const UI_MODULE = "dsh_purge_panel";
const UI_SCREEN = "dist/ui/settings.ui.js";
const COMMAND_ID = "dsh_purge_command";

/** 资源 key → 套 id。 */
const RESOURCE_BY_ID: Record<string, string> = {
  zfx: "prompt_zfx",
  purge: "prompt_purge",
  fujiang: "prompt_fujiang",
};

/** 运行态统计，面板据此证明「真的注入了」，而不是只显示开关状态。 */
export interface RuntimeStats {
  applyCount: number;
  lastApplyAt: number;
  lastApplied: string[];
  lastDemoted: string[];
  lastInjectedChars: number;
  lastStripped: number;
  lastChatId: string;
}

const stats: RuntimeStats = {
  applyCount: 0,
  lastApplyAt: 0,
  lastApplied: [],
  lastDemoted: [],
  lastInjectedChars: 0,
  lastStripped: 0,
  lastChatId: "",
};

/** 供 UI 读取的统计快照。 */
export function getStats(): RuntimeStats {
  return { ...stats, lastApplied: [...stats.lastApplied], lastDemoted: [...stats.lastDemoted] };
}

/** 正文缓存。资源读取要走宿主解包，只做一次。 */
let bodiesPromise: Promise<Record<string, string>> | null = null;

/** 读取一套规则正文。失败时返回空串，不让整个钩子链断掉。 */
async function loadBody(id: string): Promise<string> {
  const key = RESOURCE_BY_ID[id];
  if (!key) return "";
  try {
    const path = await ToolPkg.readResource(key);
    const file = await Tools.Files.read(path);
    return normalizeText(file.content ?? "");
  } catch (error) {
    console.error(`[dsh-purge] failed to load prompt resource: ${id}`, error);
    return "";
  }
}

/** 载入三套正文。 */
function loadBodies(): Promise<Record<string, string>> {
  if (bodiesPromise === null) {
    bodiesPromise = (async () => {
      const result: Record<string, string> = {};
      for (const preset of PRESETS) {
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
 * 只读 chat 级配置。角色卡只是「点一下把预设灌进当前会话」的快捷方式，
 * 不参与运行时解析 —— 否则同一张卡的多会话就没法各自独立。
 */
async function enabledForChat(chatId: string): Promise<string[]> {
  try {
    return await readChat(chatId, KNOWN_IDS);
  } catch (error) {
    console.error("[dsh-purge] failed to read chat state", error);
    return [];
  }
}

/**
 * 解析钩子 payload 的 stage。
 *
 * 不同宿主版本的字段名不一致（event.event / event.eventName / payload.stage），
 * 三个都试，取到就返回。
 */
function resolveStage(event: {
  event?: string;
  eventName?: string;
  eventPayload?: { stage?: string };
}): string {
  const payloadStage = event.eventPayload?.stage;
  if (typeof payloadStage === "string" && payloadStage !== "") return payloadStage;
  if (typeof event.event === "string" && event.event !== "") return event.event;
  if (typeof event.eventName === "string" && event.eventName !== "") return event.eventName;
  return "";
}

/** 判断 payload 属于 chat 提示词（不是记忆摘要、语音等旁路）。 */
function isChatPrompt(payload: { promptFunctionType?: string; functionType?: string }): boolean {
  const promptType = payload.promptFunctionType;
  if (typeof promptType === "string" && promptType !== "") return promptType === "CHAT";
  const functionType = payload.functionType;
  return functionType === undefined || functionType === "" || functionType === "CHAT";
}

/**
 * 核心改写：给定宿主文本与当前会话开关，产出改写结果。
 *
 * 关闭全部时不会返回空串，而是返回「清掉注入后的原文」—— 这样关掉插件后
 * 会话里不会残留上一轮的破甲块。
 */
async function rewriteFor(
  chatId: string,
  original: string,
  options: { strip: boolean; identity: boolean }
): Promise<{ text: string; applied: string[]; demoted: string[]; injectedChars: number; stripped: number }> {
  const enabled = await enabledForChat(chatId);
  const bodies = await loadBodies();
  const composed = composeLayers(enabled, bodies);
  const layers = finalizeLayers(composed.layers);
  const result = rewriteSystemPrompt(original, layers, options);
  return {
    text: result.text,
    applied: composed.applied,
    demoted: composed.demoted,
    injectedChars: result.stats.injectedChars,
    stripped: result.stats.stripped,
  };
}

/** 记录一次真实生效。 */
function recordApply(chatId: string, applied: string[], demoted: string[], injectedChars: number, stripped: number): void {
  stats.applyCount += 1;
  stats.lastApplyAt = Date.now();
  stats.lastApplied = applied;
  stats.lastDemoted = demoted;
  stats.lastInjectedChars = injectedChars;
  stats.lastStripped = stripped;
  stats.lastChatId = chatId;
}

/**
 * 改写 preparedHistory / chatHistory 里第一条 SYSTEM turn。
 *
 * 为什么要单独处理：实测真正到达模型的是 history 里的 SYSTEM turn，
 * `systemPrompt` 字段在部分调用路径上只是副本。两条都改，哪条生效都不会漏。
 */
async function rewriteFirstSystemTurn(
  turns: ToolPkg.PromptTurn[],
  chatId: string
): Promise<{ turns: ToolPkg.PromptTurn[]; changed: boolean; applied: string[]; demoted: string[]; injectedChars: number; stripped: number }> {
  let changed = false;
  let applied: string[] = [];
  let demoted: string[] = [];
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
export async function onSystemPromptCompose(
  event: ToolPkg.SystemPromptComposeHookEvent
): Promise<ToolPkg.PromptHookObjectResult | null> {
  try {
    const stage = resolveStage(event as never);
    // 只在组装完成后动手：before_compose 阶段 systemPrompt 还是 null。
    if (stage !== "after_compose_system_prompt") return null;

    const payload = event.eventPayload;
    if (!isChatPrompt(payload)) return null;
    const chatId = payload.chatId;
    const current = payload.systemPrompt;
    if (typeof chatId !== "string" || chatId === "") return null;
    if (typeof current !== "string") return null;

    const result = await rewriteFor(chatId, current, { strip: true, identity: true });
    if (result.text === current) return null;
    recordApply(chatId, result.applied, result.demoted, result.injectedChars, result.stripped);
    return { systemPrompt: result.text };
  } catch (error) {
    console.error("[dsh-purge] system compose hook failed", error);
    return null;
  }
}

/** PROMPT_FINALIZE / ESTIMATE 共用实现。必须 export，理由同上。 */
export async function onPromptFinalize(
  event: ToolPkg.PromptFinalizeHookEvent
): Promise<ToolPkg.PromptHookObjectResult | null> {
  try {
    const stage = resolveStage(event as never);
    if (stage !== "before_send_to_model") return null;

    const payload = event.eventPayload;
    if (!isChatPrompt(payload)) return null;
    const chatId = payload.chatId;
    if (typeof chatId !== "string" || chatId === "") return null;

    let mutated = false;
    let applied: string[] = [];
    let demoted: string[] = [];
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

    if (!mutated) return null;
    recordApply(chatId, applied, demoted, injectedChars, stripped);
    return {
      systemPrompt,
      preparedHistory,
      chatHistory,
    };
  } catch (error) {
    console.error("[dsh-purge] finalize hook failed", error);
    return null;
  }
}

/**
 * 输入区开关。
 *
 * create：返回三个开关的当前状态。
 * toggle：翻转被点的那一个，写回该 chatId。
 *
 * 刻意不做「总开关」—— 三个各自独立，才能做到这个会话只开执行层、
 * 那个会话只开风格层。
 */
export async function onInputMenu(event: ToolPkg.InputMenuToggleHookEvent): Promise<ToolPkg.InputMenuToggleObjectResult | null> {
  try {
    const payload = event.eventPayload;
    const action = payload.action;
    const chatId = payload.chatId;
    if (typeof chatId !== "string" || chatId === "") return null;

    const enabled = await enabledForChat(chatId);
    const toggles = PRESETS.map((preset) => ({
      id: `dsh_purge_${preset.id}`,
      title: preset.label,
      description: enabled.includes(preset.id) ? `${preset.summary} · 已开启` : `${preset.summary} · 已关闭`,
      icon: preset.id === "zfx" ? "Shield" : preset.id === "purge" ? "Bolt" : "AutoAwesome",
      isChecked: enabled.includes(preset.id),
    }));

    if (action === "create") return { toggles };

    if (action === "toggle") {
      const toggleId = payload.toggleId;
      if (typeof toggleId !== "string") return null;
      const target = PRESETS.find((preset) => `dsh_purge_${preset.id}` === toggleId);
      if (target === undefined) return null;
      const next = enabled.includes(target.id)
        ? enabled.filter((id) => id !== target.id)
        : [...enabled, target.id];
      await writeChat(chatId, next, KNOWN_IDS);
    }
    return null;
  } catch (error) {
    console.error("[dsh-purge] input menu hook failed", error);
    return null;
  }
}

/** /purge 命令：查询或切换当前会话。必须 export，理由同上。 */
export async function onCommand(event: ToolPkg.CoreCommandHookEvent): Promise<ToolPkg.CoreCommandResult> {
  const args = event.eventPayload.args.map((arg) => arg.trim()).filter((arg) => arg !== "");
  const action = args.length === 1 ? args[0].toLowerCase() : "";
  // CoreCommandEventPayload 没有 chatId 字段，改用 ChatViewHook 记下的当前会话。
  const chatId = currentChatId();
  if (chatId === "") {
    return { stderr: "当前没有活动会话。", json: { ok: false, error: "chat_missing" } };
  }

  if (action === "status" || action === "") {
    const enabled = await enabledForChat(chatId);
    const snapshot = getStats();
    return {
      stdout: enabled.length === 0
        ? "破甲：全关"
        : `破甲：${enabled.map((id) => presetById(id)?.label ?? id).join(" + ")}`,
      json: {
        ok: true,
        chatId,
        enabled,
        applyCount: snapshot.applyCount,
        lastApplied: snapshot.lastApplied,
        lastInjectedChars: snapshot.lastInjectedChars,
      },
    };
  }

  if (action === "on" || action === "all") {
    const next = await writeChat(chatId, KNOWN_IDS, KNOWN_IDS);
    return { stdout: `已开启：${next.map((id) => presetById(id)?.label ?? id).join(" + ")}`, json: { ok: true, enabled: next } };
  }

  if (action === "off") {
    await writeChat(chatId, [], KNOWN_IDS);
    return { stdout: "已全部关闭。", json: { ok: true, enabled: [] } };
  }

  const target = PRESETS.find((preset) => preset.id === action || preset.label === args[0]);
  if (target !== undefined) {
    const enabled = await enabledForChat(chatId);
    const next = enabled.includes(target.id)
      ? enabled.filter((id) => id !== target.id)
      : [...enabled, target.id];
    const written = await writeChat(chatId, next, KNOWN_IDS);
    return {
      stdout: `${target.label}：${written.includes(target.id) ? "已开启" : "已关闭"}`,
      json: { ok: true, enabled: written },
    };
  }

  return { stderr: "用法：/purge [status|on|off|zfx|purge|fujiang]", json: { ok: false } };
}

/** 面板用的数据接口，供 Compose 页面调用。 */
export async function panelState(): Promise<{
  presets: Array<{ id: string; label: string; summary: string; kind: string; enabled: boolean }>;
  chats: Array<{ chatId: string; enabled: string[]; updatedAt: number }>;
  stats: RuntimeStats;
  maxInjectChars: number;
}> {
  const chats = await listChats(KNOWN_IDS);
  const activeChat = stats.lastChatId;
  const enabled = activeChat === "" ? [] : await enabledForChat(activeChat);
  const bodies = await loadBodies();
  return {
    presets: PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      summary: preset.summary,
      kind: preset.kind,
      enabled: enabled.includes(preset.id),
    })),
    chats,
    stats: getStats(),
    maxInjectChars: Object.values(bodies).reduce((sum, body) => sum + body.length, 0),
  };
}

/** 面板用：切换某会话的某一套。 */
export async function panelToggle(chatId: string, presetId: string): Promise<string[]> {
  const enabled = await readChat(chatId, KNOWN_IDS);
  const next = enabled.includes(presetId)
    ? enabled.filter((id) => id !== presetId)
    : [...enabled, presetId];
  return writeChat(chatId, next, KNOWN_IDS);
}

/** 面板用：读取角色卡预设。 */
export async function panelReadCard(selection: string): Promise<string[]> {
  return readCard(selection, KNOWN_IDS);
}

/** 面板用：写角色卡预设。 */
export async function panelWriteCard(selection: string, enabled: string[]): Promise<string[]> {
  return writeCard(selection, enabled, KNOWN_IDS);
}

/** 面板用：把角色卡预设应用到当前会话。 */
export async function panelApplyCard(chatId: string, selection: string): Promise<string[]> {
  const preset = await readCard(selection, KNOWN_IDS);
  return writeChat(chatId, preset, KNOWN_IDS);
}

/** 面板用：清空某会话记录。 */
export async function panelClearChat(chatId: string): Promise<void> {
  await clearChat(chatId);
}

/** 判断某文本是否已含注入块（面板调试用）。 */
export function isInjected(text: string): boolean {
  return hasInjection(text);
}

/** 剥离注入块（面板调试用）。 */
export function stripInjection(text: string): string {
  return removeInjection(text);
}

/** 标记常量，UI 展示用。 */
export const INJECT_MARK = MARK_BEGIN;

/**
 * 当前活动会话。
 *
 * 面板与 /purge 命令都需要知道「现在这个聊天是哪个」。钩子里带 chatId，
 * 但面板是独立打开的，所以用 ChatViewHook 记录最近一次看到的会话。
 */
let activeChatId = "";

/** 最近一次看到的会话 id（面板 / 命令用）。 */
export function currentChatId(): string {
  return activeChatId !== "" ? activeChatId : stats.lastChatId;
}

/** CHAT_VIEW 阶段：记录当前活动的会话。必须 export，理由同上。 */
export async function onChatView(event: ToolPkg.ChatViewHookEvent): Promise<void> {
  try {
    const payload = event.eventPayload;
    const chatId = payload.chatId;
    if (typeof chatId !== "string" || chatId === "") return;
    if (payload.runtime !== "main") return;
    if (event.eventName === "view_closed") {
      if (activeChatId === chatId) activeChatId = "";
      return;
    }
    activeChatId = chatId;
  } catch (error) {
    console.error("[dsh-purge] chat view hook failed", error);
  }
}

/* ---------- 面板 IPC ---------- */

/** 面板需要的完整数据。 */
async function buildPanelData(): Promise<PanelData> {
  const chatId = currentChatId();
  const enabled = chatId === "" ? [] : await enabledForChat(chatId);
  const cardSelection = chatId === "" ? "" : await chatBinding(chatId);
  const cardEnabled = cardSelection === "" ? [] : await readCard(cardSelection, KNOWN_IDS);
  return {
    chatId,
    enabled,
    presets: PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      summary: preset.summary,
      kind: preset.kind,
    })),
    chats: await listChats(KNOWN_IDS),
    stats: getStats(),
    cardSelection,
    cardEnabled,
  };
}

/**
 * 查这个会话绑的是哪张角色卡。
 *
 * 依赖 character_cards 的公开 API；插件未启用或没绑定时返回空串，
 * 面板照常工作，只是角色卡页显示「未绑定」。
 */
async function chatBinding(chatId: string): Promise<string> {
  try {
    const binding = await ToolPkg.callDependency<
      { chatId: string },
      { chatId: string; selection: string } | null
    >("com.operit.character_cards", "chat.configuration.binding.find", { chatId });
    if (binding === null || typeof binding.selection !== "string") return "";
    return binding.selection;
  } catch {
    return "";
  }
}

/** 注册面板 IPC。 */
function registerPanelIpc(): void {
  ToolPkg.ipc.on(IPC_STATE, async () => buildPanelData());

  ToolPkg.ipc.on(IPC_TOGGLE, async (request: { chatId: string; presetId: string }) => {
    const chatId = request.chatId !== "" ? request.chatId : currentChatId();
    if (chatId === "") throw new Error("当前没有活动会话，先在本会话里发一条消息。");
    const enabled = await enabledForChat(chatId);
    const next = enabled.includes(request.presetId)
      ? enabled.filter((id) => id !== request.presetId)
      : [...enabled, request.presetId];
    return writeChat(chatId, next, KNOWN_IDS);
  });

  ToolPkg.ipc.on(IPC_CARD_SET, async (request: { selection: string; enabled: string[] }) => {
    if (request.selection === "") throw new Error("当前会话没有绑定角色卡。");
    return writeCard(request.selection, request.enabled, KNOWN_IDS);
  });

  ToolPkg.ipc.on(IPC_CARD_APPLY, async (request: { chatId: string; selection: string }) => {
    const chatId = request.chatId !== "" ? request.chatId : currentChatId();
    if (chatId === "") throw new Error("当前没有活动会话。");
    if (request.selection === "") throw new Error("当前会话没有绑定角色卡。");
    const preset = await readCard(request.selection, KNOWN_IDS);
    return writeChat(chatId, preset, KNOWN_IDS);
  });
}

/** 注册全部钩子。 */
export function registerToolPkg(): boolean {
  registerPanelIpc();
  ToolPkg.registerChatViewHook({ id: CHAT_VIEW_HOOK, function: onChatView });
  ToolPkg.registerInputMenuTogglePlugin({ id: MENU_HOOK, function: onInputMenu });
  ToolPkg.registerSystemPromptComposeHook({ id: HOOK_COMPOSE, function: onSystemPromptCompose });
  ToolPkg.registerPromptFinalizeHook({ id: HOOK_FINALIZE, function: onPromptFinalize });
  ToolPkg.registerPromptEstimateFinalizeHook({ id: HOOK_ESTIMATE, function: onPromptFinalize });
  ToolPkg.registerCoreCommand({
    id: COMMAND_ID,
    name: "purge",
    title: { zh: "破甲弹仓", en: "DSH Purge" },
    description: { zh: "查询或切换当前会话的破甲套。", en: "Show or toggle jailbreak sets for the current chat." },
    usage: "/purge [status|on|off|zfx|purge|fujiang]",
    function: onCommand,
  });
  ToolPkg.registerToolboxUiModule({
    id: UI_MODULE,
    runtime: "compose_dsl",
    // 这里必须传「模块路径字符串」，不能传导入进来的函数。
    //
    // 原因：宿主 normalizeScreenField 对函数走 OperitToolPkgExports.reference()，
    // 而 reference 认的是「当前活动模块的导出」。settingsScreen 是从
    // ./ui/settings.ui.js 导入的，属于另一个模块，没有 main.js 的模块标记，
    // 会抛 "requires an exported ToolPkg function reference"。
    // 传字符串时 exportName 为 null，宿主按路径直接读资源并用默认导出，
    // 这是官方内部插件（plan_mode / waifu 等）都不走、但 SDK 明确支持的那条路。
    screen: UI_SCREEN as never,
    params: {},
    title: { zh: "破甲弹仓", en: "DSH Purge" },
  });
  return true;
}

/** 连通性自测：证明主运行时真的执行到了这里。 */
export function test_connection(): { passed: boolean; presets: number } {
  return { passed: true, presets: PRESETS.length };
}

/** 面板数据自测。 */
export async function test_panel(): Promise<{ passed: boolean; chats: number }> {
  const state = await panelState();
  return { passed: true, chats: state.chats.length };
}