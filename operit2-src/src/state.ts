/**
 * 破甲弹仓 · 状态存储
 *
 * 存储形态刻意分两层：
 *   - chats:  按 chatId 存「这个会话开了哪几套」。这是运行时唯一真相，
 *             提示词钩子每轮只读这里，不读角色卡。
 *   - cards:  按角色卡 selection 存「这张卡默认用哪几套」。纯 UI 预设，
 *             选择卡片时把值写进当前会话，之后会话与会话互不影响。
 *
 * 为什么不直接把开关挂在角色卡上：
 * 同一个角色卡可能开多个会话，其中一个想破甲另一个不想。把开关沉到 chatId，
 * 才做到「不同聊天破不破甲、破几套」各自独立。
 */

const CONFIG_NAME = "bindings";

/** 单聊配置：开了哪些套。 */
export interface ChatState {
  enabled: string[];
  updatedAt: number;
}

/** 角色卡预设：这张卡默认给会话开哪些套。 */
export interface CardPreset {
  enabled: string[];
  updatedAt: number;
}

interface Store {
  chats: Record<string, ChatState>;
  cards: Record<string, CardPreset>;
}

const EMPTY: Store = { chats: {}, cards: {} };

let cache: Promise<Store> | null = null;
let loading: Store | null = null;

/** 读取存储。首次访问时从 PluginConfig 载入并做结构校验。 */
async function load(): Promise<Store> {
  if (cache === null) {
    cache = PluginConfig.use(CONFIG_NAME, JSON.parse(JSON.stringify(EMPTY)) as Store)
      .then((store) => {
        // 旧版本或外部改动可能留下畸形结构，这里一次性修好。
        if (typeof store.chats !== "object" || store.chats === null) store.chats = {};
        if (typeof store.cards !== "object" || store.cards === null) store.cards = {};
        loading = store;
        return store;
      });
  }
  return cache;
}

/** 规范化套 id 列表：去重、丢掉未知 id、保持 PRESETS 顺序。 */
function normalizeIds(ids: unknown, knownIds: string[]): string[] {
  if (!Array.isArray(ids)) return [];
  const set = new Set(ids.filter((value): value is string => typeof value === "string"));
  return knownIds.filter((id) => set.has(id));
}

/** 读某个会话开关。未配置过返回空列表（= 全关）。 */
export async function readChat(chatId: string, knownIds: string[]): Promise<string[]> {
  if (!chatId) return [];
  const store = await load();
  const state = store.chats[chatId];
  if (state === undefined) return [];
  return normalizeIds(state.enabled, knownIds);
}

/** 写某个会话开关。空列表也落盘，表示显式全关（区别于"从未配置"）。 */
export async function writeChat(chatId: string, enabled: string[], knownIds: string[]): Promise<string[]> {
  if (!chatId) return [];
  const store = await load();
  const normalized = normalizeIds(enabled, knownIds);
  store.chats[chatId] = { enabled: normalized, updatedAt: Date.now() };
  await PluginConfig.flush(store);
  return normalized;
}

/** 读角色卡预设。 */
export async function readCard(selection: string, knownIds: string[]): Promise<string[]> {
  if (!selection) return [];
  const store = await load();
  const preset = store.cards[selection];
  if (preset === undefined) return [];
  return normalizeIds(preset.enabled, knownIds);
}

/** 写角色卡预设。 */
export async function writeCard(selection: string, enabled: string[], knownIds: string[]): Promise<string[]> {
  if (!selection) return [];
  const store = await load();
  const normalized = normalizeIds(enabled, knownIds);
  store.cards[selection] = { enabled: normalized, updatedAt: Date.now() };
  await PluginConfig.flush(store);
  return normalized;
}

/** 列出所有已配置的会话，用于面板概览。 */
export async function listChats(knownIds: string[]): Promise<Array<{ chatId: string; enabled: string[]; updatedAt: number }>> {
  const store = await load();
  return Object.entries(store.chats)
    .map(([chatId, state]) => ({
      chatId,
      enabled: normalizeIds(state.enabled, knownIds),
      updatedAt: typeof state.updatedAt === "number" ? state.updatedAt : 0,
    }))
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

/** 清掉一个会话或卡片的配置。 */
export async function clearChat(chatId: string): Promise<void> {
  const store = await load();
  delete store.chats[chatId];
  await PluginConfig.flush(store);
}

export async function clearCard(selection: string): Promise<void> {
  const store = await load();
  delete store.cards[selection];
  await PluginConfig.flush(store);
}

/** 当前已载入的存储快照（只读，供面板统计用）。 */
export function snapshot(): Store | null {
  return loading;
}