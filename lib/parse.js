/**
 * 解析层：把模型返回的东西变成可信数据。
 * 模型很少严格守规矩，所以这里的原则是——能救的救回来，救不了就报错，绝不静默产出半截数据。
 */

const IMPACT_LEVELS = ['none', 'low', 'mid', 'high', 'critical'];
const MODULE_TYPES = ['npc', 'relationship', 'faction', 'location', 'event', 'rumor', 'danger', 'daily', 'other'];

function uniq(list) {
    return [...new Set(list)];
}

export function clampProgress(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
}

export function normalizeImpact(v, fallback = 'none') {
    const s = String(v || '').trim().toLowerCase();
    if (IMPACT_LEVELS.includes(s)) return s;
    const map = {
        无: 'none', 无影响: 'none', 低: 'low', 较低: 'low', 中: 'mid', 中等: 'mid',
        高: 'high', 较高: 'high', 极高: 'critical', 最高: 'critical', 关键: 'critical',
    };
    return map[s] || fallback;
}

export function impactRank(level) {
    const i = IMPACT_LEVELS.indexOf(normalizeImpact(level));
    return i < 0 ? 0 : i;
}

export function normalizeModuleType(v) {
    const s = String(v || '').trim().toLowerCase();
    return MODULE_TYPES.includes(s) ? s : 'other';
}

export function normalizeModuleTypeCn(v) {
    const map = {
        角色: 'npc', 人物: 'npc', 关系: 'relationship',
        阵营: 'faction', 组织: 'faction', 势力: 'faction', 势力范围: 'faction',
        地点: 'location', 场景: 'location', 事件: 'event',
        传闻: 'rumor', 谣言: 'rumor', 消息: 'rumor',
        危险: 'danger', 危机: 'danger', 威胁: 'danger',
        日常: 'daily', 生活: 'daily',
        其他: 'other',
    };
    return map[String(v || '').trim()] || normalizeModuleType(v);
}

function stripFence(text) {
    let s = String(text || '').trim();
    s = s.replace(/^\uFEFF/, '');
    const fence = s.match(/^```(?:json|json5)?\s*\n([\s\S]*?)\n```\s*$/i);
    if (fence) return fence[1].trim();
    if (s.startsWith('```')) {
        const i = s.indexOf('\n');
        const j = s.lastIndexOf('```');
        if (i > 0 && j > i) return s.slice(i + 1, j).trim();
    }
    return s;
}

/** 扫描第一个完整的 {...}，跳过字符串里的括号。 */
function balancedObject(text) {
    const s = String(text || '');
    const start = s.indexOf('{');
    if (start < 0) return '';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return s.slice(start, i + 1);
        }
    }
    return '';
}

