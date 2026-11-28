/**
 * 提示词层：把角色、最近对话、当前世界状态拼成一次生成用的输入。
 * 只用酒馆公开的聊天数据和角色卡基础字段，不读预设 —— 这样换预设也不会变样。
 */

import { effectiveImpact, isInjectable, missingSlotCount, sortForInject } from './engine.js';

const LIMITS = {
    charDesc: 700,
    charPersona: 300,
    perMessage: 320,
    historyTotal: 2600,
    moduleDetail: 260,
    npcLine: 200,
};

function clip(text, max) {
    const s = String(text ?? '').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, max)}…`;
}

function stripHtml(text) {
    return String(text ?? '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[a-zA-Z][^>]*>/g, '')
        .replace(/\r/g, '');
}

/**
 * 去掉预设里那些"只给模型看、不该进历史"的标签块。
 * 配置里是 {start:'<fox_tip>', end:'</fox_tip>'} 这种成对描述；
 * 为了容错，也接受纯标签名（自动补尖括号）。
 */
export function stripExclusionTags(text, tags) {
    let s = String(text ?? '');
    for (const item of tags || []) {
        const start = String((typeof item === 'string' ? item : item?.start) || '').trim();
        if (!start) continue;
        const esc = start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        let end = String((typeof item === 'string' ? '' : item?.end) || '').trim();
        if (!end) {
            // 只给了开标签（如 "<fox_selc>"）时，自动补出对应的闭标签
            const name = start.match(/^<\s*([a-zA-Z0-9_:.-]+)/);
            if (name) end = `</${name[1]}>`;
        }
        if (end) {
            const escEnd = end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            s = s.replace(new RegExp(`${esc}[\\s\\S]*?${escEnd}`, 'gi'), '');
        }
        // 没有闭合标签时，把从这个标签到下一个标签之前的整段都去掉
        s = s.replace(new RegExp(`${esc}[\\s\\S]*?(?=<[a-zA-Z]|<\\/|$)`, 'gi'), '');
    }
    return s;
}

export function currentCharacter(ctx) {
    const list = ctx?.characters || [];
    const id = ctx?.characterId;
    const ch = Array.isArray(list) && id != null ? list[id] : null;
    if (!ch) return { name: (ctx?.name2 || '角色').toString(), description: '', personality: '', scenario: '' };
    return {
        name: String(ch.name || ctx?.name2 || '角色'),
        description: String(ch.description || ''),
        personality: String(ch.personality || ''),
        scenario: String(ch.scenario || ''),
    };
}

function historyDigest(ctx, cfg) {
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const limit = Math.max(2, Number(cfg.chatHistoryLimit) || 10);
    const tags = cfg.exclusionTags || [];
    const take = chat.slice(-limit);
    const lines = [];
    let used = 0;
    for (const msg of take) {
        const who = msg?.is_user ? '用户' : (msg?.name || '角色');
        let body = stripHtml(stripExclusionTags(msg?.mes ?? '', tags));
        // 去掉酒馆的隐藏指令块与状态栏，避免把格式化垃圾塞进上下文
        body = body.replace(/```[\s\S]*?```/g, '[代码块省略]').trim();
        if (!body) continue;
        const clipped = clip(body.replace(/\s+/g, ' '), LIMITS.perMessage);
        if (used + clipped.length > LIMITS.historyTotal) break;
        used += clipped.length;
        lines.push(`${who}：${clipped}`);
    }
    return lines.join('\n');
}

function stateDigest(data) {
    const parts = [];
    if (data.worldClock) parts.push(`当前世界时间：${data.worldClock}`);
    if (data.globalState?.title) parts.push(`世界总状态：${data.globalState.title}`);
    if (data.globalState?.detail) parts.push(`总状态细节：${clip(data.globalState.detail, 400)}`);

    const mods = sortForInject((data.modules || []).filter(isInjectable));
    if (mods.length) {
        const rows = mods.map((m, i) => {
            const lvl = effectiveImpact(m);
            const head = `${i + 1}. [${m.id}] ${m.title}（${m.type}／${lvl}）`;
            const bits = [
                m.occurredAt ? `时间：${clip(m.occurredAt, 60)}` : '',
                m.currentLocation ? `地点：${clip(m.currentLocation, 60)}` : '',
                m.currentState ? `现状：${clip(m.currentState, LIMITS.moduleDetail)}` : '',
                m.progressEnabled || m.progress ? `进度：${m.progress}%${m.progressNote ? `（${m.progressNote}）` : ''}` : '',
                m.nextTendency ? `下一步：${clip(m.nextTendency, 160)}` : '',
                Number(m.remainingTurns) ? `还能持续约 ${m.remainingTurns} 轮` : '',
            ].filter(Boolean);
            return `${head}\n   ${bits.join('｜')}`;
        });
        parts.push(`【正在进行的事件】\n${rows.join('\n')}`);
    }

    const npcs = (data.npcs || []).slice(0, 24);
    if (npcs.length) {
        const rows = npcs.map(n => {
            const bits = [
                n.location, n.status, n.emotion,
                n.currentThought ? `想法：${clip(n.currentThought, 80)}` : '',
                n.shortTermGoal ? `短期：${clip(n.shortTermGoal, 80)}` : '',
            ].filter(Boolean);
            return `- ${n.name}｜${bits.join('｜')}`;
        });
        parts.push(`【已知角色档案】\n${rows.join('\n')}`);
    }

    const rels = (data.npcRelations || []).slice(-16);
    if (rels.length) {
        parts.push(`【角色关系】\n${rels.map(r => `- ${r.from} → ${r.to}｜${r.valence || ''}（${r.level}）${r.note ? clip(r.note, 60) : ''}`).join('\n')}`);
    }
    return parts.join('\n\n');
}

const JSON_SPEC = `只输出一个 JSON 对象，不要输出任何解释、不要用 markdown 代码块包裹。结构：

