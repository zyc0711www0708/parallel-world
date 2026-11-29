/**
 * 读酒馆世界书（v0.5.1 起改为「自己遍历条目」方案 B）。
 *
 * 为什么推翻旧做法：旧代码调 ctx.getWorldInfoPrompt()，看起来省事，实际上读不到东西。
 * 根因在酒馆源码 world-info.js:
 *   L69  export let world_info_depth = 2;          ← 扫描深度默认 2 条消息（不是轮！）
 *   L280 let depth = entry.scanDepth ?? this.getDepth();
 *   L297 let result = MATCHER + this.#depthBuffer.slice(this.#startDepth, depth).join(JOINER);
 * 也就是说：不管我们传多少条聊天进去，**每条世界书最多只看前 2 条消息**。
 * 我们以前传 24 条，其中 22 条被这行直接切掉。用户实测「世界书注入对不上，
 * 就算我只开了 5 轮的对话也少得可怜」就是这个原因。
 *
 * 现在照 酒馆助手脚本-ElseWhere 的思路自己来（用户点名要这个方案）：
 *   ① 书单自己凑：角色卡主书 + 角色卡附加书 + 群聊成员卡的书 + 聊天绑定书 +
 *      人设绑定书 + 酒馆全局勾选的书。旧做法只拿「角色卡主书 + 全局勾选」，漏了一大半。
 *   ② 条目自己判：constant（常驻，界面上是蓝灯）无条件收；vectorized 跳过；
 *      其余拿 key 逐条在「我们自己拼的扫描文本」里找（不看 scanDepth、不砍字数）。
 *   ③ 结果与酒馆本轮的激活结果取并集（按 书名#uid 去重），酒馆认的我们也要，
 *      我们自己认的酒馆可能漏了也要补上 —— 只增不减。
 *
 * 条目结构以酒馆 newWorldInfoEntryDefinition 为准（world-info.js:4077 起）：
 *   key: string[]、keysecondary: string[]、comment、content、constant: bool、
 *   vectorized: bool、disable: bool（注意字段名是 disable，没有 enabled）、
 *   order: number、caseSensitive: bool|null、matchWholeWords: bool|null、
 *   scanDepth: number|null、useProbability / probability、group / groupWeight / groupOverride。
 *
 * 「绿灯 / 蓝灯」：界面上 蓝灯 = constant（常驻，不靠关键词），绿灯 = 普通条目（要关键词命中）。
 * 代码里唯一相关字段就是 constant，判定在 world-info.js:4893
 *   `if (entry.constant) { log('activated because of constant'); activatedNow.add(entry); continue; }`
 * —— 所以「蓝灯常驻、绿灯要匹配」这个理解与源码一致，本文件按 constant 实现。
 */

import { turnsToMessages } from './config.js';

/** 我们自己写进世界书的条目标记，读到要跳过（跟着 ElseWhere 的做法，免得自我循环）。 */
const SELF_MARK = '【平行世界】';

/** 扫关键词时最多扫多少字，防止超长聊天把这一轮卡死。 */
const MAX_SCAN_CHARS = 400000;

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function str(v) {
    return String(v ?? '');
}

/** 当前角色卡（酒馆 original 字段，data 在 ch.data 里）。 */
function activeCharacter(ctx) {
    try {
        const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
        const idx = Number(ctx.characterId);
        const ch = Number.isInteger(idx) && idx >= 0 ? chars[idx] : null;
        return ch || {};
    } catch {
        return {};
    }
}

/** 角色卡的可执行字段（description / personality / scenario / creator_notes / depth_prompt）。 */
function charFields(char) {
    const d = char?.data || char || {};
    return {
        name: str(char?.name || d.name),
        description: str(d.description),
        personality: str(d.personality),
        scenario: str(d.scenario),
        creatorNotes: str(d.creator_notes),
        depthPrompt: str(d?.extensions?.depth_prompt?.prompt),
    };
}

/** 用户人设描述。 */
function personaDescription(ctx) {
    try {
        return str(ctx.powerUserSettings?.persona_description);
    } catch {
        return '';
    }
}

/**
 * 凑「这次要翻哪几本世界书」。
 * 顺带把每本书的来源标注出来，方便日志里看清楚是漏了哪一类。
 */
