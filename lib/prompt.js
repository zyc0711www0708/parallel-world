/**
 * 提示词层：把角色、最近对话、当前世界状态拼成一次生成用的输入。
 * 只用酒馆公开的聊天数据和角色卡基础字段，不读预设 —— 这样换预设也不会变样。
 */

import { effectiveImpact, isInjectable, looksLikeInventedCalendar, missingSlotCount, sortForInject } from './engine.js';
import { turnsToMessages } from './config.js';
import { paceBriefing } from './pacing.js';

const LIMITS = {
    charDesc: 700,
    charPersona: 300,
    moduleDetail: 260,
    npcLine: 200,
};

/** 单条正文最多读多少字。0 = 不限制（设置页的「单条最多读多少字」）。 */
function messageMax(cfg) {
    const n = Number(cfg?.chatMessageMax);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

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
    const turns = Math.max(0, Number(cfg.chatHistoryTurns) || 0);
    // 0 = 全部历史
    const limit = turnsToMessages(ctx, turns);
    const tags = cfg.exclusionTags || [];
    const take = limit === Infinity ? chat.slice() : chat.slice(-limit);
    /* 只按「单条最多读多少字」削，不再有总量预算。
     * 总量由「读几轮」× 单条上限天然封住，多加一层只是让人算不过来
     * （用户原话：「单条上限就是单条上限，设置个数值，超过就超过，少了就这样，
     *   配合读几轮，为什么要弄得那么复杂」）。
     * 从最新一条往回收集，保证最新的那几条一定在里面。 */
    const perMsg = messageMax(cfg);
    const kept = [];
    for (let i = take.length - 1; i >= 0; i--) {
        const msg = take[i];
        const who = msg?.is_user ? '用户' : (msg?.name || '角色');
        let body = stripHtml(stripExclusionTags(msg?.mes ?? '', tags));
        // 去掉酒馆的隐藏指令块与状态栏，避免把格式化垃圾塞进上下文
        body = body.replace(/```[\s\S]*?```/g, '[代码块省略]').trim();
        if (!body) continue;
        const flat = body.replace(/\s+/g, ' ');
        const clipped = perMsg > 0 ? clip(flat, perMsg) : flat;
        kept.unshift(`${who}：${clipped}`);
    }
    return kept.join('\n');
}

/* 「刚才发生了什么」—— 单独一段，专门喂给角色档案的写法要求。
 * 用户原话："想法必须和刚发生的事挂钩……不允许凭空跳到无关日程"。
 * 在【最近的对话】里其实也有这些内容，但那里的定位是"背景，不要复述"，
 * 模型会当成氛围素材；这一段是"你必须对这件事作出反应"，用途不一样，所以分开写。 */