{
  "world_clock": "世界当前时间，例如 第3日 傍晚",
  "global_state": { "title": "世界整体局面，一句话", "detail": "两三句细节" },
  "modules": [
    {
      "id": "已有事件沿用原 id；新事件填 new-1、new-2",
      "type": "npc | relationship | faction | location | event | rumor | danger | daily | other",
      "title": "事件标题，短",
      "perspective": "从谁的视角发生",
      "occurred_at": "这件事发生在什么时候，带上具体时刻，例如 第3日 傍晚/深夜",
      "detail": "事件内容，必须写清四件事：什么时候、在什么地方、谁参与、发生了什么以及为什么",
      "independence": "该事件与用户角色的关系（可以是无关）",
      "impact_level": "none | low | mid | high | critical",
      "progress_enabled": true,
      "progress": 0,
      "progress_note": "进度说明",
      "current_location": "地点，写具体场所，例如 东市集三层茶楼",
      "current_state": "当前局面",
      "next_tendency": "接下来会怎么发展",
      "danger_level": "none | low | mid | high | critical",
      "linked_npc_ids": [],
      "initiator_npc_ids": [],
      "source_goal": "推动这件事的角色目标",
      "source_stake": "他在乎什么，输了会失去什么",
      "initiative_reason": "为什么这个角色现在要动手",
      "remaining_turns": 2
    }
  ],
  "npcs": [
    {
      "name": "名字", "emotion": "情绪", "emotion_level": 50,
      "attitude": "对用户角色的态度词", "attitude_level": 50,
      "location": "位置", "status": "状态",
      "current_thought": "此刻在想什么",
      "short_term_goal": "短期目标", "long_term_goal": "长期目标",
      "commitments": [], "debts": [], "secrets": [],
      "health": "健康", "fatigue": "疲劳", "standing": "地位"
    }
  ],
  "npc_relations": [ { "from": "A", "to": "B", "valence": "关系性质", "level": 0, "note": "备注" } ],
  "faction_reputation": { "阵营名": 0 },
  "inject_summary": {
    "global_summary": "给主模型看的整体后台摘要",
    "module_summaries": [ { "id": "事件 id", "summary": "给主模型看的一两句话" } ]
  },
  "reason": "这一轮的总体判断"
}`;

function rulesText(cfg, slots) {
    const lines = [];
    lines.push('你是一个后台世界模拟器，负责让世界在用户角色看不见的地方继续运转。');
    lines.push('');
    lines.push('硬规则：');
    lines.push('1. 你不在前台演对话，只更新后台世界。不要写用户角色说的话、不要替用户角色做决定。');
    lines.push('2. 事件必须有自己的因果，角色有自己的目标、顾虑和得失。不要为了让用户角色成为主角而安排一切。');
    lines.push('3. 允许发生与用户角色完全无关的事：别的势力在做什么、远方在打仗、有人在谈生意。');
    lines.push('4. 允许坏消息：计划失败、关系破裂、有人死去、局面恶化。不要自动往好的方向发展。');
    lines.push('5. 时间要往前走：新事件要有起因；旧事件要么推进、要么收尾，不要原地不动。');
    lines.push('6. 低影响事件只在小范围发生；高影响事件才会真的改变主线。等级要诚实，不要全是 high。');
    lines.push('7. 角色档案要跟着事件更新，只写从事件里推得出来的变化。');

    lines.push('');
    lines.push('本次任务：');
    if (slots > 0) lines.push(`- 新增 ${slots} 个全新事件（id 用 new-1、new-2 …），同时更新已有事件的推进。`);
    else lines.push('- 不新增事件，只推进已有事件。');
    const advance = Number(cfg.advanceCount) || 0;
    if (advance > 0) {
        lines.push(`- 这一轮最多推进 ${advance} 条已有事件（挑最该动的那几条），其余的下一轮再说。`);
    } else {
        lines.push('- 已有的每个事件都要么推进、要么收尾，不要留下没变化的事件。');
    }
    lines.push(`- 事件总数不要超过 ${cfg.moduleCount} 个在进行中；旧的该收尾就收尾。`);

    // 「事件」和「角色」是两套写法，分开给要求，避免用户搞不清某个设置管谁
    lines.push('');
    lines.push('【事件怎么写】');
    lines.push(`- 每个事件的 detail 长度控制在 ${cfg.eventWordMin}~${cfg.eventWordMax} 字。`);
    lines.push('- detail 里必须交代清楚：什么时候、在什么地方、谁参与、发生了什么、为什么会发生。');
    lines.push('- occurred_at 单独填一个时间点（例如 第3日 傍晚），current_location 填具体场所，不要只写"城里"。');
    if (cfg.eventGuide) {
        lines.push('- 额外要求：');
        lines.push(clip(cfg.eventGuide, 1200));
    }

    lines.push('');
    lines.push('【角色怎么写】');
    const npcMax = Number(cfg.npcUpdateCount) || 0;
    if (npcMax > 0) {
        lines.push(`- 这一轮最多更新 ${npcMax} 个角色档案，优先更新本轮事件里真正牵涉到的角色。`);
    }
    lines.push(`- 角色档案每个字段控制在 ${cfg.npcFieldMax} 字以内，写具体的动作和心思，不要写空话。`);
    lines.push('- 角色有自己的目标与得失，不要围着用户角色转。');
    if (cfg.npcGuide) {
        lines.push('- 额外要求：');
        lines.push(clip(cfg.npcGuide, 1200));
    }

    if (cfg.userGuide) {
        lines.push('');
        lines.push('额外要求（用户设置，事件和角色都适用）：');
        lines.push(clip(cfg.userGuide, 1200));
    }
    if (cfg.think.enabled) {
        const mods = (cfg.think.modules || []).filter(m => m.enabled);
        if (mods.length) {
            lines.push('');
            lines.push('生成前先按下列思考要求自查（不要把思考过程写进输出）：');
            mods.forEach((m, i) => lines.push(`${i + 1}. 【${m.title}】${clip(m.text, 400)}`));
        }
    }
    return lines.join('\n');
}

/**
 * 生成一次世界推进用的输入。
 * 返回 { systemPrompt, prompt }；两者都只包含纯文本，不依赖任何预设变量。
 */
export function buildAdvancePrompt(cfg, data, ctx, options = {}) {
    const char = currentCharacter(ctx);
    const slots = options.slots != null ? options.slots : missingSlotCount(data, cfg);

    const sys = [rulesText(cfg, slots), '', '输出格式要求：', JSON_SPEC].join('\n');

    const body = [];
    body.push(`【当前角色卡】`);
    body.push(`名字：${char.name}`);
    if (char.description) body.push(`设定：${clip(char.description, LIMITS.charDesc)}`);
    if (char.personality) body.push(`性格：${clip(char.personality, LIMITS.charPersona)}`);
    if (char.scenario) body.push(`初始情境：${clip(char.scenario, LIMITS.charPersona)}`);

    const hist = historyDigest(ctx, cfg);
    if (hist) {
        body.push('');
        body.push(`【最近的对话（只是背景，不要复述）】`);
        body.push(hist);
    }

    const state = stateDigest(data);
    if (state) {
        body.push('');
        body.push(`【世界当前状态】`);
        body.push(state);
    }

    body.push('');
    body.push(`【本轮任务】`);
    if (slots > 0) {
        body.push(`新增 ${slots} 个全新事件（id 用 new-1、new-2 …），同时推进已有事件的进度。`);
    } else {
        body.push('不新增事件，只推进已有事件。');
    }
    body.push('按系统提示里的格式输出 JSON。');

    return { systemPrompt: sys, prompt: body.join('\n') };
}

/** 推进单个事件（用户在面板里点"推进"时用）。 */
export function buildSinglePrompt(cfg, data, ctx, moduleId) {
    const mod = (data.modules || []).find(m => String(m.id) === String(moduleId));
    const base = buildAdvancePrompt(cfg, data, ctx, { slots: 0 });
    if (!mod) return base;
    const extra = [
        '',
        `【本次只推进这一个事件】`,
        `id：${mod.id}`,
        `标题：${mod.title}`,
        mod.occurredAt ? `发生时间：${clip(mod.occurredAt, 80)}` : '',
        mod.currentLocation ? `地点：${clip(mod.currentLocation, 80)}` : '',
        `现状：${clip(mod.currentState || mod.detail, 400)}`,
        `下一步倾向：${clip(mod.nextTendency || '未设定', 200)}`,
        '',
        '只允许改动这个事件（id 必须原样返回）；modules 数组里只放它。其他事件保持不动。',
    ].filter(Boolean).join('\n');
    return { systemPrompt: base.systemPrompt, prompt: `${base.prompt}\n${extra}` };
}