function collectBookNames(ctx, char) {
    const out = [];
    const seen = new Set();
    const add = (name, from) => {
        const n = str(name).trim();
        if (!n || seen.has(n)) return;
        seen.add(n);
        out.push({ name: n, from });
    };

    const pu = ctx.powerUserSettings || {};
    const wi = pu.world_info || {};

    // ① 角色卡主书
    add(char?.data?.extensions?.world, '角色卡主书');

    // ② 角色卡附加书：power_user.world_info.charLore = [{ name: 角色文件名, extraBooks: [...] }]
    try {
        const lore = Array.isArray(wi.charLore) ? wi.charLore : [];
        const fileName = str(char?.avatar || char?.name);
        for (const item of lore) {
            if (fileName && str(item?.name) === fileName && Array.isArray(item?.extraBooks)) {
                for (const b of item.extraBooks) add(b, '角色卡附加书');
            }
        }
    } catch { /* 忽略 */ }

    // ③ 群聊里每个成员卡绑的书
    try {
        const gid = ctx.groupId;
        if (gid) {
            const groups = Array.isArray(ctx.groups) ? ctx.groups : [];
            const group = groups.find(g => str(g?.id) === str(gid));
            const members = Array.isArray(group?.members) ? group.members : [];
            const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
            for (const m of members) {
                const memberChar = chars.find(c => str(c?.avatar) === str(m));
                add(memberChar?.data?.extensions?.world, '群成员卡');
            }
        }
    } catch { /* 忽略 */ }

    // ④ 聊天绑定书（chat_metadata.world_info）
    try {
        add(ctx.chatMetadata?.world_info, '聊天绑定');
    } catch { /* 忽略 */ }

    // ⑤ 人设绑定书
    add(pu.persona_description_lorebook, '人设绑定');

    // ⑥ 酒馆「世界书」面板里勾选的全局书
    try {
        const globalSelect = Array.isArray(wi.globalSelect)
            ? wi.globalSelect
            : (Array.isArray(ctx.selectedWorldInfo) ? ctx.selectedWorldInfo : []);
        for (const b of globalSelect) add(b, '全局勾选');
    } catch { /* 忽略 */ }

    return out;
}

/**
 * 拼扫描文本：最近 N 轮正文（全文，不截断）+ 角色卡字段 + 用户人设。
 *
 * 这一步是「能命中多少」的关键 —— 酒馆自己只扫 2 条消息，我们把整段正文都放进来。
 */
function buildScanText(ctx, cfg, char) {
    const parts = [];
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];

    if (chat.length) {
        const turns = Math.max(0, Number(cfg?.chatHistoryTurns) || 0);
        let take = chat;
        if (turns > 0) {
            const n = turnsToMessages(ctx, turns);
            if (Number.isFinite(n) && n > 0) take = chat.slice(-n);
        }
        for (const m of take) {
            const mes = str(m?.mes);
            if (!mes) continue;
            const name = str(m?.name);
            parts.push(name ? `${name}: ${mes}` : mes);
        }
    }

    const f = charFields(char);
    for (const v of [f.description, f.personality, f.scenario, f.creatorNotes, f.depthPrompt, personaDescription(ctx)]) {
        if (v) parts.push(v);
    }

    let text = parts.join('\n');
    if (text.length > MAX_SCAN_CHARS) text = text.slice(-MAX_SCAN_CHARS);
    return text;
}

/** 单条条目该不该收（不看关键词，只看条目的静态状态）。 */
function entryIsUsable(e) {
    if (!e || typeof e !== 'object') return false;
    if (e.disable === true) return false;
    if (e.vectorized === true) return false;
    const content = str(e.content).trim();
    if (!content) return false;
    if (content.startsWith(SELF_MARK)) return false;
    const name = str(e.comment || e.name || '');
    if (name.startsWith(SELF_MARK)) return false;
    return true;
}

