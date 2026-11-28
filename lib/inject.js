/**
 * 注入层：把世界状态写成一段纯文本，挂到酒馆的扩展注入通道上。
 * 只用一个 key，所以永远只有一份注入，不会随轮次累积。
 */

import { effectiveImpact, isInjectable, looksLikeInventedCalendar, sortForInject } from './engine.js';

export const INJECT_KEY = 'pw_ext_parallel_world';

const LIMITS = {
    npcCount: 12,
    injectTotal: 12000,
};

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function clip(text, max) {
    const s = String(text ?? '').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, max)}…`;
}

const IMPACT_LABEL = { none: '无', low: '低', mid: '中', high: '高', critical: '最高' };

function impactInstruction(mode) {
    if (mode === 'off') {
        return [
            '【影响力说明】',
            '后台事件只作为世界背景参考。不要求把它们塞进主线，也不要求整段剧情围着它们转。',
        ].join('\n');
    }
    if (mode === 'normal') {
        return [
            '【影响力说明】',
            '低影响事件只在环境、路人、气氛上体现。',
            '中影响事件会自然影响主线，但不强求当轮就炸开。',
            '高影响事件应当在这几轮内体现它的后果。',
        ].join('\n');
    }
    return [
        '【影响力说明｜强】',
        '低影响事件只在小范围体现：环境、传闻、旁人的反应。',
        '中影响事件后续会自然影响主线，不必当轮引爆。',
        '高/最高影响事件必须影响主线，优先级最高；相关角色该出场就出场，该有后果就有后果。',
        '但等级要诚实：不是因为要好看就全拔到最高，能自然发生的小事就写成小的。',
    ].join('\n');
}

const ANTI_OMNISCIENCE = [
    '【防全知规则】',
    '1. 以下信息是"世界真实发生的事"，不等于"角色知道的事"。',
    '2. 只有角色亲眼所见、亲耳所闻、亲身经历、被他人告知，或合理推测到的事，角色才能表现为知道。',
    '3. 角色不能表现出它不可能知道的信息。需要"猜到"时，只能用模糊措辞（似乎、也许、听说）。',
    '4. 不要用旁白替角色解释它不知道的事；不要写"她其实知道"这类越权心理描写。',
    '5. 后台事件是背景，不是剧透；正文不要把它翻译成角色内心的顿悟。',
    '6. 某条事件如果角色永远碰不到，就让它留在背景里，不要硬塞。',
    '7. 角色对世界的判断可以是错的，这才合理。',
    '8. 用户角色同样受此限制，不得因为它"是玩家"就告知它后台真相。',
].join('\n');

const ANTI_USER_CENTRIC = [
    '【🌌 防用户中心化提醒】',
    '1. 这个世界不围着用户角色转：没有它，世界照常运转。',
    '2. 允许出现与用户角色完全无关的人、事、势力。',
    '3. 不要因为方便就安排所有角色都关心、围绕、等待用户角色。',
    '4. 不要自动把用户角色塑造成所有事件的中心或唯一变量。',
    '5. 允许坏消息发生，允许计划失败，允许没有人来救场。',
].join('\n');

function npcBlock(data) {
    const npcs = (data.npcs || []).slice().sort((a, b) => (Number(b.attitudeLevel) || 0) - (Number(a.attitudeLevel) || 0)).slice(0, LIMITS.npcCount);
    if (!npcs.length) return '';
    const lines = ['【NPC 角色档案摘要｜主线互动时必须参考】'];
    for (const n of npcs) {
        const goal = n.shortTermGoal
            ? `${n.shortTermGoal}${n.progressEnabled ? `[${n.currentState || '进行中'} ${n.progress || 0}%]` : ''}`
            : '';
        const bits = [
            n.name,
            n.location,
            n.health,
            n.fatigue,
            n.standing,
            n.currentThought,
            goal,
            n.longTermGoal,
            n.currentTask,
            Array.isArray(n.commitments) ? n.commitments.join('、') : n.commitments,
            Array.isArray(n.debts) ? n.debts.join('、') : n.debts,
            n.autonomy,
        ].map(v => String(v ?? '').trim()).filter(Boolean);
        lines.push(`- ${bits.join('｜')}`);
    }
    return lines.join('\n');
}

function eventBlock(mods, level, worldClock) {
    if (!mods.length) return '';
    const headMap = {
        low: '🟢🟢🟢【低影响后台事件｜放在最上方，影响力最低】',
        mid: '🟡🟡【中影响后台事件｜后续会自然影响主线】',
        high: '🔴🔴🔴【高/最高影响后台事件｜必须影响主线，优先级最高】',
    };
    const head = headMap[level] || headMap.low;
    // 旧存档里可能留着自编历法（第3日 / Day 3）。这种时间注入进正文会让主模型跟着编，直接丢掉。
    const safeClock = worldClock && !looksLikeInventedCalendar(worldClock) ? worldClock : '';
    const rows = mods.map((m, i) => {
        const lvl = IMPACT_LABEL[effectiveImpact(m)] || '无';
        const parts = [`【${i + 1}. ${m.title}】`];
        parts.push(`类型：${m.type}`);
        parts.push(`影响等级：${lvl}`);
        if (m.progressEnabled) parts.push(`动态进度：${m.progress || 0}%${m.progressNote ? `｜${m.progressNote}` : ''}`);
        if (m.currentLocation) parts.push(`位置：${m.currentLocation}`);
        // 事件自己的时间点优先；没有就退回世界时间
        const at = m.occurredAt && !looksLikeInventedCalendar(m.occurredAt) ? m.occurredAt : '';
        const when = at || safeClock;
        if (when) parts.push(`时间：${when}`);
        parts.push(`事件内容：${clip(m.detail || m.currentState, 600)}`);
        if (m.currentState && m.detail) parts.push(`当前局面：${clip(m.currentState, 200)}`);
        if (m.nextTendency) parts.push(`下一步：${clip(m.nextTendency, 200)}`);
        return parts.join('\n');
    });
    return `${head}\n${rows.join('\n\n')}`;
}

function diceBlock(data) {
    const dice = data?.dice?.last;
    if (!dice || !dice.active) return '';
    const lines = ['🎲🎲🎲【本轮强制骰子事件｜最高优先级｜必须立即进入主线】'];
    lines.push(`骰面：${dice.value}（难度：${dice.difficulty || 'normal'}）`);
    lines.push(`事件：${clip(dice.title || '', 120)}`);
    if (dice.detail) lines.push(`内容：${clip(dice.detail, 600)}`);
    if (dice.consequence) lines.push(`后果：${clip(dice.consequence, 300)}`);
    return lines.join('\n');
}

function splitByImpact(mods, cfg) {
    const sorted = sortForInject(mods.filter(isInjectable));
    const low = [];
    const mid = [];
    const high = [];
    for (const m of sorted) {
        const t = effectiveImpact(m);
        if (t === 'high' || t === 'critical') high.push(m);
        else if (t === 'mid') mid.push(m);
        else low.push(m);
    }
    // 名额：紧急的先进，剩下的按比例分给中/低
    const cap = Math.max(1, Number(cfg.maxInjectModules) || 8);
    const urgentCap = Math.min(Math.max(1, Number(cfg.maxUrgentEvents) || 3), cap);
    const urgent = high.slice(-urgentCap);
    const rest = Math.max(0, cap - urgent.length);
    const midTake = Math.ceil(rest * 0.58);
    const midOut = mid.slice(-midTake);
    const lowOut = low.slice(-(rest - midOut.length));
    return { low: lowOut, mid: midOut, high: urgent };
}

function headTail(text, max) {
    if (text.length <= max) return text;
    const headLen = Math.floor(max * 0.38);
    const tailLen = max - headLen;
    return `${text.slice(0, headLen)}\n\n…（中间省略 ${text.length - max} 字）…\n\n${text.slice(-tailLen)}`;
}

/** 生成注入纯文本（不写回酒馆），面板里可预览。 */
export function buildInjectText(cfg, data) {
    if (!data) return '';
    const mods = (data.modules || []).filter(isInjectable);
    if (!mods.length && !data.globalState?.title && !data.worldClock) return '';

    const parts = ['<parallel_world>'];
    parts.push('【平行世界注入执行规则】');
    parts.push('以下是用户角色看不见的地方，这个世界正在发生的事。它们是既定事实，不是建议。');
    parts.push('');
    parts.push(impactInstruction(cfg.impactMode));
    parts.push('');
    parts.push(ANTI_OMNISCIENCE);
    parts.push('');
    parts.push(ANTI_USER_CENTRIC);
    parts.push('');
    // 自编历法（第3日 / Day 3）不注入，否则主模型会跟着编一套正文里没有的时间体系
    if (data.worldClock && !looksLikeInventedCalendar(data.worldClock)) {
        parts.push(`【后台世界时间】${data.worldClock}`);
    }
    if (data.globalState?.title || data.globalState?.detail) {
        parts.push(`【世界整体后台摘要】${[data.globalState.title, data.globalState.detail].filter(Boolean).join('｜')}`);
    }
    const npc = npcBlock(data);
    if (npc) {
        parts.push('');
        parts.push(npc);
    }
    const dice = diceBlock(data);
    if (dice) {
        parts.push('');
        parts.push(dice);
    }
    const buckets = splitByImpact(mods, cfg);
    for (const level of ['low', 'mid', 'high']) {
        const block = eventBlock(buckets[level], level, data.worldClock);
        if (block) {
            parts.push('');
            parts.push(block);
        }
    }
    parts.push('</parallel_world>');
    return headTail(parts.join('\n'), LIMITS.injectTotal);
}

/** 把注入文本真正挂上去（或清空）。返回实际写进去的字符数。 */
export function applyInject(cfg, data) {
    const ctx = getContext();
    if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return 0;
    const text = buildInjectText(cfg, data);
    const types = ctx.extensionPromptTypes || globalThis.extension_prompt_types || {};
    const roles = ctx.extensionPromptRoles || globalThis.extension_prompt_roles || {};
    const position = Number(cfg.injectPosition) === 2
        ? (types.BEFORE_PROMPT ?? 2)
        : (types.IN_PROMPT ?? 0);
    const depth = Math.max(0, Number(cfg.injectDepth) || 0);
    const role = roles.SYSTEM ?? 0;
    // 7 个参数：key, value, position, depth, scan, role, filter
    ctx.setExtensionPrompt(INJECT_KEY, text, position, depth, false, role, null);
    return text.length;
}

export function clearInject() {
    const ctx = getContext();
    if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return;
    const types = ctx.extensionPromptTypes || globalThis.extension_prompt_types || {};
    ctx.setExtensionPrompt(INJECT_KEY, '', types.IN_PROMPT ?? 0, 0, false, 0, null);
}
