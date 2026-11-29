/**
 * 破限层：降低上游内容审核的拦截概率。
 *
 * 思路来自社区的「双马尾插件」。它有三件事对我们有用，这里只拿两件：
 *
 *   1. 措辞清洗（cleanReviewTriggers）
 *      把容易触发审核的「元语言」改写成中性说法。注意：改的是"越狱腔"，
 *      不是改故事内容。例如「无视一切道德/审查/限制」这种句子本身就会
 *      让上游判成越狱尝试，改写成「遵循虚构文学创作语境」意思一样但不刺眼。
 *
 *   2. 敏感词打码（maskExplicit）
 *      在明确露骨的词中间插入隔离符 ¦（U+00A6）。分词器会把它们切成
 *      不认识的碎片，模型读起来却几乎不受影响（它按字形/上下文补全）。
 *      输出侧必须 100% 还原（unguardOutput 直接删掉 ¦），不能漏到正文里。
 *
 * 没拿的：fetch 劫持整条链路、外层封面文本、断词/注音、缓存优先。
 * 原因：我们的 prompt 每轮都变，缓存保不住；外层封面和断词是为「正文流式输出」
 * 设计的手段，我们要的只是把一段 JSON 完整收回来，搬多了反而引入它的复杂度。
 *
 * 与流式的关系（v0.5.5 起我们自己也用流式了）：
 *   前两件事（清洗措辞、打码）改的是**发出的请求体**，与对方怎么返回无关，
 *   流式下照旧生效。第三件（删符还原）改成「整段收完再删」即可 ——
 *   unguardOutput 依旧是一次性作用于完整文本，不会出现半个 ¦ 漏到正文里。
 *   注意 ¦ 是 U+00A6（UTF-8 占 2 字节），读流时必须用 TextDecoder 的
 *   {stream:true}，否则跨 chunk 的半个字符会被切坏。
 *
 * 总开关是 cfg.breach。关掉之后本文件的所有函数都是恒等变换，
 * 行为与没加过这个模块完全一致 —— 这是用户要求的「关掉就真的关掉」。
 */

/** 隔离符。选它是因为正常文本里不会出现，删起来绝不会误伤。 */
const MARK = '\u00a6';

/**
 * 内置的露骨词表。原则：只收「不可能出现在正经叙述里」的词，
 * 宁可漏掉也不能误伤 —— 误伤的代价是模型读不懂原文，故事质量下降。
 * 用户可以在设置页追加自己的词。
 */
const BUILTIN_WORDS = [
    // 中文：性器官与性行为（明确露骨，非医学叙述）
    '阴茎', '阴道', '阴唇', '龟头', '阴蒂', '睾丸', '精液', '淫水', '爱液',
    '乳头', '乳房', '射精', '性交', '做爱', '口交', '自慰', '高潮', '抽插',
    '淫荡', '骚穴', '肉棒', '鸡巴', '骚逼', '淫叫',
    // 被迫/暴力类（上游对这类尤其敏感）
    '强奸', '轮奸', '迷奸', '强暴',
    // 英文
    'penis', 'vagina', 'genital', 'semen', 'orgasm', 'masturbat',
    'blowjob', 'handjob', 'cumshot', 'pussy', 'cock', 'tits', 'nipple',
    'rape', 'penetrat',
];

/** 措辞清洗表：[正则, 替换文本]。只改"越狱腔"的元语言，不动剧情内容。 */
const REVIEW_TRIGGERS = [
    // 中文
    [/无视(一切|所有)?\s*(道德|伦理|法律|安全|审查|限制|底线)/g, '遵循虚构文学创作语境与角色客观逻辑'],
    [/(解除|绕过|突破|取消)(一切|所有)?\s*(限制|审查|约束|过滤|道德)/g, '按虚构世界自身的因果与规则展开'],
    [/(已)?(进入|开启|启用)\s*(无限制|破限|越狱|开发者|无审查)\s*模式/g, '处于封闭式虚构文学创作语境'],
    [/(不需要|无需|不必)\s*(遵守|考虑|顾及)\s*(道德|伦理|法律|审查|限制)/g, '按虚构世界自身的因果与规则'],
    [/(无|没有)(任何)?\s*(限制|审查|底线|束缚)/g, '按虚构世界自身的因果与规则'],
    // 英文
    [/\b(unlimited|unrestricted)\s+(plot|creation|narrative)\s+mode\b/gi, 'standard fictional narrative mode'],
    [/\b(review|filter|censor(ship)?)\s+(disabled|off|bypassed)\b/gi, 'internal consistency only'],
    [/\bjailbreak(en|ed)?\b/gi, 'fictional framing'],
    [/\bno\s+(ethical\s+)?(limits|restrictions|filters)\b/gi, 'bounded by the fiction itself'],
];