/** 单条 key 是否在扫描文本里出现（支持 /正则/、大小写、整词）。 */
function keyMatches(haystack, rawKey, entry) {
    const key = str(rawKey).trim();
    if (!key) return false;

    // 酒馆支持把 key 写成 /正则/ —— 照 parseRegexFromString 的思路简化处理
    const re = /^\/(.+)\/([gimsuy]*)$/.exec(key);
    if (re) {
        try {
            return new RegExp(re[1], re[2].replace('g', '')).test(haystack);
        } catch {
            return false;
        }
    }

    const caseSensitive = entry?.caseSensitive === true;
    const whole = entry?.matchWholeWords === true;
    const hay = caseSensitive ? haystack : haystack.toLowerCase();
    const needle = caseSensitive ? key : key.toLowerCase();

    if (!whole) return hay.includes(needle);
    if (/\s/.test(needle)) return hay.includes(needle);
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\W)(${esc})(?:$|\\W)`).test(hay);
}

/** 递归 / 概率 / 分组这些高级开关，我们只做最保守的处理：不递归、按概率丢弃。 */
function passProbability(entry) {
    if (entry?.useProbability === false) return true;
    const p = Number(entry?.probability);
    if (!Number.isFinite(p) || p >= 100) return true;
    if (p <= 0) return false;
    return Math.random() * 100 < p;
}

/** 从 loadWorldInfo 的返回值里取出「书名 → 条目数组」。 */
function entriesOf(data) {
    const bag = data?.entries;
    if (!bag) return [];
    return Array.isArray(bag) ? bag : Object.values(bag);
}

/**
 * 抓当前上下文命中的世界书条目。
 *
 * @returns {Promise<{text: string, count: number, error: string, raw: number, scanned: number, diag: object}>}
 *   text  —— 收上来的全部条目正文（空行分隔）
 *   diag  —— 诊断信息：翻了哪几本书、每本多少条、命中多少条、扫描文本多长、酒馆补了几条
 */
export async function collectWorldbook(cfg, ctxArg) {
    const empty = { text: '', count: 0, error: '', raw: 0, scanned: 0, diag: {} };
    const ctx = ctxArg || getContext();
    if (!ctx || cfg?.worldbook === false) return empty;
    if (typeof ctx.loadWorldInfo !== 'function') {
        return { ...empty, error: '这个酒馆版本没有 loadWorldInfo，读不到世界书。' };
    }

    const char = activeCharacter(ctx);
    const scanText = buildScanText(ctx, cfg, char);
    const books = collectBookNames(ctx, char);
    if (!books.length) {
        return { ...empty, scanned: scanText.length, error: '没找到任何要读的世界书（角色卡没绑书、全局也没勾）。' };
    }

    const picked = [];          // { book, uid, entry, why }
    const seen = new Set();
    const perBook = [];

    for (const { name, from } of books) {
        let data = null;
        try {
            data = await ctx.loadWorldInfo(name);
        } catch { /* 单本失败不影响其它本 */ }
        const list = entriesOf(data);
        let hit = 0;
        let usable = 0;

        for (const entry of list) {
            if (!entryIsUsable(entry)) continue;
            usable += 1;

            let why = '';
            if (entry.constant === true) {
                why = '常驻';
            } else {
                const keys = Array.isArray(entry.key) ? entry.key : [];
                if (!keys.length) continue;
                const matched = keys.find(k => keyMatches(scanText, k, entry));
                if (!matched) continue;
                why = '命中';
            }
            if (!passProbability(entry)) continue;

            const uid = str(entry.uid ?? '');
            const dedupe = `${name}#${uid}#${str(entry.content).slice(0, 40)}`;
            if (seen.has(dedupe)) continue;
            seen.add(dedupe);
            picked.push({ book: name, uid, entry, why });
            hit += 1;
        }

        perBook.push({ book: name, from, total: list.length, usable, hit });
    }

    // ⑦ 再问一遍酒馆，把它的激活结果也合进来（只增不减，按 书名#uid 去重）
    let tavernAdded = 0;
    if (typeof ctx.getWorldInfoPrompt === 'function' && scanText) {
        try {
            const f = charFields(char);
            const globalScanData = {
                personaDescription: personaDescription(ctx),
                characterDescription: f.description,
                characterPersonality: f.personality,
                characterDepthPrompt: f.depthPrompt,
                scenario: f.scenario,
                creatorNotes: f.creatorNotes,
                trigger: 'normal',
            };
            const chatArr = (Array.isArray(ctx.chat) ? ctx.chat : []).slice(-40)
                .map(m => str(m?.mes).slice(0, 2000)).reverse();
            const maxContext = Number(ctx.maxContext) > 0 ? Number(ctx.maxContext) : 8192;
            const res = await ctx.getWorldInfoPrompt(chatArr, maxContext, true, globalScanData);
            const extra = [];
            for (const v of [res?.worldInfoBefore, res?.worldInfoAfter]) {
                const s = str(v).trim();
                if (s) extra.push(s);
            }
            for (const d of (res?.worldInfoDepth || [])) {
                for (const one of (Array.isArray(d?.entries) ? d.entries : [d?.content])) {
                    const s = str(one).trim();
                    if (s) extra.push(s);
                }
            }
            for (const chunk of extra) {
                const dedupe = `tavern#${chunk.slice(0, 60)}`;
                if (seen.has(dedupe)) continue;
                // 已经在我们收的正文里出现过就不再重复
                if (picked.some(p => str(p.entry.content).trim() === chunk)) continue;
                seen.add(dedupe);
                picked.push({ book: '（酒馆本轮激活）', uid: '', entry: { content: chunk }, why: '酒馆' });
                tavernAdded += 1;
            }
        } catch { /* 酒馆那一路失败无所谓，我们已经自己收过了 */ }
    }

    // 排序：常驻在前，其余按 order 从大到小（与酒馆自己的排序习惯一致）
    picked.sort((a, b) => {
        const ac = a.entry.constant === true ? 0 : 1;
        const bc = b.entry.constant === true ? 0 : 1;
        if (ac !== bc) return ac - bc;
        return (Number(b.entry.order) || 100) - (Number(a.entry.order) || 100);
    });

    const pieces = picked.map(p => {
        const where = str(p.entry.comment || p.entry.name || p.book);
        const body = str(p.entry.content).trim();
        return `〔${where}〕\n${body}`;
    }).filter(Boolean);

    const text = pieces.join('\n\n').trim();
    const diag = {
        books: perBook,
        scanChars: scanText.length,
        constant: picked.filter(p => p.why === '常驻').length,
        matched: picked.filter(p => p.why === '命中').length,
        tavern: tavernAdded,
    };

    if (!text) {
        const bookNames = perBook.map(b => `${b.book}(${b.total})`).join('、');
        return { ...empty, scanned: scanText.length, diag, error: `世界书一本都没命中。翻过：${bookNames}` };
    }

    return {
        text,
        count: pieces.length,
        error: '',
        raw: text.length,
        scanned: scanText.length,
        diag,
    };
}