function recentScene(ctx, cfg) {
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (!chat.length) return '';
    const tags = cfg.exclusionTags || [];
    const clean = (msg) => {
        let body = stripHtml(stripExclusionTags(msg?.mes ?? '', tags));
        body = body.replace(/```[\s\S]*?```/g, '').trim();
        return body.replace(/\s+/g, ' ');
    };
    const pick = [];
    /* 这一段也吃「单条最多读多少字」那个设置（v0.5.6）。以前写死 420，
     * 用户把上限调到 3000 却在这里又被砍回 420，等于白调 —— 同一个设置不能有两套行为。 */
    const perMsg = messageMax(cfg);
    for (let i = chat.length - 1; i >= 0 && pick.length < 2; i--) {
        const body = clean(chat[i]);
        if (!body) continue;
        const who = chat[i]?.is_user ? '用户角色' : (chat[i]?.name || '角色');
        pick.unshift(`${who}：${perMsg > 0 ? clip(body, perMsg) : body}`);
    }
    return pick.join('\n');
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
    const turns = Math.max(0, Number(cfg.chatHistoryTurns) || 0);
    const limit = turnsToMessages(ctx, turns);
    const recent = limit === Infinity ? chat : chat.slice(-limit);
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
    for (const msg of recent) {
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
      "attitude": "对用户角色的态度词。必须贴着角色卡和正文里写明的关系写：卡里写暗恋/亲近，就不能写成戒备、狐疑、冰冷。**只写一个词，不要写成一句话**",
      "attitude_level": 50,
      "location": "位置，写具体场所（楼层+房间/建筑名），不要写一句话",
      "status": "状态，写他此刻正在做什么、做到哪一步",
      "current_thought": "此刻在想什么。**必须第一人称写他自己心里的话，不要旁白、不要作者转述**；必须和 attitude 对得上（态度亲近的被冷落就要有波动）；必须和刚发生的事挂钩（要么在反应它，要么明确写出他不在场、他不知道）",
      "short_term_goal": "短期目标，写具体要做什么、卡在哪儿", "long_term_goal": "长期目标，写清他为什么在意",
      "commitments": [], "debts": [], "secrets": ["谁知道/谁不知道要说清，这是知识边界"],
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

function rulesText(cfg, slots, clues, pace = '') {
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

    /* 推演铁律（v0.9.5）：换成通用版。
     * 用户原话（m11534）："权力和身份是硬性约束……这个好不通用啊那我要是换了别的身份呢，
     * 你下面这些指令明显是单单只是给这一个小说写得，那么轻小说呢，同人呢，不同题材的，
     * 所以要你写个通用的"；m11541 又要求十五项全部加进去。
     * 所以这里一个具体名词都不留：只用「身份权限／渠道资源／代价」「设定与前文给过的东西」
     * 「为什么是现在」「现编筹码」这类任何题材都成立的说法。
     * detail = JSON 里那条事件的正文（字段名就叫 detail）；第一次出现时中英并列，
     * 之后一律用「detail 里」指代它。
     * 语气按 m11538 的拍板：「默认不发生，除非 detail 里交代清楚」，不用「不许」。 */
    lines.push('');
    lines.push('【推演铁律：事情按这个世界自己的规矩发生】（适用于任何题材，下面一律说「detail」= 那条事件的正文）');
    lines.push('');
    lines.push('A 条件与因果');
    lines.push('1. 任何角色（包括对立方）推动一件事，必须同时成立三样：他确实有那个身份或权限、确实有那个渠道或资源、付得起代价。');
    lines.push('   三样缺一样就默认不发生；真要发生，在 detail 里交代凭什么：谁批的、用了谁的、赌的是什么、事后怎么收场。');
    lines.push('2. 每件新事都要能回答「为什么是现在」：谁先动的、他图什么、他知道什么别人不知道的。答不上来就默认不发生。');
    lines.push('3. 不要为了紧张临时编筹码：加兵力、加靠山、加隐藏实力、凭空冒出一个角色来救场或砸场 —— 这类只能作为风声、苗头、可疑的迹象出现，不能直接成为事实。');
    lines.push('4. 角色卡、世界观、前文里给过的东西必须起作用：人脉、权限、情报、伏笔、实力。这一次恰好没用上，就在 detail 里写清为什么（被谁挡了、情报是错的、对方抢先一步、他自己在顾忌）。');
    lines.push('B 连续与留痕');
    lines.push('5. 每件事都要有下文：上一轮抛出来的（在查谁、伤了谁、动了哪笔钱、谁答应了什么），这一轮要交代进展或结果；不许悬着不管，也不许凭空消失。');
    lines.push('6. 后果要留痕：伤、损失、名声、关系、仇怨、账目，都按实际发生过的算，不许下一轮自动复原。');
    lines.push('7. 时间和行程要守：说好要等几天、要等消息、要赶多少路，就不能在同一段里办完。');
    lines.push('8. 资源有消耗：人脉、财力、兵力、底牌，用了就有损耗和把柄，不能反复白用。');
    lines.push('9. 人物前后要一致：性格、伤势、装备、身份、知道的事不能自相矛盾。');
    lines.push('C 信息与主体性');
    lines.push('10. 只写主角能知道的事：别人的密谋，主角没打听到，就不能当成已知信息来用。');
    lines.push('11. 配角有自己的算盘：没有主角参与的事，不会自动变成针对主角的事。');
    lines.push('12. 不替玩家做决定：不写「你来不及反应」「你已经被说动」，把选择留给玩家。');
    lines.push('D 节奏与形态');
    lines.push('13. 一段剧情只跑一条主线，其余只能是余波、善后、苗头、传闻、日常；平常的一天也是合格的输出。');
    lines.push('14. 玩家说要休息、独处、办私事时，默认不打断；真要打断，在 detail 里写清他们是怎么找来的。');
    lines.push('15. 事件形态不要重复：连续几轮都是「有人上门」「有人送信」，就换成暗线推进、内部变化、外部传闻、时间流逝。');
    if (pace) {
        lines.push('');
        lines.push('【今天的节奏账（这是已经发生的事实，不是建议）】');
        lines.push(pace);
    }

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
    const fieldMin = Math.max(0, Number(cfg.npcFieldMin) || 0);
    const fieldMax = Math.max(10, Number(cfg.npcFieldMax) || 200);
    if (fieldMin > 0) {
        lines.push(`- 角色档案里这些字段要写 ${fieldMin}~${fieldMax} 字：current_thought、short_term_goal、long_term_goal、status、health、fatigue、standing、commitments、debts、secrets。`);
        lines.push(`  · 少于 ${fieldMin} 字算不合格 —— 一句话敷衍过去就等于没写。要写具体的动作、具体的念头、具体的顾虑。`);
        lines.push(`  · 写长了没关系，多几个字不用删。`);
        lines.push('- 这些字段不要凑字数：attitude、attitude_level、emotion、emotion_level、location 是标签和数值，各写各的（态度/情绪是一个词，location 是地名），不受上面的字数要求约束。');
    } else {
        lines.push(`- 角色档案每个字段控制在 ${fieldMax} 字以内，写具体的动作和心思，不要写空话。`);
    }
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

    /* 角色一致性。用户原话："心里描写也不想一个大学校花的心里年龄"、
     * "她暗恋我，结果面无表情转去做题"、"不允许凭空跳到无关日程"。
     *
     * 权重是用户亲自定的，别改顺序：① 先读上下文和角色卡/世界书，判断这个人和
     * 用户角色是什么关系、什么性格；② 再谈"说话像不像这个人"。第二条是加分项，
     * 不能盖过第一条 —— 用户原话："如果你觉得口吻必须像个人有这一条有必要加就加，
     * 不过权重不能高于我说的"。 */
    if (cfg.consistency !== false) {
        lines.push('');
        lines.push('【角色档案怎么写｜一致性，这一段优先级很高】');
        lines.push('- 写每个角色之前，先按这个顺序把他想清楚（不要跳过，也不要只按剧情需要写）：');
        lines.push('  ① 这个人在角色卡、世界书、正文里到底是谁：年龄、职业、学历、身份、所处时代、和用户角色的关系；');
        lines.push('  ② 他的性格是什么样，遇到这种事会怎么反应；');
        lines.push('  ③ 他现在手上在做的事是什么、刚被什么打断、下一步本来打算干什么。');
        lines.push('- 上面三条都找不到依据时，就按正文上下文里最合理的写法写，不要凭空发明一个新的人设。');
        lines.push('- current_thought 必须用第一人称，写他自己心里的话。不要写成旁白（"她心想…"），也不要写成作者转述（"她对这个安排感到不满"）。');
        lines.push('  · 反例（旁白／转述）：她心里有些不满，但还是决定继续学习。');
        lines.push('  · 正例（第一人称）：隔壁总算安静了。这一章还剩三节，十二点前能推完。');
        lines.push('- current_thought 必须和 attitude 对得上：态度是亲近、依恋的，就不能面无表情地转去做别的事，心里要有波动。');
        lines.push('  · 例：卡里写她暗恋用户，刚被用户赶回房间 → 心里要能看出委屈、在意、反复琢磨刚才那句话，而不是"于是她平静地继续做题"。');
        lines.push('- current_thought / status / short_term_goal 里写的事，必须和【刚才发生了什么】挂钩。');
        lines.push('  · 要么和刚才那件事有关（被打断、被影响、在琢磨、在反应）；');
        lines.push('  · 要么明确写清她压根不知道这回事、她人在别处、她那时候不在场。');
        lines.push('  · 不允许什么都不交代就凭空跳回自己的日程，仿佛刚才那一幕没发生过。');
        lines.push('- 用词口吻要像这个人（这一条是加分项，权重低于前面的身份判断）：');
        lines.push('  · 按他的年龄、职业、学历、身份、所处时代选词。大学生不用单位老干部的口吻，长辈不用网络流行语，古代人不会说现代术语。');
        lines.push('  · 反例：「年轻人谈恋爱或者网聊就是爱闹腾」—— 一个还在念书、自己也在谈恋爱的学生，不会用长辈看热闹的语气评价同龄人。');
        lines.push('  · 正例：「他们那边总算安静了。这一章还剩三节，十二点前应该能推完。」');
        lines.push('- 知识边界：角色只能知道自己亲眼看到、亲耳听到、或者别人明确告诉过他/她的事。');
        lines.push('  · 用户角色没说出口的秘密、隔壁房间里发生的事、别处刚发生的事，他不知道就是不知道；');
        lines.push('  · 不要让她"恰好猜对"——除非角色卡/世界书写明她有渠道（在同一间屋子里、有监控、有人告诉她）。');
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
/**
 * 把「最近的对话」变成真正的多轮消息（v0.9.2）。
 *
 * 以前这一段是当文字塞进最后那条 user 消息里的。实测后果：上游输入审核把整段剧情
 * 当成「用户自己提交的内容」，直接 PROHIBITED_CONTENT，模型一个字都没生成；
 * 同一模型、同一条路，在酒馆里同样的字能过 —— 差别就是酒馆把它放在 assistant 轮。
 * 所以这里把角色说过的话还原成 assistant 消息，用户说过的话不重复放（user 轮留给本轮指令）。
 */
export function historyTurns(ctx, cfg) {
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (!chat.length) return [];
    const turns = Math.max(0, Number(cfg.chatHistoryTurns) || 0);
    const limit = turnsToMessages(ctx, turns);
    const take = limit === Infinity ? chat.slice() : chat.slice(-limit);
    const tags = cfg.exclusionTags || [];
    const perMsg = messageMax(cfg);
    const out = [];
    for (const msg of take) {
        // 酒馆的消息用 is_user / mes，不是 role / content
        if (!msg || msg.is_user === true || msg.role === 'user' || msg.role === 'system') continue;
        let body = stripHtml(stripExclusionTags(msg.mes ?? msg.content ?? '', tags));
        body = body.replace(/```[\s\S]*?```/g, '[代码块省略]').trim();
        // 整条都是代码块（状态栏、脚本回显之类）就当没有内容，别塞一条占位符进对话
        if (!body || body === '[代码块省略]') continue;
        const flat = body.replace(/\s+/g, ' ');
        const text = perMsg > 0 ? clip(flat, perMsg) : flat;
        if (text) out.push({ role: 'assistant', content: text });
    }
    return out.slice(-12);
}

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

    /* 世界书挪进 system（v0.9.2）：和酒馆一致 —— 设定属于"系统给的背景"。
     * 以前塞在最后那条 user 消息里，上游输入审核会把整段设定当成"用户自己提交的内容"，
     * 直接 PROHIBITED_CONTENT（用户原话：同一模型同一条路，酒馆里同样的字就过得去）。 */
    const wbText = String(options.worldbook || '').trim();
    const wbToSystem = options.worldbookInSystem !== false;
    const wbBlock = (wbText && wbToSystem) ? [
        '',
        '【世界书设定（角色卡绑定 + 全局选中里跟当前场景相关的部分，这是这个世界的既定设定）】',
        wbText,
        '- 以上是设定，不是本轮的猜测。人物的身份、关系、能力、地名、时代都以它为准。',
    ] : [];

    const sys = [rulesText(cfg, slots, clues, paceBriefing(cfg, data)), '', '输出格式要求：', JSON_SPEC, ...wbBlock, guideTail].filter(Boolean).join('\n');

    const body = [];
    body.push(`【当前角色卡】`);
    body.push(`名字：${char.name}`);
    if (char.description) body.push(`设定：${clip(char.description, LIMITS.charDesc)}`);
    if (char.personality) body.push(`性格：${clip(char.personality, LIMITS.charPersona)}`);
    if (char.scenario) body.push(`初始情境：${clip(char.scenario, LIMITS.charPersona)}`);

    /* 世界书：角色卡绑定的 + 全局选中的，按当前上下文命中的条目。
     * 由 index.js 先 await collectWorldbook() 再通过 options.worldbook 传进来
     * （buildAdvancePrompt 本身是同步函数，不去碰异步）。
     * 用户原话：「然后是角色卡世界书设定，这个为主」—— 所以它排在角色卡描述后面、
     * 关系线索前面，属于"身份判断"这一档，优先级高于口吻那一段。 */
    if (wbText && !wbToSystem) {
        body.push('');
        body.push('【世界书设定（角色卡绑定 + 全局选中里跟当前场景相关的部分，这是这个世界的既定设定）】');
        body.push(wbText);
        body.push('- 以上是设定，不是本轮的猜测。人物的身份、关系、能力、地名、时代都以它为准。');
    }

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

    /* 历史正文改走真多轮（v0.9.2）：只有显式关掉时才退回老做法（当一段文字塞进 user）。 */
    const hist = options.historyAsTurns === false ? historyDigest(ctx, cfg) : '';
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
    body.push(`【刚才发生了什么（写角色档案时必须和这里挂钩）】`);
    const scene = recentScene(ctx, cfg);
    if (scene) {
        body.push(scene);
        body.push('- 每个角色的 current_thought / status / short_term_goal 都要对得上这一幕：要么在反应它，要么明确写出他不在场、他压根不知道。不许什么都不交代就跳回自己的日程。');
    } else {
        body.push('（这个聊天还没开始，没有刚发生的事。可以按角色自己的日程写。）');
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
export function buildSinglePrompt(cfg, data, ctx, moduleId, options = {}) {
    const mod = (data.modules || []).find(m => String(m.id) === String(moduleId));
    const base = buildAdvancePrompt(cfg, data, ctx, {
        slots: 0,
        worldbook: options.worldbook,
        // 单事件推进也要沿用外层的取舍：走不到真多轮时，历史还得留在 prompt 里
        historyAsTurns: options.historyAsTurns,
    });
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
