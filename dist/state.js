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
 */
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STATE_FILE = void 0;
exports.load = load;
exports.readChat = readChat;
exports.writeChat = writeChat;
exports.writeChatIfChanged = writeChatIfChanged;
exports.readCard = readCard;
exports.writeCard = writeCard;
exports.clearChat = clearChat;
exports.clearCard = clearCard;
exports.listChats = listChats;
exports.snapshot = snapshot;
exports.debugState = debugState;

const STATE_FILE = "purge_bindings.json";
/** 旧包的 toolpkg_id。改名后用于一次性软迁移用户配置。 */
const LEGACY_PKG_ID = "com.operit.dsh_purge";
exports.STATE_FILE = STATE_FILE;

/** 内存态。首次 load() 时从磁盘读入。 */
let cache = null;
let loading = null;
let configDir = "";

/** 归一化套 id 列表：去重、丢掉未知 id、保持 PRESETS 顺序。 */
function normalizeIds(ids, knownIds) {
    if (!Array.isArray(ids)) return [];
    const set = new Set(ids.filter((value) => typeof value === "string"));
    return knownIds.filter((id) => set.has(id));
}

/** 取持久化目录。失败时退回到只读内存态（不落盘）。 */
function resolveDir() {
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
function empty() {
    return { chats: {}, cards: {}, _v: 1 };
}

/** 修掉旧版本或外部改动留下的畸形结构。 */
function sanitize(store) {
    if (!store || typeof store !== "object" || Array.isArray(store)) return empty();
    if (typeof store.chats !== "object" || store.chats === null) store.chats = {};
    if (typeof store.cards !== "object" || store.cards === null) store.cards = {};
    return store;
}

/** 读磁盘。任何异常都退化为空配置，不让整个钩子链断掉。 */
async function readFromDisk() {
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
async function tryMigrateLegacy() {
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
async function writeToDisk(store) {
    const dir = resolveDir();
    if (dir === "") return false;
    const path = `${dir}/${STATE_FILE}`;
    const tmpPath = `${dir}/.${STATE_FILE}.tmp`;
    const payload = JSON.stringify(store, null, 2);
    try {
        await writeText(tmpPath, payload);
        try {
            const mover = Tools.Files.move || Tools.Files.rename;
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
async function writeText(path, content) {
    if (typeof Tools.Files.write === "function") {
        await Tools.Files.write(path, content);
        return;
    }
    if (typeof Tools.Files.writeText === "function") {
        await Tools.Files.writeText(path, content);
        return;
    }
    throw new Error("Tools.Files.write is unavailable");
}

/** 尽力删除临时文件。 */
async function removeQuietly(path) {
    try {
        if (typeof Tools.Files.delete === "function") {
            await Tools.Files.delete(path);
        }
    } catch (_a) {
        /* 忽略：临时文件残留不影响功能。 */
    }
}

/** 载入配置。只做一次，之后全部走内存缓存。 */
async function load() {
    if (cache === null) {
        if (loading === null) {
            loading = readFromDisk().then((store) => {
                cache = store;
                return store;
            });
        }
        return loading;
    }
    return cache;
}

/** 读某会话开关。未配置过返回空列表（= 全关）。 */
async function readChat(chatId, knownIds) {
    if (!chatId) return [];
    const store = await load();
    const state = store.chats[chatId];
    if (state === undefined) return [];
    return normalizeIds(state.enabled, knownIds);
}

/** 写某会话开关。空列表也落盘，表示显式全关（区别于「从未配置」）。 */
async function writeChat(chatId, enabled, knownIds) {
    if (!chatId) return [];
    const store = await load();
    const normalized = normalizeIds(enabled, knownIds);
    store.chats[chatId] = { enabled: normalized, updatedAt: Date.now() };
    await writeToDisk(store);
    return normalized;
}

/** 同 writeChat，但值没变化时跳过磁盘 IO。输入菜单频繁刷新时用。 */
async function writeChatIfChanged(chatId, enabled, knownIds) {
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
async function readCard(selection, knownIds) {
    if (!selection) return [];
    const store = await load();
    const preset = store.cards[selection];
    if (preset === undefined) return [];
    return normalizeIds(preset.enabled, knownIds);
}

/** 写角色卡预设。 */
async function writeCard(selection, enabled, knownIds) {
    if (!selection) return [];
    const store = await load();
    const normalized = normalizeIds(enabled, knownIds);
    store.cards[selection] = { enabled: normalized, updatedAt: Date.now() };
    await writeToDisk(store);
    return normalized;
}

/** 列出所有已配置的会话，用于面板概览。 */
async function listChats(knownIds) {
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
async function clearChat(chatId) {
    const store = await load();
    delete store.chats[chatId];
    await writeToDisk(store);
}
async function clearCard(selection) {
    const store = await load();
    delete store.cards[selection];
    await writeToDisk(store);
}

/** 调试：当前内存态。 */
function snapshot() {
    return cache;
}

/** 调试：完整的持久化路径与结构。 */
async function debugState() {
    const store = await load();
    return {
        dir: resolveDir(),
        file: STATE_FILE,
        chats: Object.keys(store.chats).length,
        cards: Object.keys(store.cards).length,
    };
}