/**
 * 命运骰：不是给玩家掷着玩，而是强迫"世界出手一次"。
 * 到点就掷，掷出来的事件必须进主线，等级由骰面 + 难度决定。
 *
 * 状态统一放在 data.dice = { nextTurn, log, last }，和存档层保持一致。
 */

export const DIFFICULTY = {
    relaxed: { label: '宽松', threshold: 0.35, impact: 'high' },
    normal: { label: '正常', threshold: 0.5, impact: 'high' },
    hard: { label: '严苛', threshold: 0.7, impact: 'critical' },
    extreme: { label: '残酷', threshold: 0.9, impact: 'critical' },
};

function bucket(data) {
    if (!data.dice || typeof data.dice !== 'object') {
        data.dice = { nextTurn: 0, log: [], last: null };
    }
    if (!Array.isArray(data.dice.log)) data.dice.log = [];
    return data.dice;
}

function randInt(min, max) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return lo + Math.floor(Math.random() * (hi - lo + 1));
}

export function ensureSchedule(data, cfg) {
    const d = bucket(data);
    if (!Number.isFinite(Number(d.nextTurn)) || Number(d.nextTurn) <= 0) {
        d.nextTurn = (Number(data.turn) || 0) + randInt(cfg.dice.intervalMin, cfg.dice.intervalMax);
    }
    return d.nextTurn;
}

export function shouldRoll(data, cfg) {
    if (!cfg.dice.enabled) return false;
    const d = bucket(data);
    const turn = Number(data.turn) || 0;
    const next = Number(d.nextTurn) || 0;
    return next > 0 && turn >= next;
}

/** 掷一次：返回 { value, min, max, ratio, difficulty, impact, success }。 */
export function rollDie(cfg) {
    const min = Math.max(1, Number(cfg.dice.intervalMin) || 4);
    const max = Math.max(min, Number(cfg.dice.intervalMax) || 10);
    // 骰面就是"世界的态度"刻度：越大越激烈
    const value = randInt(min, max);
    const span = max - min;
    const ratio = span === 0 ? 1 : (value - min) / span;
    const conf = DIFFICULTY[cfg.dice.difficulty] || DIFFICULTY.normal;
    const success = ratio >= conf.threshold;
    return {
        value,
        min,
        max,
        ratio,
        difficulty: cfg.dice.difficulty,
        impact: success ? conf.impact : 'mid',
        success,
    };
}

export function recordRoll(data, cfg, roll, extra = {}) {
    const d = bucket(data);
    const entry = {
        at: new Date().toISOString(),
        turn: Number(data.turn) || 0,
        value: roll.value,
        difficulty: roll.difficulty,
        impact: roll.impact,
        success: roll.success,
        title: String(extra.title || '').slice(0, 120),
        summary: String(extra.summary || '').slice(0, 300),
    };
    d.log.push(entry);
    if (d.log.length > 30) d.log = d.log.slice(-30);
    d.last = {
        active: true,
        value: roll.value,
        min: roll.min,
        max: roll.max,
        difficulty: roll.difficulty,
        impact: roll.impact,
        success: roll.success,
        turn: entry.turn,
        title: '',
        detail: '',
        consequence: '',
    };
    reschedule(data, cfg);
    return entry;
}

export function reschedule(data, cfg) {
    const d = bucket(data);
    d.nextTurn = (Number(data.turn) || 0) + randInt(cfg.dice.intervalMin, cfg.dice.intervalMax);
    return d.nextTurn;
}

/** 骰子事件生成后，把正文补进 last，注入里就能显示。 */
export function fillDiceResult(data, { title, detail, consequence }) {
    const d = bucket(data);
    if (!d.last) return;
    d.last.title = String(title || '').slice(0, 120);
    d.last.detail = String(detail || '').slice(0, 800);
    d.last.consequence = String(consequence || '').slice(0, 400);
}

/** 下一轮开始时把骰子事件降级成普通事件，不再重复强制注入。 */
export function decayDice(data) {
    const d = bucket(data);
    if (d.last?.active) d.last.active = false;
}

export function buildDiceAddendum(roll, cfg) {
    const conf = DIFFICULTY[roll.difficulty] || DIFFICULTY.normal;
    const lines = [
        '',
        '【本轮额外要求：命运骰已触发】',
        `掷出的骰面是 ${roll.value}（范围 ${roll.min}~${roll.max}，难度「${conf.label}」）。`,
        roll.success
            ? `这次骰面够高，世界要出手：生成一个影响等级为 ${roll.impact} 的强制事件，它必须改变局势，并且必须能进入主线。`
            : '这次骰面不够高：生成一个影响等级为 mid 的事件，作为铺垫与伏笔，不要强行拔高成改变主线的大事。',
        '这个事件必须挂在具体的人身上：谁在推动、他的目标是什么、赌上了什么。不要写成天降意外。',
        '把它放进 modules 里，并在 inject_summary 里给出它的摘要。',
    ];
    return lines.join('\n');
}
