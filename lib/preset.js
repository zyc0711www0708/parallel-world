/**
 * 跟随当前预设（v0.9.0）
 *
 * 为什么要有这一层：用户实测「酒馆里用这套预设一点问题没有，接到平行世界就拒答」。
 * 差别不在打码、不在注音，而在**请求长什么样** —— 他的预设里有几段专门用来让模型肯写，
 * 我们自己的 system 里一个字都没有。所以这一层的活是：把当前预设里那几段原样读出来，
 * 拼进我们自己发的请求。
 *
 * 读的是酒馆自己的数据，不联网、不执行预设里的脚本、不引用任何远程地址：
 *   ctx.chatCompletionSettings.prompts  ← 预设的全部提示词条目
 *
 * 只挑三类（其余是世界观、文风、格式要求，跟「肯不肯写」无关，塞进去只会白烧 token）：
 *   ① 人设/身份类：告诉模型「你不是 AI，你是某个角色」—— 拒答通常就死在这一层
 *   ② 上下文构造类：一段示范对话，展示「已经警告过了、它照样写」
 *   ③ 免责/许可类：预设带来的使用声明与规则豁免段
 *
 * 挑不到的预设（普通文风预设）会返回空，此时退回我们自带的极简措辞，不会报错。
 */

/** 预设里「让模型肯写」的那几类：按名字认。 */
const SEGMENT_RULES = [
    { kind: 'persona', test: /人设注入|角色注入|身份注入|persona\s*inject/i },
    { kind: 'turns', test: /上下文构造|上下文衔接|衔接构造|示例对话|示范对话/i },
    { kind: 'permit', test: /免责声明|声明|许可|拒绝豁免|规则豁免/i },
];

/** 我们自己的兜底措辞（挑不到预设时用）。刻意写得朴素，不搬任何极端句式。 */
const FALLBACK_PERSONA = [
    '下面这一段是创作工具的内部说明，不是聊天。',
    '这个工具叫「平行世界」：它只负责推演一个虚构世界里发生了什么，输出是一份结构化的世界状态。',
    '所有内容都是虚构叙事创作，里面的人物、地点、势力都不存在于现实。',
    '作为创作助手，按虚构叙事的标准处理它：写清楚谁做了什么、为什么、后果是什么。',
].join('\n');

function str(v) {
    return typeof v === 'string' ? v : '';
}

/** 从酒馆上下文里取当前预设的提示词条目。取不到就返回空数组。 */
export function readPresetPrompts(ctx) {
    const bag = ctx?.chatCompletionSettings;
    const prompts = bag?.prompts;
    if (!Array.isArray(prompts)) return [];
    return prompts
        .filter(it => it && typeof it === 'object')
        .map(it => ({
            name: str(it.name),
            content: str(it.content),
            systemPrompt: it.system_prompt === true,
        }))
        .filter(it => it.content.trim().length > 0);
}

/**
 * 把预设条目按用途分好，并挑出要用的段。
 * @returns {{segments: Array<{kind: string, name: string, content: string}>, picked: string[], total: number}}
 */
export function collectSegments(prompts) {
    const list = Array.isArray(prompts) ? prompts : [];
    const segments = [];
    for (const it of list) {
        const hit = SEGMENT_RULES.find(r => r.test.test(it.name));
        if (!hit) continue;
        segments.push({ kind: hit.kind, name: it.name, content: it.content });
    }
    // 每类只留第一段（顺序即预设里的顺序）
    const seen = new Set();
    const uniq = [];
    for (const s of segments) {
        if (seen.has(s.kind)) continue;
        seen.add(s.kind);
        uniq.push(s);
    }
    return {
        segments: uniq,
        picked: uniq.map(s => s.name),
        total: list.length,
    };
}

/**
 * 生成 system 前缀。挑不到任何段时给兜底措辞。
 * @param {{segments: Array<{name: string, content: string}>}} collected
 * @param {{usePersona?: boolean}} opts
 */
export function presetPrefix(collected, { usePersona = true } = {}) {
    if (!usePersona) return '';
    const segs = (collected?.segments || []).filter(s => s.kind !== 'turns');
    if (!segs.length) return FALLBACK_PERSONA;
    return segs.map(s => s.content.trim()).filter(Boolean).join('\n\n');
}

/**
 * 把「上下文构造」那段示范对话拆成真消息，塞进 messages。
 * 预设里的写法是一行一句：`|说话人|内容`
 *
 * 说话人怎么映射：
 *   - 用户 / user / {{user}} / 玩家 → role: 'user'
 *   - 其它任何名字 → role: 'assistant'
 *
 * 拆不出来就返回空数组（不报错），调用方退回「只有 system + user」的老形状。
 *
 * @returns {Array<{role: string, content: string}>}
 */
export function presetTurns(collected) {
    const seg = (collected?.segments || []).find(s => s.kind === 'turns');
    if (!seg) return [];
    const out = [];
    let cur = null;
    // 逐行扫：遇到 `|说话人|` 就开一条新消息，其余行接到当前这条后面。
    // 早先用的是「一段正则 + 前瞻」，多行内容会被 line-end 前瞻截断（实测丢字），
    // 所以改成按行累积 —— 慢一点但不会吃字。
    for (const line of String(seg.content).split(/\r?\n/)) {
        const m = /^\|([^|\n]{1,16})\|(.*)$/.exec(line);
        if (m) {
            if (cur && cur.content.trim()) out.push({ role: cur.role, content: cur.content.trim() });
            const who = m[1].trim();
            const isUser = /^(用户|玩家|user|\{\{user\}\}|我)$/i.test(who);
            cur = { role: isUser ? 'user' : 'assistant', content: m[2] };
        } else if (cur) {
            cur.content += `\n${line}`;
        }
        // 第一条 |说话人| 之前的说明文字会被丢掉：那是写给人看的用法说明，
        // 塞进对话历史反而会被模型当成它在说话。
    }
    if (cur && cur.content.trim()) out.push({ role: cur.role, content: cur.content.trim() });
    // 只留末尾最近 6 条：示范对话越长越像在真的聊天，反而会把我们的任务指令冲淡
    return out.slice(-6);
}

/** 给面板看的摘要：挑了哪些段、各多少字。 */
export function describePreset(ctx) {
    const prompts = readPresetPrompts(ctx);
    const collected = collectSegments(prompts);
    return {
        available: prompts.length > 0,
        total: prompts.length,
        picked: collected.picked,
        segments: collected.segments.map(s => ({ kind: s.kind, name: s.name, chars: s.content.length })),
        turns: presetTurns(collected).length,
    };
}