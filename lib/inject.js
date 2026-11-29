/**
 * 注入层：把世界状态写成一段纯文本，挂到酒馆的扩展注入通道上。
 * 只用一个 key，所以永远只有一份注入，不会随轮次累积。
 */

import { effectiveImpact, isInjectable, sortForInject } from './engine.js';

export const INJECT_KEY = 'pw_ext_parallel_world';

const LIMITS = {
    npcCount: 12,
    injectTotal: 12000,
};

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

/* v0.4.8：注入了不再二次截断字段。生成时已按用户设的字数上下限约束过，
 * 这里再砍一刀等于白费功夫，还会让"设 200 字却只看到 80 字"。 */

const IMPACT_LABEL = { none: '无', low: '低', mid: '中', high: '高', critical: '最高' };

/* v0.4.8：注入只留"主模型写正文真的用得上的东西"。
 * 规则文字全部压到最短 —— 每轮都占额度，啰嗦一遍和说一遍效果一样。 */
function impactInstruction(mode) {
    if (mode === 'off') {
        return '【影响力】后台事件只作背景参考，不要求塞进主线。';
    }
    if (mode === 'normal') {
        return [
            '【影响力】',
            '低：只体现在环境、路人、气氛上。',
            '中：会自然影响主线，不必当轮炸开。',
            '高：这几轮内要体现出后果。',
        ].join('\n');
    }
    return [
        '【影响力｜强】',
        '低：小范围体现（环境、传闻、旁人反应）。',
        '中：后续自然影响主线，不必当轮引爆。',
        '高/最高：必须影响主线，该出场就出场，该有后果就有后果。',
        '等级要诚实：不为了好看全拔到最高，能自然发生的小事就写小。',
    ].join('\n');
}

const ANTI_OMNISCIENCE = [
    '【防全知】下面是"世界真的发生了的事"，不等于"角色知道的事"。',
    '角色只能表现为知道：亲见、亲耳听到、亲身经历、被人告明的；剩下只能模糊猜测（似乎、也许、听说）。',
    '不要用旁白替角色解释它不知道的事，不要写"她其实知道"。角色判断错了才合理。',
    '用户角色同样受此限制。事件碰不到就留在背景，不要硬塞进正文。',
].join('\n');

const ANTI_USER_CENTRIC = [
    '【防用户中心】没有用户角色，世界照常运转。',
    '允许出现与用户角色无关的人、事、势力；也允许坏消息、计划失败、没人来救场。',
    '不要因为方便就让所有角色都关心、围绕、等待用户角色。',
].join('\n');

/* 防 OOC 已从注入里移除（v0.4.8）。
 * 用户裁定：防 OOC 属于"生成世界时的思考步骤"，不是"喂给正文的东西"。
 * 主模型写正文时手上有角色卡全文和正文全文，本来就该知道两人什么关系，
 * 不需要我们再递给它一句"她对你 78 分"。留在这里只会让主模型把数字抄进变量更新块。 */

/* 健康/疲劳只在"不正常"时印一句。正常状态一个字都不印 ——
 * 印"健康：良好｜疲劳：轻微"只是占额度，主模型默认就当他健康。 */
function abnormalNote(n) {
    const out = [];
    const health = String(n.health ?? '').trim();
    if (health && !/^(正常|良好|健康|没事|无)$/.test(health)) out.push(`健康：${health}`);
    const fatigue = String(n.fatigue ?? '').trim();
    if (fatigue && !/^(无|没有|轻微|正常)$/.test(fatigue)) out.push(`疲劳：${fatigue}`);
    return out;
}

/* v0.4.8 注入的角色块。按用户裁定保留：位置、正在做什么、想法、短期目标、长期目标。
 * 移出注入：态度数值、情绪数值、地位、承诺、人情债、自主性 ——
 * 态度/情绪留着会被主模型抄进 MVU 变量更新块；承诺人情债会让它莫名其妙安排还债剧情。 */
