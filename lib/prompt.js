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

/* ── 世界时间线索 ────────────────────────────────────────────────
 * 平行世界和主线是同时发生的，所以事件时间应该和主线此刻**用同一套历法、同一个时刻**。
 * 历法是哪一套由角色卡的世界观决定（"斗罗历2888年12月5日下午2点15分"），
 * 不能由我们写死 —— 所以这里只做一件事：把卡里/正文里**已经出现过的**时间写法抓出来，
 * 当作格式样例交给模型，让它照着同一套写。
 * 抓不到就返回空，让模型按世界观自己写，而不是退化成"傍晚"这种笼统说法。 */

/* 常见历法/时刻写法。只用来"发现格式"，不用来限制模型只能填这些词。
 *
 * 关键是**只抓日期时间本身，不连后面的散文**。
 * 早先写成 `...年[^。！？\n]{0,24}` 会把"2888年12月5日下午2点15分，史莱克学院外的雪还没停"
 * 整句抓下来，样例里混进正文就废了。所以这里每一段都收紧到只匹配日期时间成分。 */
const _PERIOD = '(?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里|深夜|半夜)';
const _CLOCK = `(?:${_PERIOD}\\s*)?(?:[0-9０-９一二三四五六七八九十]{1,2}\\s*[点時时]\\s*(?:[0-9０-９]{1,2}\\s*分|[0-9０-９]{2}|半|一刻)?|[0-9０-９]{1,2}\\s*[:：]\\s*[0-9０-９]{2})`;
const _MD = '[0-9０-９]{1,2}\\s*月\\s*[0-9０-９]{1,2}\\s*[日号]';
const _Y = '[0-9０-９]{1,4}\\s*年';

const CLOCK_PATTERNS = [
    // 有年号的历法：斗罗历2888年12月5日下午2点15分
    new RegExp(`[\\u4e00-\\u9fa5]{1,6}历\\s*${_Y}(?:\\s*${_MD})?(?:\\s*${_CLOCK})?`, 'g'),
    // 无年号的年月日：2888年12月5日下午2点15分
    new RegExp(`${_Y}(?:\\s*${_MD})?(?:\\s*${_CLOCK})?`, 'g'),
    // 只有日期 / 只有钟点
    new RegExp(_MD, 'g'),
    new RegExp(_CLOCK, 'g'),
    // 第N日
    /第\s*[一二三四五六七八九十百零0-9]{1,4}\s*[日天]/g,
];

/** 一条时间样例的"完整度"：历法名 > 年 > 月日 > 钟点。越全越该拿去当样例。 */
function clockScore(s) {
    let n = 0;
    if (/历/.test(s)) n += 4;
    if (/年/.test(s)) n += 3;
    if (/月/.test(s) && /[日号]/.test(s)) n += 2;
    if (/[点時时]|[:：]/.test(s)) n += 2;
    return n;
}

/* 年号前缀里混进来的虚词。`[\u4e00-\u9fa5]{1,6}历` 会把"这是一个斗罗历2888年"整段吃掉，
 * 因为中文没空格，正则只能靠回溯找到一个能塞进 6 个字的位置。
 * 所以匹配完再把前缀左边的虚词削掉；削完不足 2 字就退回原样（"一统历"这种不误伤）。 */
const ERA_STOP_CHARS = new Set(
    '这那是的了个们我你他她它什么在有和就都也很不没去来到把被给让向从对为以及等还又再只呢吗吧啊与或但而且所以如果因虽然已经正将要会能可一'.split(''),
);

function trimEraPrefix(text) {
    const s = String(text || '');
    const idx = s.indexOf('历');
    if (idx <= 0) return s;
    let start = 0;
    while (start < idx && ERA_STOP_CHARS.has(s[start])) start++;
    // 削完不够两个字，说明这条本来就不是"某某历"，原样返回别乱改
    if (idx - start < 2) return s;
    return s.slice(start);
}

