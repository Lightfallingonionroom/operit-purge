/**
 * 破甲弹仓 · Operit1 (1.12.x) 适配版 · 持久化层
 *
 * 1.12.2 没有 PluginConfig 全局对象，只有 ToolPkg.getConfigDir()（落在
 * /sdcard/Download/Operit/plugins/<id>）+ Tools.Files 读写。
 * 这里手写一个等价的 JSON 存储：load / save / readChat / writeChat /
 * readCard / writeCard / listChats / clearChat / clearCard / snapshot。
 *
 * 写入采用「先写临时文件再改名」的原子策略，避免宿主被杀时留下半截 JSON。
 * 读取失败时自愈：解析错误就当作空配置重新开始。
 *
 * 存储形态刻意分两层：
 *   - chats:  按 chatId 存「这个会话开了哪几套」。这是运行时唯一真相，
 *             提示词钩子每轮只读这里，不读角色卡。
 *   - cards:  按角色卡 selection 存「这张卡默认用哪几套」。纯 UI 预设，
 *             选择卡片时把值写进当前会话，之后会话与会话互不影响。
 */

const STATE_FILE = "purge_bindings.json";
/** 旧包的 toolpkg_id。改名后用于一次性软迁移用户配置。 */
const LEGACY_PKG_ID = "com.operit.dsh_purge";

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

export interface Store {
  chats: Record<string, ChatState>;
  cards: Record<string, CardPreset>;
  _v?: number;
}

export { STATE_FILE };

/** 内存态。首次 load() 时从磁盘读入。 */
let cache: Store | null = null;
let loading: Promise<Store> | null = null;
let configDir = "";

/** 归一化套 id 列表：去重、丢掉未知 id、保持 PRESETS 顺序。 */
function normalizeIds(ids: unknown, knownIds: string[]): string[] {
  if (!Array.isArray(ids)) return [];
  const set = new Set(ids.filter((value): value is string => typeof value === "string"));
  return knownIds.filter((id) => set.has(id));
}

/** 取持久化目录。失败时退回到只读内存态（不落盘）。 */
function resolveDir(): string {
  if (configDir !== "") return configDir;
  try {
    const dir = ToolPkg.getConfigDir();
    if (typeof dir === "string" && dir.trim() !== "") {
      configDir = dir.trim().replace(/\/+$/, "");
    }
  } catch (_a) {
    configDir = "";
  }
  return configDir;
}

/** 空结构。 */
function empty(): Store {
  return { chats: {}, cards: {}, _v: 1 };
}

/** 修掉旧版本或外部改动留下的畸形结构。 */
function sanitize(store: unknown): Store {
  if (!store || typeof store !== "object" || Array.isArray(store)) return empty();
  const value = store as Store;
  if (typeof value.chats !== "object" || value.chats === null) value.chats = {};
  if (typeof value.cards !== "object" || value.cards === null) value.cards = {};
  return value;
}

/** 读磁盘。任何异常都退化为空配置，不让整个钩子链断掉。 */
async function readFromDisk(): Promise<Store> {
  const dir = resolveDir();
  if (dir === "") return empty();
  const path = `${dir}/${STATE_FILE}`;
  try {
    const result = await Tools.Files.read(path);
    const content = result && typeof result.content === "string" ? result.content : "";
    if (content.trim() === "") return await tryMigrateLegacy();
    return sanitize(JSON.parse(content));
  } catch (_a) {
    // 文件不存在或 JSON 损坏：先看能不能从旧包配置目录搬一份过来。
    return await tryMigrateLegacy();
  }
}

/**
 * 从旧包（com.operit.dsh_purge）的配置目录搬一份 purge_bindings.json 过来。
 *
 * 背景：本插件原名 com.operit.dsh_purge，v1.0.0 起改名为 com.operit.persona_playground。
 * 宿主按 toolpkg_id 分配配置目录，改名后目录也会变，用户此前选好的人设会看起来「丢了」。
 * 这里做一次性软迁移：新目录读不到配置时，尝试读旧目录，读到就写进新目录。
 *
 * 全程 try/catch，任何一步失败都退化成空配置 —— 迁移是锦上添花，不能影响主流程。
 */
async function tryMigrateLegacy(): Promise<Store> {
  try {
    const dir = resolveDir();
    if (dir === "") return empty();
    // 配置目录形如 .../plugins/<toolpkg_id>，把最后一段换成旧 id 即为旧目录。
    const idx = dir.lastIndexOf("/");
    if (idx <= 0) return empty();
    const legacyDir = `${dir.slice(0, idx)}/${LEGACY_PKG_ID}`;
    if (legacyDir === dir) return empty();
    const legacyPath = `${legacyDir}/${STATE_FILE}`;
    const result = await Tools.Files.read(legacyPath);
    const content = result && typeof result.content === "string" ? result.content : "";
    if (content.trim() === "") return empty();
    const store = sanitize(JSON.parse(content));
    // 搬到新目录，下次就不用再迁移了。
    await writeToDisk(store);
    console.log(`[persona] migrated legacy bindings from ${legacyDir}`);
    return store;
  } catch (_a) {
    return empty();
  }
}

