/**
 * 推演节奏：把「这个世界的一天里出了几件大事」真的记成账，超预算的自动降级。
 *
 * 用户原话（m11289）：
 *   "你把我这个身份弱化的没边了，事情一个个来，一天能出三四个事儿，什么都和我对着来，
 *    你不觉得这种推进很无聊吗？"
 * 现场是：同一天上午先办了三件事（催债、拿人、查办），紧接着又凭空刷出一场兵变
 * （中常侍矫诏调四十名羽林骑围别苑），而且这个人当时根本没有调兵的权力。
 *
 * 光在提示词里写"别太多"没用 —— 模型每轮都是新的一次生成，看不见上一轮数了几个。
 * 所以这里真的记账：data.pace = { day, high: [标题], critical: [标题] }，
 * 换天清零；超预算的新事件由 applyPaceBefore 降级，并如实写进 warnings（面板会显示）。
 *
 * 这一层是纯函数，不碰 DOM、不碰网络。
 */

import { impactRank, normalizeImpact } from './parse.js';
import { clampProgress } from './parse.js';

const RANK_HIGH = impactRank('high');
const RANK_CRITICAL = impactRank('critical');

/* 时刻词。world_clock 里「日/号」之后的部分一律不算进"哪一天"，
 * 这样「延熹二年正月初二上午」和「延熹二年正月初二 14:20」算同一天。 */
const TIME_RX = /(清晨|凌晨|早上|上午|中午|午后|下午|傍晚|黄昏|入夜|夜里|晚上|深夜|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时|\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*点(?:半|\d{1,2}\s*分?)?|\d{1,2}\s*时(?:半|\d{1,2}\s*分?)?)/;

/**
 * 从 world_clock 里取出"这是哪一天"。
 * 抽不出来就返回空串 —— 空串表示"不知道是哪天"，此时不重置、也不判超预算。
 */
export function dayKeyOf(clock) {
    const s = String(clock ?? '').replace(/\s+/g, '');
    if (!s) return '';
    const m = s.match(TIME_RX);
    const head = m && m.index > 0 ? s.slice(0, m.index) : s;
    const day = head.replace(/[，,、。;；:：]$/, '');
    // 「第 3 天 / 第 3 日 / 第 5 夜」这种序号也算一天（很多题材就这么写）。
    const ordinal = day.match(/^第\s*([0-9一二三四五六七八九十百千]+)\s*([天日夜])/);
    if (ordinal) return '第' + ordinal[1] + ordinal[2];
    // 其余必须真的带日期信号，否则当「不知道是哪天」——交给按轮次兜底。
    if (/[年月日号]|历|纪元/.test(day)) return day;
    return '';
}

function emptyPace() {
    return { day: '', high: [], critical: [], turnMark: 0 };
}

export function ensurePace(data) {
    if (!data || typeof data !== 'object') return emptyPace();
    if (!data.pace || typeof data.pace !== 'object' || Array.isArray(data.pace)) {
        data.pace = emptyPace();
    }
    if (!Array.isArray(data.pace.high)) data.pace.high = [];
    if (!Array.isArray(data.pace.critical)) data.pace.critical = [];
    if (typeof data.pace.day !== 'string') data.pace.day = '';
    if (!Number.isFinite(Number(data.pace.turnMark))) data.pace.turnMark = Number(data?.turn) || 0;
    return data.pace;
}

/**
 * 换天就清账。
 * 「未明确」/抽不出日期时不重置 —— 否则每轮都当成新的一天，账就废了。
 */
export function rollDay(data, clock, fallbackTurns = 10) {
    const pace = ensurePace(data);
    const day = dayKeyOf(clock);
    // 有历法：按世界日清账。
    if (day && day !== '未明确') {
        if (pace.day !== day) {
            pace.day = day;
            pace.high = [];
            pace.critical = [];
            pace.turnMark = Number(data?.turn) || 0;
        }
        return pace;
    }
    // 没历法（轻小说、同人、日常题材常见）：按轮次兜底，每 N 轮清一次。
    // 不然账永远不清，第 100 轮还在用第 1 轮占掉的额度。
    const span = Number(fallbackTurns) || 0;
    if (span <= 0) return pace;
    const nowTurn = Number(data?.turn) || 0;
    const mark = Number(pace.turnMark);
    if (!Number.isFinite(mark)) { pace.turnMark = nowTurn; return pace; }
    if (nowTurn - mark >= span) {
        pace.day = '';
        pace.high = [];
        pace.critical = [];
        pace.turnMark = nowTurn;
    }
    return pace;
}

/* 一条事件的"实际份量"：进度满了就算极高（和 engine.effectiveImpact 同一口径）。 */
function rankOf(mod) {
    const base = impactRank(normalizeImpact(mod?.impactLevel, 'none'));
    if (clampProgress(mod?.progress) >= 100) return RANK_CRITICAL;
    return base;
}

function label(mod) {
    return String(mod?.title || mod?.id || '未命名事件');
}

