/**
 * 存档层：每个聊天一份独立数据，存在 chat_metadata 里（跟着聊天文件走，导出/备份都带走）。
 * 注意 chatMetadata 这个对象在切换聊天时会被整个替换，所以每次都要重新取，不能缓存引用。
 */

import { EXT_NAME } from './config.js';

export const DATA_KEY = 'pwWorld';
const MAX_SNAPSHOTS = 5;

function ctx() {
    return globalThis.SillyTavern?.getContext?.();
}

function meta() {
    const c = ctx();
    if (!c) return null;
    if (!c.chatMetadata || typeof c.chatMetadata !== 'object') return null;
    return c.chatMetadata;
}

function boundScope() {
    const c = ctx();
    return {
        charId: String(c?.characterId ?? c?.this_chid ?? ''),
        chatId: String(c?.chatId ?? ''),
    };
}

export function emptyData() {
    const scope = boundScope();
    return {
        version: 2,
        cleared: true,
        boundCharId: scope.charId,
        boundChatId: scope.chatId,
        turn: 0,
        worldClock: '',
        globalState: { title: '', detail: '' },
        modules: [],
        npcs: [],
        npcRelations: [],
        factionReputation: {},
        dice: { nextTurn: 0, log: [], last: null },
        lastIds: { autoCounter: 0 },
        inject: { globalSummary: '', moduleSummaries: [], manualText: '', consumed: true },
        snapshots: [],
        updatedAt: '',
    };
}

export function isDataEmpty(data) {
    if (!data) return true;
    const hasModules = Array.isArray(data.modules) && data.modules.length > 0;
    const hasNpcs = Array.isArray(data.npcs) && data.npcs.length > 0;
    const hasGlobal = !!String(data.globalState?.title || data.globalState?.detail || '').trim();
    const hasInject = !!String(data.inject?.globalSummary || '').trim()
        || (Array.isArray(data.inject?.moduleSummaries) && data.inject.moduleSummaries.length > 0);
    return !hasModules && !hasNpcs && !hasGlobal && !hasInject;
}

/** 补齐缺失字段，避免旧存档或手改过的存档炸掉。 */
function normalizeStored(data) {
    const base = emptyData();
    if (!data || typeof data !== 'object') return base;
    const out = { ...base, ...data };
    out.cleared = data.cleared === true;
    out.turn = Math.max(0, parseInt(out.turn, 10) || 0);
    out.worldClock = String(out.worldClock || '');
    out.globalState = {
        title: String(out.globalState?.title || ''),
        detail: String(out.globalState?.detail || ''),
    };
    out.modules = Array.isArray(out.modules) ? out.modules : [];
    out.npcs = Array.isArray(out.npcs) ? out.npcs : [];
    out.npcRelations = Array.isArray(out.npcRelations) ? out.npcRelations : [];
    out.factionReputation = (out.factionReputation && typeof out.factionReputation === 'object') ? out.factionReputation : {};
    out.dice = { ...base.dice, ...(out.dice || {}) };
    out.dice.log = Array.isArray(out.dice.log) ? out.dice.log.slice(-30) : [];
    out.lastIds = { ...base.lastIds, ...(out.lastIds || {}) };
    out.inject = { ...base.inject, ...(out.inject || {}) };
    out.inject.moduleSummaries = Array.isArray(out.inject.moduleSummaries) ? out.inject.moduleSummaries : [];
    out.inject.manualText = String(out.inject.manualText || '');
    out.snapshots = Array.isArray(out.snapshots) ? out.snapshots.slice(-MAX_SNAPSHOTS) : [];
    return out;
}

export function loadData() {
    const m = meta();
    if (!m) return emptyData();
    const raw = m[DATA_KEY];
    const scope = boundScope();
    if (!raw) return emptyData();
    const data = normalizeStored(raw);
    // 换卡或换聊天时，旧数据不能复用
    if (data.boundCharId || data.boundChatId) {
        if (String(data.boundCharId) !== scope.charId || String(data.boundChatId) !== scope.chatId) {
            return emptyData();
        }
    }
    return data;
}

export function saveData(data) {
    const m = meta();
    const c = ctx();
    if (!m || !c) return false;
    const scope = boundScope();
    data.boundCharId = scope.charId;
    data.boundChatId = scope.chatId;
    data.updatedAt = new Date().toISOString();
    data.snapshots = (data.snapshots || []).slice(-MAX_SNAPSHOTS);
    m[DATA_KEY] = data;
    c.saveMetadataDebounced?.();
    return true;
}

export function clearData() {
    const data = emptyData();
    saveData(data);
    return data;
}

export function snapshot(label) {
    const data = loadData();
    if (isDataEmpty(data)) return false;
    const c = ctx();
    const floor = Array.isArray(c?.chat) ? c.chat.length : 0;
    data.snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
    data.snapshots = data.snapshots.filter(s => !(Number(s.floor) === floor && s.label === label));
    data.snapshots.push({
        floor,
        label: String(label || 'manual'),
        at: new Date().toISOString(),
        payload: JSON.parse(JSON.stringify({ ...data, snapshots: [] })),
    });
    data.snapshots = data.snapshots.slice(-MAX_SNAPSHOTS);
    saveData(data);
    return true;
}

export function restoreLatestSnapshot() {
    const data = loadData();
    const list = Array.isArray(data.snapshots) ? data.snapshots : [];
    if (!list.length) return null;
    const last = list[list.length - 1];
    if (!last?.payload) return null;
    const restored = normalizeStored({ ...last.payload, snapshots: list.slice(0, -1) });
    saveData(restored);
    return restored;
}
