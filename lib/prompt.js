/**
 * 提示词层：把角色、最近对话、当前世界状态拼成一次生成用的输入。
 * 只用酒馆公开的聊天数据和角色卡基础字段，不读预设 —— 这样换预设也不会变样。
 */

import { effectiveImpact, isInjectable, looksLikeInventedCalendar, missingSlotCount, sortForInject } from './engine.js';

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

/* 正文里常见的中文时间词。只认"一天之内"的说法，因为这类词才是模型该照抄的锚点。 */
const TIME_WORDS = [
    '天刚亮', '天还没亮', '破晓', '黎明', '清晨', '早晨', '早上', '上午', '晌午', '中午', '正午',
    '午后', '下午', '黄昏', '傍晚', '日落', '入夜', '夜里', '夜间', '深夜', '半夜', '三更', '凌晨',
];

/* 中文没有空格，直接拿"2~4 个汉字 + 地名后缀"去正则匹配会粘上前后的动词和虚词
 * （"那我们去明德堂看看" 会被抽成 "们去明德堂"）。所以改成：先定位后缀词，
 * 再从后缀往前吃连续汉字，一碰到虚词/动词就停 —— 停下来的那一段才是地名。 */
const PLACE_SUFFIXES = [
    '码头', '渡口', '驿站', '书院', '茶楼', '酒馆',
    '城', '镇', '村', '府', '郡', '州', '县', '楼', '阁', '殿', '堂', '寺', '观', '庙',
    '宫', '院', '铺', '店', '栈', '坊', '街', '巷', '市', '集', '门', '关', '渡', '桥',
];
/* 出现在地名前面就该截断的字：虚词、代词、常见动词、标点。
 * 宁可截短，也不要粘成"们去明德堂""，城"这种怪词。 */
const PLACE_STOP_CHARS = new Set(
    ('的了着过是在有和就都也很不没我你他她它们这那什么去来到把被给让向从对为以及等还又再只呢吗吧啊与或但而且所以如果因为虽然然后已经正将要会能可'
        + '进出入回走站坐看听说望见找等推拉开关前往经过穿过绕过'
        + '座条个间片处所些几每各步声阵群次遍点样种类只双对副张块根支把颗粒'
        + '，。！？；：、…—～·「」『』（）《》【】〈〉“”‘’ \t\r\n').split(''),
);

function extractPlaces(body) {
    const out = [];
    // 长后缀优先（"渡口" 要压过 "渡"），否则 "城南渡口" 会被切成 "城南渡" 丢掉"口"
    const suffixes = [...PLACE_SUFFIXES].sort((a, b) => b.length - a.length);
    const covered = new Set();
    for (const suffix of suffixes) {
        let from = 0;
        for (;;) {
            const idx = body.indexOf(suffix, from);
            if (idx < 0) break;
            from = idx + 1;
            if (covered.has(idx + suffix.length - 1)) continue;
            // 从后缀往前最多吃 6 个字（"东市集三层茶楼" 要完整），遇到虚词/标点就停
            let start = idx;
            while (start > 0 && idx - start < 6 && !PLACE_STOP_CHARS.has(body[start - 1])) {
                start--;
            }
            const name = body.slice(start, idx + suffix.length);
            // 只有一个后缀字（"门""街"）说明前面全是虚词，不算地名
            if (name.length >= 2 && !out.includes(name)) {
                out.push(name);
                for (let i = start; i < idx + suffix.length; i++) covered.add(i);
            }
        }
    }
    return out;
}

/**
 * 从最近的正文里抽出真实出现过的时间词和地名。
 * 这是"时间地点跟着正文走"的依据 —— 不给模型锚点，它只会自己编一套历法。
 * 只做取词，不做判断：抽不到就返回空，由提示词回退到模糊说法。
 */
export function narrativeAnchors(ctx, cfg) {
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const limit = Math.max(2, Number(cfg.chatHistoryLimit) || 10);
    const tags = cfg?.exclusionTags || [];
    const times = [];
    const places = [];
    // 从旧到新扫，最后 slice 留下的是最近的锚点
    for (const msg of chat.slice(-limit)) {
        const body = stripHtml(stripExclusionTags(msg?.mes ?? '', tags));
        for (const w of TIME_WORDS) {
            if (body.includes(w) && !times.includes(w)) times.push(w);
        }
        for (const p of extractPlaces(body)) if (!places.includes(p)) places.push(p);
    }
    return { times: times.slice(-6), places: places.slice(-8) };
}