/** 从一段文字里捞出所有像"时间"的写法，去重、去掉被更完整样例包含的短样例。 */
function pickClocks(text) {
    const raw = [];
    const src = String(text || '');
    if (!src) return [];
    for (const re of CLOCK_PATTERNS) {
        re.lastIndex = 0;
        const hits = src.match(re);
        if (!hits) continue;
        for (const h of hits) {
            const s = trimEraPrefix(h.replace(/\s+/g, ' ').trim());
            // 太短的（单独一个"下午""三点"）挡不住噪声
            if (s.length < 3) continue;
            if (!raw.includes(s)) raw.push(s);
        }
    }
    // 长的先留，短的如果被某个长样例整个包含就丢掉
    // （"2888年12月5日" 被 "斗罗历2888年12月5日下午2点15分" 包含 → 只留长的）
    const byLen = [...raw].sort((a, b) => b.length - a.length);
    const kept = [];
    for (const s of byLen) {
        if (kept.some(k => k.includes(s))) continue;
        kept.push(s);
    }
    // 完整度高的排前面，最多留 4 条，够模型看出格式又不占上下文
    return kept.sort((a, b) => clockScore(b) - clockScore(a) || b.length - a.length).slice(0, 4);
}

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
 * 收集"这套世界观的时间怎么写"的样例。
 * 来源：角色卡（设定/性格/初始情境）+ 第一条消息（开场白，通常就带着世界时间）+ 最近几轮正文。
 * 返回 { clocks, places, relations }：clocks/places 只是**样例**，抽不到就空着让模型按世界观自己写；
 * relations 是"卡里/正文里写明的关系"，防 OOC 用。
 */
export function worldClues(ctx, cfg) {
    const char = currentCharacter(ctx);
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const limit = Math.max(2, Number(cfg.chatHistoryLimit) || 10);
    const tags = cfg?.exclusionTags || [];
    const clocks = [];
    const places = [];
    const relBag = new Map();
    const addClocks = (t) => { for (const c of pickClocks(t)) if (!clocks.includes(c)) clocks.push(c); };
    const addPlaces = (t) => { for (const p of extractPlaces(t)) if (!places.includes(p)) places.push(p); };
    const addRelations = (t) => scanRelations(t, relBag);

    // 1) 角色卡本身：历法一般写在设定或初始情境里；关系设定（暗恋/室友/仇人）也在这里
    addClocks(char.description);
    addClocks(char.scenario);
    addClocks(char.personality);
    addPlaces(char.description);
    addPlaces(char.scenario);
    addRelations(char.description);
    addRelations(char.personality);
    addRelations(char.scenario);

    // 2) 开场白：世界时间通常在第一层就交代了，人物关系也常在第一层铺开
    const first = chat[0]?.mes;
    if (first) {
        const head = stripHtml(stripExclusionTags(first, tags));
        addClocks(head);
        addPlaces(head);
        addRelations(head);
    }

    // 3) 最近几轮正文：跨轮推进时"当前时刻"变了，最新的说法更有参考价值
    for (const msg of chat.slice(-limit)) {
        const body = stripHtml(stripExclusionTags(msg?.mes ?? '', tags));
        addClocks(body);
        addPlaces(body);
        addRelations(body);
    }

    // 时间样例留最近 6 个（越靠后越新），地名留 8 个
    const relations = [...relBag.entries()].map(([tag, words]) => ({ tag, words }));
    return { clocks: trimClocks(clocks), places: places.slice(-8), relations };
}

/**
 * 跨来源统一收敛时间样例。
 * 必须放在"所有来源都收完"之后做：同一个历法可能卡里有"斗罗历2888年"、
 * 开场白有"斗罗历2888年12月5日"、正文有"…下午2点15分"，各来源内部去重管不住它们，
 * 结果三条都留着、模型回里看到三个不同精度的模板反而更乱。
 */
function trimClocks(list) {
    const uniq = [...new Set(list)];
    // 长的先留；短的若被某个更长的整句包含就丢掉（只留最完整的那条当模板）
    const byLen = [...uniq].sort((a, b) => b.length - a.length);
    const kept = [];
    for (const s of byLen) {
        if (kept.some(k => k.includes(s))) continue;
        kept.push(s);
    }
    return kept.sort((a, b) => clockScore(b) - clockScore(a) || b.length - a.length).slice(0, 4);
}

/** 老名字保留，避免外部调用方（测试脚本）一下子全断。 */
export const narrativeAnchors = worldClues;