function lightRepair(json) {
    return String(json || '')
        // 尾逗号
        .replace(/,\s*([}\]])/g, '$1')
        // 全角引号/逗号/冒号
        .replace(/[“”]/g, '"')
        .replace(/，(?=\s*["}\]])/g, ',')
        .replace(/：/g, ':');
}

/**
 * 返回 { ok, value, error }。
 * 依次尝试：去围栏 → 直接 parse → 取第一个平衡对象 parse → 轻修复后 parse。
 */
export function extractJson(text) {
    const cleaned = stripFence(text);
    const attempts = [];
    if (cleaned) attempts.push(cleaned);
    const balanced = balancedObject(cleaned);
    if (balanced && balanced !== cleaned) attempts.push(balanced);
    if (cleaned) attempts.push(lightRepair(balanced || cleaned));
    if (balanced) attempts.push(lightRepair(balanced));

    for (const candidate of uniq(attempts)) {
        if (!candidate) continue;
        try {
            const value = JSON.parse(candidate);
            if (value && typeof value === 'object') return { ok: true, value, error: null };
        } catch (e) {
            // 继续试下一个候选
        }
    }
    return { ok: false, value: null, error: `返回内容里找不到可解析的 JSON 对象（长度 ${cleaned.length}）` };
}

function shortId(prefix, seed) {
    let h = 2166136261 >>> 0;
    const s = String(seed);
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return `${prefix}_${h.toString(36)}`;
}

export function normalizeNpc(raw, index) {
    const name = String(raw?.name || raw?.NPC名字 || '').trim();
    if (!name) return null;
    const num = (v, fallback, min, max) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
    };
    const list = (v) => {
        if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean).slice(0, 8);
        if (typeof v === 'string') return v.split(/[；;、,，]/).map(s => s.trim()).filter(Boolean).slice(0, 8);
        return [];
    };
    return {
        id: shortId('npc', name + index),
        name,
        emotion: String(raw?.emotion || '').trim(),
        emotionLevel: num(raw?.emotionLevel ?? raw?.emotion_level, 50, 0, 100),
        attitude: String(raw?.attitude || '').trim(),
        attitudeLevel: num(raw?.attitudeLevel ?? raw?.attitude_level, 50, -100, 100),
        location: String(raw?.location || '').trim(),
        status: String(raw?.status || '').trim(),
        currentThought: String(raw?.currentThought ?? raw?.current_thought ?? '').trim(),
        shortTermGoal: String(raw?.shortTermGoal ?? raw?.short_term_goal ?? '').trim(),
        longTermGoal: String(raw?.longTermGoal ?? raw?.long_term_goal ?? '').trim(),
        currentTask: String(raw?.currentTask ?? raw?.current_task ?? '').trim(),
        commitments: list(raw?.commitments),
        debts: list(raw?.debts),
        secrets: list(raw?.secrets),
        health: String(raw?.health ?? '').trim(),
        fatigue: String(raw?.fatigue ?? '').trim(),
        standing: String(raw?.standing ?? '').trim(),
        autonomy: String(raw?.autonomy ?? raw?.自主意图 ?? '').trim(),
    };
}

export function normalizeRelation(raw) {
    const from = String(raw?.from ?? raw?.NPC_A ?? '').trim();
    const to = String(raw?.to ?? raw?.NPC_B ?? '').trim();
    if (!from || !to || from === to) return null;
    const n = Number(raw?.level ?? raw?.relationLevel ?? raw?.relation_level);
    return {
        from,
        to,
        valence: String(raw?.valence ?? raw?.关系性质 ?? '').trim(),
        level: Number.isFinite(n) ? Math.max(-100, Math.min(100, Math.round(n))) : 0,
        note: String(raw?.note ?? raw?.备注 ?? '').trim(),
    };
}

export function normalizeModule(raw, index, existingIds) {
    const title = String(raw?.title || '').trim();
    if (!title) return null;
    let id = String(raw?.id || '').trim();
    if (!id || existingIds.has(id)) {
        id = shortId('evt', title + index + Math.random());
    }
    const remaining = raw?.remainingTurns ?? raw?.remaining_turns;
    const n = Number(remaining);
    return {
        id,
        type: normalizeModuleTypeCn(raw?.type),
        title,
        perspective: String(raw?.perspective || '').trim(),
        occurredAt: String(raw?.occurred_at ?? raw?.occurredAt ?? '').trim(),
        detail: String(raw?.detail || '').trim(),
        independence: String(raw?.independence || '').trim(),
        impactLevel: normalizeImpact(raw?.impact_level ?? raw?.impactLevel, 'none'),
        progressEnabled: raw?.progressEnabled === true || raw?.progress_enabled === true,
        progress: clampProgress(raw?.progress),
        progressNote: String(raw?.progressNote ?? raw?.progress_note ?? '').trim(),
        currentLocation: String(raw?.current_location ?? raw?.currentLocation ?? '').trim(),
        currentState: String(raw?.current_state ?? raw?.currentState ?? '').trim(),
        nextTendency: String(raw?.next_tendency ?? raw?.nextTendency ?? '').trim(),
        dangerLevel: normalizeImpact(raw?.danger_level ?? raw?.dangerLevel, 'none'),
        linkedNpcIds: Array.isArray(raw?.linked_npc_ids)
            ? raw.linked_npc_ids.map(v => String(v).trim()).filter(Boolean)
            : (Array.isArray(raw?.linkedNpcIds) ? raw.linkedNpcIds.map(v => String(v).trim()).filter(Boolean) : []),
        origin: String(raw?.origin || '').trim(),
        initiatorNpcIds: Array.isArray(raw?.initiator_npc_ids)
            ? raw.initiator_npc_ids.map(v => String(v).trim()).filter(Boolean)
            : [],
        sourceGoal: String(raw?.source_goal ?? raw?.sourceGoal ?? '').trim(),
        sourceStake: String(raw?.source_stake ?? raw?.sourceStake ?? '').trim(),
        initiativeReason: String(raw?.initiative_reason ?? raw?.initiativeReason ?? '').trim(),
        parentEvent: String(raw?.parent_event ?? raw?.parentEvent ?? '').trim(),
        creationReason: String(raw?.creation_reason ?? raw?.creationReason ?? '').trim(),
        remainingTurns: Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n))) : 2,
        lifecycleState: 'ready',
        createdAtTurn: Number.isFinite(Number(raw?.createdAtTurn)) ? Number(raw.createdAtTurn) : -1,
    };
}

