/**
 * 引擎层：把"生成结果"并进世界状态，并处理事件的寿命（注入 N 轮后自然退场）。
 * 这一层是纯函数，不碰 DOM、不碰网络，方便单独测。
 */

import { clampProgress, impactRank, normalizeImpact } from './parse.js';
import { applyPaceBefore, commitPace } from './pacing.js';

/* 判断一条时间记录是不是"相对日数"（第3日 / Day 3）而不是真历法。
 *
 * 注意：这**不等于**它是错的 —— 有些世界观就是"第 N 日"计数。它只用来区分
 * "这条记录带不带年月日"。要不要作废由调用方结合角色卡的历法来决定，
 * 别在这里一刀切，否则正文本来就用"第3日"的世界观会被误清。
 *
 * 只认"第 N 日"，不认"第 N 天"：正文里"第三天没下雨"是正常叙述（相对计数），
 * 不是历法写法。 */
export function looksLikeInventedCalendar(text) {
    const s = String(text ?? '');
    return /第\s*[一二三四五六七八九十百零\d]+\s*日/.test(s) || /\bday\s*\d+/i.test(s);
}

/* 带不带"年月日"这种绝对历法信息。有就是真历法，没有就是相对说法。 */
export function hasFullDate(text) {
    const s = String(text ?? '');
    return /\d{1,4}\s*年/.test(s) || /[\u4e00-\u9fa5]{1,6}历\s*\d/.test(s);
}

/** 有效影响等级：进度满 100 视为升到最高，这条规则来自原脚本。 */
export function effectiveImpact(mod) {
    const base = normalizeImpact(mod?.impactLevel, 'none');
    if (clampProgress(mod?.progress) >= 100 && impactRank(base) < impactRank('critical')) {
        return 'critical';
    }
    return base;
}

export function isInjectable(mod) {
    return !!mod && mod.lifecycleState === 'ready' && Number(mod.remainingTurns) > 0;
}

/**
 * 每个助手消息算一轮：所有 ready 事件的剩余轮次 -1，归零的退场。
 * 返回退场的事件标题，方便在面板里提示。
 */
export function advanceTurn(data) {
    data.turn = (Number(data.turn) || 0) + 1;
    const retired = [];
    const keep = [];
    for (const mod of data.modules || []) {
        if (mod.lifecycleState === 'ready') {
            mod.remainingTurns = Math.max(0, Number(mod.remainingTurns || 0) - 1);
            if (mod.remainingTurns <= 0) {
                retired.push(mod.title || mod.id);
                continue;
            }
        }
        keep.push(mod);
    }
    data.modules = keep;
    return retired;
}

function upsertModule(data, incoming, turn) {
    const list = data.modules || [];
    const idx = list.findIndex(m => String(m.id) === String(incoming.id));
    if (idx >= 0) {
        const prev = list[idx];
        const merged = {
            ...prev,
            ...incoming,
            // 已有事件没给的字段不要被清空
            detail: incoming.detail || prev.detail,
            occurredAt: incoming.occurredAt || prev.occurredAt,
            currentLocation: incoming.currentLocation || prev.currentLocation,
            currentState: incoming.currentState || prev.currentState,
            nextTendency: incoming.nextTendency || prev.nextTendency,
            perspective: incoming.perspective || prev.perspective,
            independence: incoming.independence || prev.independence,
            createdAtTurn: Number.isFinite(prev.createdAtTurn) && prev.createdAtTurn >= 0 ? prev.createdAtTurn : turn,
            remainingTurns: incoming.remainingTurns || prev.remainingTurns || 2,
            lifecycleState: 'ready',
        };
        list[idx] = merged;
        return merged;
    }
    const created = { ...incoming, createdAtTurn: turn, lifecycleState: 'ready' };
    if (!Number.isFinite(Number(created.remainingTurns)) || Number(created.remainingTurns) <= 0) {
        created.remainingTurns = 2;
    }
    list.push(created);
    return created;
}

function upsertNpc(data, incoming) {
    const list = data.npcs || [];
    const norm = s => String(s || '').trim().toLowerCase();
    const idx = list.findIndex(n => norm(n.name) === norm(incoming.name));
    if (idx >= 0) {
        const prev = list[idx];
        const merged = { ...prev, ...incoming, id: prev.id };
        /* 态度是累积值，不是每轮重算的独立字段。
         * parse 那边没拿到 attitude 时会填默认 50，直接 spread 就把上一轮攒的态度抹平了 ——
         * 结果模型永远从 50 起步，攒不起来。所以：模型既没给态度词、数值又是默认 50 时，保留旧值。 */
        const gaveAttitude = String(incoming.attitude || '').trim().length > 0;
        if (!gaveAttitude && Number(incoming.attitudeLevel) === 50 && prev.attitudeLevel != null) {
            merged.attitudeLevel = prev.attitudeLevel;
            merged.attitude = prev.attitude;
        }
        const gaveEmotion = String(incoming.emotion || '').trim().length > 0;
        if (!gaveEmotion && Number(incoming.emotionLevel) === 50 && prev.emotionLevel != null) {
            merged.emotionLevel = prev.emotionLevel;
            merged.emotion = prev.emotion;
        }
        list[idx] = merged;
        return merged;
    }
    list.push(incoming);
    return incoming;
}