/* ── 关系线索：防 OOC 的地基 ──────────────────────────────────────
 * 模型看不见"她暗恋你"这种设定，只会按最省事的写法给角色安排情绪 ——
 * 结果全员冰冷、狐疑、算计。所以这里把卡里和正文里**已经写明的关系**抓出来，
 * 分类后直接摆到提示词最上面，再配一段态度基线规则。
 *
 * 注意：这里只做"发现线索"，不判断剧情该往哪走；没线索时不要瞎猜。 */
const RELATION_CUES = [
    {
        tag: '亲密／爱慕',
        words: ['暗恋', '爱慕', '喜欢', '深爱', '爱着', '恋人', '女友', '男友', '妻子', '丈夫', '未婚妻', '未婚夫',
            '心上人', '青梅竹马', '单恋', '告白', '表白', '崇拜', '仰慕', '依赖', '想念', '牵挂', '心疼'],
    },
    {
        tag: '信任／亲近',
        words: ['信任', '亲近', '熟识', '朋友', '挚友', '好友', '同伴', '搭档', '同窗', '同学', '同事', '室友',
            '邻居', '照顾', '护着', '袒护', '温柔', '关心', '在意', '亲近的'],
    },
    {
        tag: '从属／契约',
        words: ['雇佣', '雇主', '下属', '上司', '主仆', '师徒', '师父', '徒弟', '契约', '交易', '债务', '欠着',
            '奉命', '监视', '护卫', '雇主'],
    },
    {
        tag: '敌对／戒备',
        words: ['仇人', '仇敌', '宿敌', '敌对', '憎恨', '厌恶', '憎恶', '戒备', '警惕', '怀疑', '猜忌', '敌意',
            '不屑', '鄙视', '利用', '算计', '报复', '仇视'],
    },
];

/** 从一段文本里认出哪些关系词出现过，按分类收拢。 */
function scanRelations(text, bag) {
    const src = String(text || '');
    if (!src) return;
    for (const group of RELATION_CUES) {
        for (const w of group.words) {
            if (!src.includes(w)) continue;
            const list = bag.get(group.tag) || [];
            if (!list.includes(w)) list.push(w);
            bag.set(group.tag, list);
        }
    }
}

function stateDigest(data, clues) {
    const parts = [];
    if (data.worldClock) {
        // 旧记录如果和角色卡用的历法对不上（卡里写的是"斗罗历2888年…"，记录却是"第3日"），
        // 提示模型按卡里的历法重写；对得上或卡里没线索就原样透传，不做删改。
        const cardClocks = clues?.clocks || [];
        const cardHasRealDate = cardClocks.some(c => /\d+\s*年|\d+\s*[点時时]\s*\d*\s*分|[:：]\s*\d{2}/.test(c));
        if (cardHasRealDate && looksLikeInventedCalendar(data.worldClock)) {
            parts.push('当前世界时间：（旧记录的时间写法与角色卡不一致，已作废，请按角色卡里的历法重写现在是什么时候）');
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
            /* 态度必须每轮摆出来。原先这里只有 location/status/emotion，
             * 模型看不到"上一轮她对你是什么态度"，于是每轮重新凭空发明 —— 这是
             * 角色全都变冷漠、狐疑的最大原因之一（连续性断了）。 */
            const att = n.attitude || n.attitudeLevel != null
                ? `态度：${clip(n.attitude || '未标注', 40)}（${Number(n.attitudeLevel) || 0}）`
                : '';
            const emo = n.emotion || n.emotionLevel != null
                ? `情绪：${clip(n.emotion || '未标注', 40)}（${Number(n.emotionLevel) || 0}）`
                : '';
            const bits = [
                att, emo,
                n.location, n.status,
                n.currentThought ? `想法：${clip(n.currentThought, 80)}` : '',
                n.shortTermGoal ? `短期：${clip(n.shortTermGoal, 80)}` : '',
            ].filter(Boolean);
            return `- ${n.name}｜${bits.join('｜')}`;
        });
        parts.push(`【已知角色档案（态度值 0-100，是本轮继续沿用的基线，没有触发事件不要改写）】\n${rows.join('\n')}`);
    }

    const rels = (data.npcRelations || []).slice(-16);
    if (rels.length) {
        parts.push(`【角色关系】\n${rels.map(r => `- ${r.from} → ${r.to}｜${r.valence || ''}（${r.level}）${r.note ? clip(r.note, 60) : ''}`).join('\n')}`);
    }
    return parts.join('\n\n');
}