/**
 * 生成前先过一遍预算：同一天里新冒出来的大事不能无限刷。
 * 只动"这一轮新出现的、或者影响等级比存档里更高的"事件 —— 已有事件按原等级推进不重复扣账。
 *
 * 返回 warnings（会被 applyResult 一并返回，面板上能看到"降级了、为什么"）。
 */
export function applyPaceBefore(shaped, data, cfg) {
    const warnings = [];
    if (cfg?.paceGuard === false) return warnings;
    if (!shaped || !Array.isArray(shaped.modules)) return warnings;

    const pace = rollDay(data, shaped.worldClock || data?.worldClock, cfg?.paceFallbackTurns);
    const highBudget = Math.max(0, Number(cfg?.paceHighPerDay) || 0);
    const critBudget = Math.max(0, Number(cfg?.paceCriticalPerDay) || 0);

    const known = new Map();
    for (const m of data?.modules || []) known.set(String(m.id), m);

    /* 高影响额度是「high + critical 合起来算」，极高另有一道上限。
     * 这一点很重要：用户当时是同一天先办了三件大事（都算高影响），紧接着又刷出一场兵变。
     * 如果极高不占高影响的额度，那场兵变就会被放行 —— 正好就是他抱怨的那一幕。 */
    let crit = pace.critical.length;
    let used = pace.high.length + pace.critical.length;

    for (const mod of shaped.modules) {
        if (!mod) continue;
        const prev = known.get(String(mod.id));
        const rank = rankOf(mod);
        if (rank < RANK_HIGH) continue;
        // 已经存在、且等级没有提高 → 算"同一件事继续发展"，不再扣预算
        if (prev && rankOf(prev) >= rank) continue;

        let asCritical = rank >= RANK_CRITICAL;
        if (asCritical && critBudget > 0 && crit >= critBudget) {
            mod.impactLevel = 'high';
            asCritical = false;
            warnings.push(`「${label(mod)}」想定成极高影响，但今天（${pace.day || '这一天'}）已经记了 ${crit} 起极高；已降为 high`);
        }
        if (highBudget > 0 && used >= highBudget) {
            mod.impactLevel = 'mid';
            warnings.push(`「${label(mod)}」超出今天（${pace.day || '这一天'}）高影响与极高合计 ${highBudget} 起的额度，已降为 mid（要出大事就留到下一轮或下一天）`);
            continue;
        }
        used += 1;
        if (asCritical) crit += 1;
    }
    return warnings;
}

/** 把这一轮真正确认下来的大事记进账，下一轮提示词里就能看到"今天已经几起了"。 */
export function commitPace(data, touched) {
    const pace = ensurePace(data);
    const push = (list, name) => { if (name && list.indexOf(name) < 0) list.push(name); };
    for (const mod of touched || []) {
        if (!mod) continue;
        const rank = rankOf(mod);
        if (rank >= RANK_CRITICAL) push(pace.critical, label(mod));
        else if (rank >= RANK_HIGH) push(pace.high, label(mod));
    }
    // 账本不无限长
    if (pace.high.length > 24) pace.high = pace.high.slice(-24);
    if (pace.critical.length > 12) pace.critical = pace.critical.slice(-12);
    return pace;
}

/**
 * 给提示词用的"今天的节奏账"。
 * 这一段是给模型看的事实（今天已经发生了多少件大事、上限是多少），不是空话，
 * 比单纯叮嘱"别太多"更容易被遵守。
 */
export function paceBriefing(cfg, data) {
    if (cfg?.paceGuard === false) return '';
    const pace = ensurePace(data);
    const highBudget = Math.max(0, Number(cfg?.paceHighPerDay) || 0);
    const critBudget = Math.max(0, Number(cfg?.paceCriticalPerDay) || 0);
    if (highBudget <= 0 && critBudget <= 0) return '';

    const day = pace.day || '';
    const high = pace.high.length + pace.critical.length;
    const crit = pace.critical.length;
    const capHigh = highBudget > 0 ? `${highBudget} 起（含极高）` : '不限';
    const capCrit = critBudget > 0 ? `${critBudget} 起` : '不限';

    const lines = [];
    lines.push(`- 今天（${day || '这一天'}）已经记下的：高影响 ${high} 起（含极高 ${crit} 起）；今天的上限：高影响与极高合计 ${capHigh}、其中极高 ${capCrit}。`);
    if ((highBudget > 0 && high >= highBudget) || (critBudget > 0 && crit >= critBudget)) {
        lines.push('- 今天的额度已经用掉了：这一轮不要再出新的大事、也不要再升高已有事件的等级。只写小事、日常、余波、善后，或者让已有事件往回收。');
    } else if (crit || high) {
        lines.push('- 还有额度，但也别着急用：大事之后应该有一段消化的时间，先写余波和人的反应。');
    } else {
        lines.push('- 今天一件大事都还没出，这不代表必须出事 —— 平常的一天是完全合格的输出。');
    }
    return lines.join('\n');
}