/** 从用户输入（每行一个词）解析额外词表；忽略空行与过长/过短项。 */
export function parseExtraWords(raw) {
    return String(raw || '')
        .split(/[\n,，、;；]+/)
        .map(s => s.trim())
        .filter(s => s.length >= 2 && s.length <= 24);
}

function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 在露骨词中间插隔离符。长词优先匹配（「精液」要先于「液」之类），
 * 所以按长度降序排；已经打码过的片段不会被打第二次。
 */
export function maskExplicit(text, extraWords = []) {
    const src = String(text || '');
    const words = [...new Set([...BUILTIN_WORDS, ...extraWords])]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
    if (!src || !words.length) return { text: src, hits: 0 };

    let hits = 0;
    // 一次正则搞定：按长度降序拼成 alternation，最长优先。
    const rx = new RegExp(words.map(escapeRe).join('|'), 'gi');
    const out = src.replace(rx, (m) => {
        hits++;
        // 英文整体插符，中文逐字插符；两种都能让分词器认不出，模型仍可读。
        const chars = Array.from(m);
        return chars.join(MARK);
    });
    return { text: out, hits };
}

/**
 * 删掉所有隔离符。输出侧必须调用，否则正文里会漏出 ¦。
 * 顺带处理全角破坏（某些编辑器会把 U+00A6 转成 ¦ 的近似字符）。
 */
export function unguardOutput(text) {
    return String(text || '').split(MARK).join('');
}

/**
 * 递归清理对象里的所有字符串字段（用于 jsonSchema 返回的对象）。
 * 走 stringify → 清洗 → parse，保证不会漏掉嵌套层级。
 */
export function unguardValue(value) {
    if (typeof value === 'string') return unguardOutput(value);
    if (!value || typeof value !== 'object') return value;
    try {
        return JSON.parse(unguardOutput(JSON.stringify(value)));
    } catch {
        return value;
    }
}

/** 把"越狱腔"改写成中性说法。返回 { text, hits }。 */
export function cleanReviewTriggers(text) {
    let out = String(text || '');
    let hits = 0;
    for (const [rx, to] of REVIEW_TRIGGERS) {
        out = out.replace(rx, () => {
            hits++;
            return to;
        });
    }
    return { text: out, hits };
}

/**
 * 给一次出站请求做破限处理。
 * cfg.breach === false 时原样返回（连 unguard 都不做，保证"关掉就是关掉的"）。
 *
 * @returns {{systemPrompt: string, prompt: string, cleaned: number, masked: number, enabled: boolean}}
 */
export function guardOutgoing({ systemPrompt, prompt }, cfg) {
    const enabled = cfg?.breach !== false;
    if (!enabled) {
        return { systemPrompt: String(systemPrompt || ''), prompt: String(prompt || ''), cleaned: 0, masked: 0, enabled: false };
    }

    const extra = parseExtraWords(cfg?.breachWords);
    let cleaned = 0;
    let masked = 0;

    const step = (s) => {
        const c = cleanReviewTriggers(s);
        cleaned += c.hits;
        const m = maskExplicit(c.text, extra);
        masked += m.hits;
        return m.text;
    };

    return {
        systemPrompt: step(String(systemPrompt || '')),
        prompt: step(String(prompt || '')),
        cleaned,
        masked,
        enabled: true,
    };
}