const JSON_SPEC = `只输出一个 JSON 对象，不要输出任何解释、不要用 markdown 代码块包裹。结构：

{
  "world_clock": "故事现在是什么时候，**必须用这套世界观的历法写全**：年、月、日，能到时辰/钟点就写到分钟。参照【世界时间怎么写】里的样例格式（例如 斗罗历2888年12月5日下午2点15分）。平行世界和主线是同一时刻，正文推进到哪儿就写到哪儿。完全没有线索时才写 未明确",
  "global_state": { "title": "世界整体局面，一句话", "detail": "两三句细节" },
  "modules": [
    {
      "id": "已有事件沿用原 id；新事件填 new-1、new-2",
      "type": "npc | relationship | faction | location | event | rumor | danger | daily | other",
      "title": "事件标题，短",
      "perspective": "从谁的视角发生",
      "occurred_at": "这件事发生在什么时刻，**用和 world_clock 同一套历法写全**（例如 斗罗历2888年12月5日下午2点15分）。要和正文当前时刻能对上：刚发生就写当前时刻，稍早写早一刻钟，稍晚写晚一些。不要写成 入夜/傍晚 这种笼统说法",
      "detail": "事件内容，必须写清四件事：什么时候、在什么地方、谁参与、发生了什么以及为什么",
      "independence": "该事件与用户角色的关系（可以是无关）",
      "impact_level": "none | low | mid | high | critical",
      "progress_enabled": true,
      "progress": 0,
      "progress_note": "进度说明",
      "current_location": "地点。用角色卡/正文里出现过的地名，写具体场所（城镇 + 建筑/店铺），不要只写「城里」",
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
      "name": "名字",
      "emotion": "此刻的情绪，和用户角色不一定有关（累了/饿了/被吵到/高兴）",
      "emotion_level": 50,
      "attitude": "对用户角色的态度词。必须贴着角色卡和正文里写明的关系写：卡里写暗恋/亲近，就不能写成戒备、狐疑、冰冷",
      "attitude_level": 50,
      "location": "位置", "status": "状态",
      "current_thought": "此刻在想什么。卡里写了亲近关系时，允许嘴上嫌弃、心里在意，不要写成纯冷漠",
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

/* 冲突偏好：默认 balanced（生活为主）。
 * 原来的硬规则第 4 条写的是"允许坏消息：计划失败、关系破裂、有人死去、局面恶化。
 * 不要自动往好的方向发展" —— 这条单独看没错，但它排在所有规则最前面，
 * 模型收到的信号是"这一轮该出事了"，于是每轮都在制造对立面。
 * 用户原话："全是冲突，并且有时候忽略合理化就为了制造冲突"。 */
function conflictRule(cfg) {
    const bias = cfg?.conflictBias || 'balanced';
    if (bias === 'dramatic') {
        return '4. 允许坏消息：计划失败、关系破裂、有人死去、局面恶化，不要自动往好的方向发展。但每个坏消息都要有能推得出来的原因。';
    }
    if (bias === 'peaceful') {
        return '4. 这一轮不要新增冲突。已有的冲突可以让它降温、被搁置、或者被人绕过去。世界可以平平静静地过一天。';
    }
    return '4. 允许坏消息，但不要为了出事而出事：计划可以失败，关系可以破裂，但每次都要有推得出来的原因。多数时候世界只是平常地运转。';
}

function rulesText(cfg, slots, clues) {
    const lines = [];
    lines.push('你是一个后台世界模拟器，负责让世界在用户角色看不见的地方继续运转。');
    lines.push('');
    lines.push('硬规则：');
    lines.push('1. 你不在前台演对话，只更新后台世界。不要写用户角色说的话、不要替用户角色做决定。');
    lines.push('2. 事件必须有自己的因果，角色有自己的目标、顾虑和得失。不要为了让用户角色成为主角而安排一切。');
    lines.push('3. 允许发生与用户角色完全无关的事：别的势力在做什么、远方在打仗、有人在谈生意。');
    lines.push('4. ' + conflictRule(cfg).replace(/^4\.\s*/, ''));
    lines.push('5. 时间要往前走：新事件要有起因；旧事件要么推进、要么收尾，不要原地不动。');
    lines.push('6. 低影响事件只在小范围发生；高影响事件才会真的改变主线。等级要诚实，不要全是 high。');
    lines.push('7. 角色档案要跟着事件更新，只写从事件里推得出来的变化。');
    lines.push('8. 合理优先于戏剧。角色每个举动都要能从他的处境、性格、已知关系推出来；推不出来就别写。宁可这一轮平淡，也不要为了"有戏"让人干不合理的事。');

    /* 用户原话："事件，日常生活，难道不算事件吗"。
     * 模型对"事件"的第一反应是"出事了"，所以必须把日常明确列为合格事件。 */
    lines.push('');
    lines.push('【事件不等于冲突】');
    lines.push('- 日常生活本身就是合格的事件：吃饭、通勤、上班、赶集、修水管、考试、看病、搬家、传闲话、招待客人、邻居吵架又和好。');
    lines.push('- 不要整轮都是 danger / faction / rumor 这类冲突事件。');
    lines.push('- 冲突必须有真实动机；没有动机就不要造对立面，也不要为了让事情更严重而让人突然变坏。');
    lines.push('- 小事的写法：谁什么时候到了哪儿、花了多少钱、跟谁说了什么、谁心里怎么想。');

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

    /* 时间：平行世界和主线是同时发生的，所以必须用同一套历法、同一个时刻。
     * 这套历法由角色卡的世界观决定，我们不知道，所以只把"长什么样"的样例摆出来。 */
    const clocks = (clues?.clocks || []);
    const places = (clues?.places || []);
    lines.push('- 背景里发生的事和主线是**同一时刻、同一套历法**。时间必须写全：年、月、日，能写到时辰/钟点就写到分钟。');
    if (clocks.length) {
        lines.push('- 这套世界观的时间是这么写的（照这种格式写，不要换成别的写法）：');
        clocks.forEach(c => lines.push(`  · ${c}`));
        lines.push('- 你的 world_clock 和每个事件的 occurred_at 都要用上面这种写法，写全历法，不要只写「傍晚」「入夜」这种笼统说法。');
    } else {
        lines.push('- 角色卡里没给出明确的历法，请按世界观自己判断该用哪套历法（有年号的用年号，没有就用 年月日 + 时刻），并且写全，不要只写「傍晚」「入夜」这种笼统说法。');
        lines.push('- 一旦你定了用哪套写法，整份输出里所有时间都用同一套，不要混用。');
    }
    lines.push('- 时间要和主线现在对得上：正文停在什么时刻，事件就是那个时刻或紧邻它前后。不要凭空往前跳几天。');
    if (places.length) {
        lines.push(`- 角色卡/正文里出现过的地名：${places.join('、')}。current_location 优先用这些，写具体场所（城镇 + 建筑/店铺），不够用再造同风格的近处场所。`);
    } else {
        lines.push('- current_location 要写具体场所（城镇 + 建筑/店铺名），不要只写「城里」「附近」。');
    }
    if (cfg.eventGuide) {
        lines.push('- 额外要求（用户本人写的，优先级高于本提示里任何默认倾向；与上面规则冲突时以它为准）：');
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

    /* 防 OOC。用户原话："角色卡设定中她暗恋我……但这个怎么也不像…他们好像显示都很冰冷，
     * 情绪都有点往冰冷暴躁那里跑"。三个根因：态度没有依据要求、态度没有连续性、
     * 以及原来那条"允许坏消息"把模型往冲突推。这一段专门治它。 */
    if (cfg.oocGuard !== false) {
        lines.push('');
        lines.push('【角色态度怎么写｜防 OOC，这一段优先级很高】');
        lines.push('- attitude / attitude_level 不是"戏份强度"，而是"这个角色此刻对用户角色的好感与戒备"，0 到 100。');
        lines.push('- 定态度只能按这个顺序，不许凭空发明：');
        lines.push('  ① 角色卡和正文里写明的关系（见【角色卡里写明的关系】）；');
        lines.push('  ② 正文里已经真实发生过的事（谁对谁做了什么）；');
        lines.push('  ③ 上一轮【已知角色档案】里这个角色的态度值 —— 沿用它，不要每轮重新起步。');
        lines.push('- 没有触发事件就不让态度跳变；要变，必须能指出是谁做了什么才变的。');
        lines.push('- 态度基线：');
        lines.push('  · 卡里写明亲近／爱慕（暗恋、恋人、家人、挚友）→ 态度值 60~90，态度词要让人看得出这层关系');
        lines.push('  · 一般的熟人／同事／邻居／陌生人 → 45~60');
        lines.push('  · 有明确旧怨或立场对立 → 25~45');
        lines.push('  · 只有真正结过仇、被伤害过，才低于 25');
        lines.push('  · 找不到任何敌对依据时，不要写 40 以下');
        lines.push('- emotion / emotion_level 是"此刻的心情"，可以和用户角色无关：累了、饿了、被吵到、心情好都行。');
        lines.push('- 情绪负面 ≠ 态度负面。一个人可以一边烦躁一边喜欢你，也可以一边笑着一边算计你。');
        lines.push('- 卡里写了亲近关系时，允许她嘴上嫌你、心里在意你 —— 这种"口是心非"比纯冷漠真实得多。');
        lines.push('- 禁止把所有人写成戒备、狐疑、冰冷、算计、看笑话。除非角色卡和正文真的给了这个依据。');
    }

    if (cfg.npcGuide) {
        lines.push('');
        lines.push('- 额外要求（用户本人写的，优先级高于本提示里任何默认倾向；与上面规则冲突时以它为准）：');
        lines.push(clip(cfg.npcGuide, 1200));
    }

    if (cfg.userGuide) {
        lines.push('');
        lines.push('额外要求（用户设置，事件和角色都适用，优先级同上）：');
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
    const clues = worldClues(ctx, cfg);

    /* 用户写下的额外要求必须放在系统提示最末尾（模型对最后出现的内容服从度最高），
     * 并且明说"优先级高于上面所有默认倾向"。用户原话："我本身上是已经把我想要的给填上去了，
     * 但是感觉他没什么用他不听" —— 根因就是它夹在中间、还和硬规则打架。 */
    const guideTail = (cfg.eventGuide || cfg.npcGuide || cfg.userGuide)
        ? [
            '',
            '【最后再确认一次｜优先级最高】',
            '上面所有"默认倾向"只是兜底。用户在【事件怎么写】/【角色怎么写】里写下的额外要求优先级最高，',
            '必须落实到这一轮的输出里；任何默认规则、默认基线、默认写法如果和用户的要求冲突，一律以用户的要求为准。',
        ].join('\n')
        : '';

    const sys = [rulesText(cfg, slots, clues), '', '输出格式要求：', JSON_SPEC, guideTail].filter(Boolean).join('\n');

    const body = [];
    body.push(`【当前角色卡】`);
    body.push(`名字：${char.name}`);
    if (char.description) body.push(`设定：${clip(char.description, LIMITS.charDesc)}`);
    if (char.personality) body.push(`性格：${clip(char.personality, LIMITS.charPersona)}`);
    if (char.scenario) body.push(`初始情境：${clip(char.scenario, LIMITS.charPersona)}`);

    /* 防 OOC 的地基：把卡里/正文里已经写明的关系直接摆出来。
     * 模型不会自己从 700 字的设定里推出"她暗恋你"，它只会按最省事的写法给一个警戒脸。 */
    if (clues.relations && clues.relations.length) {
        body.push('');
        body.push('【角色卡里写明的关系（态度要照这个写，不许凭空发明）】');
        clues.relations.forEach(r => body.push(`- 〔${r.tag}〕${r.words.join('、')}`));
        body.push('- 这些是设定或正文里已经成立的，不是本轮的猜测。态度必须和它们一致。');
    }

    // 单独立一段：这套世界观的时间怎么写、地名有哪些。事件时间全靠它对齐
    if (clues.clocks.length || clues.places.length) {
        body.push('');
        body.push(`【世界时间怎么写（照这个格式，和主线同一时刻）】`);
        if (clues.clocks.length) {
            body.push(`历法样例：`);
            clues.clocks.forEach(c => body.push(`- ${c}`));
        }
        if (clues.places.length) body.push(`地名：${clues.places.join('、')}`);
    }

    const hist = historyDigest(ctx, cfg);
    if (hist) {
        body.push('');
        body.push(`【最近的对话（只是背景，不要复述）】`);
        body.push(hist);
    }

    const state = stateDigest(data, clues);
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