function npcBlock(data) {
    const npcs = (data.npcs || []).slice().sort((a, b) => (Number(b.attitudeLevel) || 0) - (Number(a.attitudeLevel) || 0)).slice(0, LIMITS.npcCount);
    if (!npcs.length) return '';
    const lines = ['【后台角色档案｜主线互动时必须参考】'];
    for (const n of npcs) {
        const rows = [`- ${String(n.name ?? '').trim() || '（无名）'}`];
        const loc = String(n.location ?? '').trim();
        const task = String(n.currentTask ?? '').trim();
        const status = String(n.status ?? '').trim();
        const at = [loc, task || status].filter(Boolean).join('｜');
        if (at) rows.push(`  在哪／在做什么：${at}`);
        const note = abnormalNote(n);
        if (note.length) rows.push(`  ${note.join('｜')}`);
        const thought = String(n.currentThought ?? '').trim();
        if (thought) rows.push(`  心里在想：${thought}`);
        const shortGoal = String(n.shortTermGoal ?? '').trim();
        if (shortGoal) {
            const prog = n.progressEnabled ? `[${n.currentState || '进行中'} ${n.progress || 0}%]` : '';
            rows.push(`  近期打算：${shortGoal}${prog}`);
        }
        const longGoal = String(n.longTermGoal ?? '').trim();
        if (longGoal) rows.push(`  长远打算：${longGoal}`);
        lines.push(rows.join('\n'));
    }
    lines.push('（以上是他的安排和心思，是他自己的事；不要求正文这一轮就让他去办，也不要替他把安排说出口。）');
    return lines.join('\n');
}

function eventBlock(mods, level) {
    if (!mods.length) return '';
    const headMap = {
        low: '🟢🟢🟢【低影响后台事件｜放在最上方，影响力最低】',
        mid: '🟡🟡【中影响后台事件｜后续会自然影响主线】',
        high: '🔴🔴🔴【高/最高影响后台事件｜必须影响主线，优先级最高】',
    };
    const head = headMap[level] || headMap.low;
    const rows = mods.map((m, i) => {
        const lvl = IMPACT_LABEL[effectiveImpact(m)] || '无';
        const parts = [`【${i + 1}. ${m.title}】`];
        parts.push(`类型：${m.type}`);
        parts.push(`影响等级：${lvl}`);
        if (m.progressEnabled) parts.push(`动态进度：${m.progress || 0}%${m.progressNote ? `｜${m.progressNote}` : ''}`);
        if (m.currentLocation) parts.push(`位置：${m.currentLocation}`);
        // 只认事件自己的时间点。世界时间不再注入（v0.4.8）—— 它本来就是从正文抄的，印回去是重复。
        if (m.occurredAt) parts.push(`时间：${m.occurredAt}`);
        // 正文不二次截断：生成时已按用户设的字数上下限约束过，这里再砍一刀等于白费。
        parts.push(`事件内容：${m.detail || m.currentState || ''}`);
        if (m.currentState && m.detail) parts.push(`当前局面：${m.currentState}`);
        // 不注"下一步"：那是后台对未来的预测，印出来会让正文提前照着演，属于剧透。
        return parts.join('\n');
    });
    return `${head}\n${rows.join('\n\n')}`;
}

function diceBlock(data) {
    const dice = data?.dice?.last;
    if (!dice || !dice.active) return '';
    const lines = ['🎲🎲🎲【本轮强制骰子事件｜最高优先级｜必须立即进入主线】'];
    lines.push(`骰面：${dice.value}（难度：${dice.difficulty || 'normal'}）`);
    if (dice.title) lines.push(`事件：${dice.title}`);
    if (dice.detail) lines.push(`内容：${dice.detail}`);
    if (dice.consequence) lines.push(`后果：${dice.consequence}`);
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
    /* 只有事件、摘要、角色档案三样全空时才什么都不注入。
     * 原先漏了 npcs —— 一个"这轮没有事件但有角色在后台活动"的世界会被整段吞掉。 */
    const hasNpc = (data.npcs || []).some(n => String(n?.currentThought || n?.shortTermGoal || n?.location || '').trim());
    if (!mods.length && !data.globalState?.title && !hasNpc) return '';

    const parts = ['<parallel_world>'];
    parts.push('【平行世界注入执行规则】');
    parts.push('以下是用户角色看不见的地方，这个世界正在发生的事。它们是既定事实，不是建议。');
    parts.push('');
    parts.push(impactInstruction(cfg.impactMode));
    parts.push('');
    parts.push(ANTI_OMNISCIENCE);
    parts.push('');
    parts.push(ANTI_USER_CENTRIC);
    // v0.4.8：防 OOC 已移出注入，只留在生成世界的思考步骤里（用户裁定）。
    parts.push('');
    // v0.4.8：世界时间不再注入。它本来就是从正文抄来的，印回去是重复劳动。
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
        const block = eventBlock(buckets[level], level);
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