/**
 * 把一次生成结果并进世界状态。
 * existingOnly=true 表示"只允许更新已有事件，不接受新事件"（推进单条时用）。
 */
export function applyResult(data, shaped, cfg, options = {}) {
    const turn = Number(data.turn) || 0;
    const warnings = [];

    if (shaped.worldClock) data.worldClock = shaped.worldClock;
    if (shaped.globalState.title || shaped.globalState.detail) {
        data.globalState = {
            title: shaped.globalState.title || data.globalState?.title || '',
            detail: shaped.globalState.detail || data.globalState?.detail || '',
        };
    }

    const touched = [];
    /* v0.9.4：这一轮新冒出来的大事先过"今天还剩多少额度"这道闸。
     * 超预算的当场降级（critical → high → mid），并把原因写进 warnings ——
     * 面板上能看见"这条被降了、为什么"，不是悄悄改掉。 */
    warnings.push(...applyPaceBefore(shaped, data, cfg));
    const advanceCap = Math.max(0, Number(cfg.advanceCount) || 0);
    let advancedExisting = 0;
    for (const mod of shaped.modules || []) {
        if (options.existingOnly) {
            const exists = (data.modules || []).some(m => String(m.id) === String(mod.id));
            if (!exists) {
                warnings.push(`推进模式下收到未知事件 id「${mod.id}」，已忽略`);
                continue;
            }
        }
        const isExisting = (data.modules || []).some(m => String(m.id) === String(mod.id));
        // advanceCount=0 表示不限；否则这一轮最多推进这么多条已有事件，多出来的忽略
        if (isExisting && advanceCap > 0 && advancedExisting >= advanceCap) {
            warnings.push(`本轮推进上限 ${advanceCap} 条，事件「${mod.title}」留到下一轮`);
            continue;
        }
        touched.push(upsertModule(data, mod, turn));
        if (isExisting) advancedExisting++;
    }

    // 这一轮真正确认下来的大事记进账，下一轮的提示词就能看到「今天已经几起了」
    commitPace(data, touched);

    if ((data.modules || []).length > Math.max(cfg.moduleCount, 1) * 3) {
        // 防止模型无限灌事件把存档撑爆
        data.modules.sort((a, b) => impactRank(effectiveImpact(b)) - impactRank(effectiveImpact(a)));
        data.modules = data.modules.slice(0, Math.max(cfg.moduleCount, 1) * 3);
        warnings.push('事件数量超出上限，已按影响等级截断');
    }

    const npcCap = Math.max(0, Number(cfg.npcUpdateCount) || 0);
    const npcList = (shaped.npcs || []).slice(0, npcCap > 0 ? npcCap : undefined);
    if (npcCap > 0 && (shaped.npcs || []).length > npcCap) {
        warnings.push(`角色更新上限 ${npcCap} 个，多出来的 ${shaped.npcs.length - npcCap} 个没有写入`);
    }
    for (const npc of npcList) upsertNpc(data, npc);

    for (const rel of shaped.relations || []) {
        const list = data.npcRelations || [];
        const idx = list.findIndex(r => r.from === rel.from && r.to === rel.to);
        if (idx >= 0) list[idx] = { ...list[idx], ...rel };
        else list.push(rel);
    }
    if ((data.npcRelations || []).length > 120) {
        data.npcRelations = data.npcRelations.slice(-120);
    }

    for (const [k, v] of Object.entries(shaped.factionReputation || {})) {
        data.factionReputation[k] = v;
    }

    if (shaped.inject.globalSummary) data.inject.globalSummary = shaped.inject.globalSummary;
    if (shaped.inject.moduleSummaries?.length) {
        const map = new Map((data.inject.moduleSummaries || []).map(m => [String(m.id), m]));
        for (const m of shaped.inject.moduleSummaries) map.set(String(m.id), m);
        data.inject.moduleSummaries = [...map.values()].slice(-40);
    }

    // 只保留还有效的事件摘要
    const liveIds = new Set((data.modules || []).map(m => String(m.id)));
    data.inject.moduleSummaries = (data.inject.moduleSummaries || []).filter(m => liveIds.has(String(m.id)));

    if (shaped.thought) {
        data.lastThought = shaped.thought;
        data.lastThoughtAt = new Date().toISOString();
    }
    if (shaped.reason) data.lastReason = shaped.reason;
    data.cleared = false;
    data.lastRunAt = new Date().toISOString();

    return { touched: touched.map(m => m.id), warnings };
}

export function missingSlotCount(data, cfg) {
    const target = Math.max(1, Number(cfg.moduleCount) || 6);
    const live = (data.modules || []).filter(isInjectable).length;
    return Math.max(0, target - live);
}

/** 注入排序：影响等级高的排后面（越靠后越紧急），同级新的靠后。 */
export function sortForInject(list) {
    return [...list].sort((a, b) => {
        const d = impactRank(effectiveImpact(a)) - impactRank(effectiveImpact(b));
        if (d !== 0) return d;
        return (Number(a.createdAtTurn) || 0) - (Number(b.createdAtTurn) || 0);
    });
}