function stateDigest(data) {
    const parts = [];
    if (data.worldClock) {
        // 历法式时间不进提示词，否则模型会接着编；只提示它要重新对正文
        if (looksLikeInventedCalendar(data.worldClock)) {
            parts.push('当前世界时间：（旧记录是自编历法，已作废，请按正文重新判断现在是什么时候）');
        } else {
            parts.push(`当前世界时间：${data.worldClock}`);
        }
    }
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
  "world_clock": "故事现在是什么时候。照抄【最近的对话】里的说法：正文说入夜就写 入夜，正文说天刚亮就写 天刚亮。正文没提就写 未明确。不要自己编历法（不要写 第3日 这种）",
  "global_state": { "title": "世界整体局面，一句话", "detail": "两三句细节" },
  "modules": [
    {
      "id": "已有事件沿用原 id；新事件填 new-1、new-2",
      "type": "npc | relationship | faction | location | event | rumor | danger | daily | other",
      "title": "事件标题，短",
      "perspective": "从谁的视角发生",
      "occurred_at": "这件事发生在什么时候。用正文里的说法，并且要能看出和正文当前时刻的前后关系：正文说现在入夜，刚发生的事写「入夜前后」，稍晚一点写「入夜后不久」，更晚写「当夜深夜」。正文没给时间线索就写「与正文同时」，不要自己编历法",
      "detail": "事件内容，必须写清四件事：什么时候、在什么地方、谁参与、发生了什么以及为什么",
      "independence": "该事件与用户角色的关系（可以是无关）",
      "impact_level": "none | low | mid | high | critical",
      "progress_enabled": true,
      "progress": 0,
      "progress_note": "进度说明",
      "current_location": "地点。用正文里出现过的地名（正文里的城镇名、建筑名、店名），正文没提就写一个和正文场景同风格的场所，例如 街口茶棚、渡口栈桥",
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

function rulesText(cfg, slots, anchors) {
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
    lines.push('- 时间和地点一律从【最近的对话】里取，跟着正文走：正文怎么写时间就怎么写，正文说到哪儿就写到哪儿。正文没给线索时才用「与正文同时」「附近」这类模糊说法。');
    lines.push('- 绝对不要自己编历法（不要写「第3日」「第三日」「Day 3」），也不要凭空造一个正文里不存在的地名。');
    // 把正文里真实出现过的词直接摆出来，模型才有东西可抄，不然它只会自己编
    const anchorTimes = (anchors?.times || []);
    const anchorPlaces = (anchors?.places || []);
    if (anchorTimes.length) {
        lines.push(`- 正文里出现过的时间说法：${anchorTimes.join('、')}。occurred_at 优先用这些词，或者用它们的近义说法。`);
    }
    if (anchorPlaces.length) {
        lines.push(`- 正文里出现过的地名：${anchorPlaces.join('、')}。current_location 优先用这些，不够用再造同风格的近处场所。`);
    }
    if (!anchorTimes.length && !anchorPlaces.length) {
        lines.push('- 这一轮正文里没找到明确的时间或地名，就用你读到的最具体的那句话作为参照来写，不要自创体系。');
    }
    lines.push('- occurred_at 填这件事的时间点，current_location 填具体场所，不要只写"城里"。');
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
    const anchors = narrativeAnchors(ctx, cfg);

    const sys = [rulesText(cfg, slots, anchors), '', '输出格式要求：', JSON_SPEC].join('\n');

    const body = [];
    body.push(`【当前角色卡】`);
    body.push(`名字：${char.name}`);
    if (char.description) body.push(`设定：${clip(char.description, LIMITS.charDesc)}`);
    if (char.personality) body.push(`性格：${clip(char.personality, LIMITS.charPersona)}`);
    if (char.scenario) body.push(`初始情境：${clip(char.scenario, LIMITS.charPersona)}`);

    // 单独立一段，别让"现在几点、在哪儿"淹在长历史里 —— 事件时间地点全靠它当锚
    if (anchors.times.length || anchors.places.length) {
        body.push('');
        body.push(`【正文里的时间地点线索（事件要照着这个写，不要另造历法）】`);
        if (anchors.times.length) body.push(`时间说法：${anchors.times.join('、')}`);
        if (anchors.places.length) body.push(`地名：${anchors.places.join('、')}`);
    }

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