/** 写磁盘。先写 .tmp 再改名，保证宿主被杀时不留下半截 JSON。 */
async function writeToDisk(store: Store): Promise<boolean> {
  const dir = resolveDir();
  if (dir === "") return false;
  const path = `${dir}/${STATE_FILE}`;
  const tmpPath = `${dir}/.${STATE_FILE}.tmp`;
  const payload = JSON.stringify(store, null, 2);
  try {
    await writeText(tmpPath, payload);
    try {
      const files = Tools.Files as {
        move?: (from: string, to: string) => Promise<void>;
        rename?: (from: string, to: string) => Promise<void>;
      };
      const mover = files.move || files.rename;
      if (typeof mover === "function") {
        await mover(tmpPath, path);
      } else {
        await writeText(path, payload);
        await removeQuietly(tmpPath);
      }
    } catch (_a) {
      await writeText(path, payload);
      await removeQuietly(tmpPath);
    }
    return true;
  } catch (error) {
    console.error(`[dsh-purge] failed to persist ${STATE_FILE}`, error);
    return false;
  }
}

/** 兼容不同宿主版本的 Tools.Files.write 签名。 */
async function writeText(path: string, content: string): Promise<void> {
  const files = Tools.Files as {
    write?: (path: string, content: string) => Promise<void>;
    writeText?: (path: string, content: string) => Promise<void>;
  };
  if (typeof files.write === "function") {
    await files.write(path, content);
    return;
  }
  if (typeof files.writeText === "function") {
    await files.writeText(path, content);
    return;
  }
  throw new Error("Tools.Files.write is unavailable");
}

/** 尽力删除临时文件。 */
async function removeQuietly(path: string): Promise<void> {
  try {
    const files = Tools.Files as { delete?: (path: string) => Promise<void> };
    if (typeof files.delete === "function") {
      await files.delete(path);
    }
  } catch (_a) {
    /* 忽略：临时文件残留不影响功能。 */
  }
}

/** 载入配置。只做一次，之后全部走内存缓存。 */
export async function load(): Promise<Store> {
  if (cache !== null) return cache;
  if (loading === null) {
    // readFromDisk 内部已 try/catch，但 Tools.Files 可能抛非 Error 的宿主对象，
    // 这里再兜一层：任何异常都退化成空结构并**写进 cache**，
    // 否则 loading 会变成一个永久 rejected 的 promise，之后每次调用都直接失败。
    loading = readFromDisk()
      .catch((error) => {
        console.error("[dsh-purge] failed to load bindings, fallback to empty", error);
        return empty();
      })
      .then((store) => {
        cache = store;
        return store;
      });
  }
  return loading;
}

/** 读某会话开关。未配置过返回空列表（= 全关）。 */
export async function readChat(chatId: string, knownIds: string[]): Promise<string[]> {
  if (!chatId) return [];
  const store = await load();
  const state = store.chats[chatId];
  if (state === undefined) return [];
  return normalizeIds(state.enabled, knownIds);
}

/** 写某会话开关。空列表也落盘，表示显式全关（区别于「从未配置」）。 */
export async function writeChat(chatId: string, enabled: string[], knownIds: string[]): Promise<string[]> {
  if (!chatId) return [];
  const store = await load();
  const normalized = normalizeIds(enabled, knownIds);
  store.chats[chatId] = { enabled: normalized, updatedAt: Date.now() };
  await writeToDisk(store);
  return normalized;
}

/** 同 writeChat，但值没变化时跳过磁盘 IO。输入菜单频繁刷新时用。 */
export async function writeChatIfChanged(chatId: string, enabled: string[], knownIds: string[]): Promise<string[]> {
  if (!chatId) return [];
  const store = await load();
  const normalized = normalizeIds(enabled, knownIds);
  const current = store.chats[chatId];
  if (current && JSON.stringify(current.enabled) === JSON.stringify(normalized)) {
    return normalized;
  }
  store.chats[chatId] = { enabled: normalized, updatedAt: Date.now() };
  await writeToDisk(store);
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
  await writeToDisk(store);
  return normalized;
}

/** 列出所有已配置的会话，用于面板概览。 */
export async function listChats(
  knownIds: string[]
): Promise<Array<{ chatId: string; enabled: string[]; updatedAt: number }>> {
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
  await writeToDisk(store);
}

export async function clearCard(selection: string): Promise<void> {
  const store = await load();
  delete store.cards[selection];
  await writeToDisk(store);
}

/** 调试：当前内存态。 */
export function snapshot(): Store | null {
  return cache;
}

/** 调试：完整的持久化路径与结构。 */
export async function debugState(): Promise<{ dir: string; file: string; chats: number; cards: number }> {
  const store = await load();
  return {
    dir: resolveDir(),
    file: STATE_FILE,
    chats: Object.keys(store.chats).length,
    cards: Object.keys(store.cards).length,
  };
}