/**
 * 把一次生成的结果整形成 { worldClock, globalState, modules, npcs, relations, inject, reason }。
 * 缺字段就留空，不做猜测。
 */
export function shapeResult(value) {
    const out = {
        worldClock: String(value?.world_clock ?? value?.worldClock ?? '').trim(),
        globalState: {
            title: String(value?.global_state?.title ?? value?.globalState?.title ?? '').trim(),
            detail: String(value?.global_state?.detail ?? value?.globalState?.detail ?? '').trim(),
        },
        modules: [],
        npcs: [],
        relations: [],
        factionReputation: {},
        inject: { globalSummary: '', moduleSummaries: [] },
        reason: String(value?.reason || '').trim(),
        thought: String(value?.generation_thought ?? value?.generationThought ?? '').trim(),
        selectedIds: Array.isArray(value?.selected_ids) ? value.selected_ids.map(String) : [],
        retiredIds: Array.isArray(value?.retired_ids) ? value.retired_ids.map(String) : [],
    };

    const seen = new Set();
    if (Array.isArray(value?.modules)) {
        value.modules.forEach((m, i) => {
            const mod = normalizeModule(m, i, seen);
            if (mod) {
                seen.add(mod.id);
                out.modules.push(mod);
            }
        });
    }
    if (Array.isArray(value?.npcs)) {
        value.npcs.forEach((n, i) => {
            const npc = normalizeNpc(n, i);
            if (npc) out.npcs.push(npc);
        });
    }
    if (Array.isArray(value?.npc_relations ?? value?.npcRelations)) {
        const arr = value.npc_relations ?? value.npcRelations;
        arr.forEach(r => {
            const rel = normalizeRelation(r);
            if (rel) out.relations.push(rel);
        });
    }
    const fr = value?.faction_reputation ?? value?.factionReputation;
    if (fr && typeof fr === 'object' && !Array.isArray(fr)) {
        for (const [k, v] of Object.entries(fr)) {
            const n = Number(v);
            if (Number.isFinite(n)) out.factionReputation[String(k)] = Math.max(-100, Math.min(100, Math.round(n)));
        }
    }
    const inj = value?.inject_summary ?? value?.injectSummary;
    if (inj && typeof inj === 'object') {
        out.inject.globalSummary = String(inj.global_summary ?? inj.globalSummary ?? '').trim();
        const ms = inj.module_summaries ?? inj.moduleSummaries;
        if (Array.isArray(ms)) {
            out.inject.moduleSummaries = ms
                .map(m => ({
                    id: String(m?.id || '').trim(),
                    summary: String(m?.summary || '').trim(),
                }))
                .filter(m => m.id && m.summary);
        }
    }
    return out;
}
