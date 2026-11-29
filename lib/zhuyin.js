/**
 * 注音（ㄅㄆㄇㄈ）编码 —— 破限里最省 token 的一种"藏字"办法。
 *
 * 为什么值得单独做一个档位：
 *   一个汉字写成 `\u4E2D` 是 6 个 ASCII 字符（≈3 token），
 *   写成 `⟦U:4E2D⟧` 是 9 个 ASCII 字符（≈4 token），
 *   而注音 `ㄓㄨㄥ` 只有 3 个字符（≈2 token，汉字本身也是 1~2 token）。
 *   三者对分词器的效果一样 —— 都切不出原词；但对 token 的消耗差一倍到三倍。
 *   上次「转义一开就 400（input 126 万 token）」就是被码点转义撑爆的。
 *
 * 两种用法（都在本文件里，互不干扰）：
 *   1. maskZhuyin(text, words)  —— 只把命中的敏感词换成注音。词级，几乎不涨 token。
 *                                  这是默认推荐用法，也是「双马尾」插件页那个「注音」档做的事。
 *   2. escapeZhuyin(text)       —— 整段转注音。段级，用来替代码点整包转义，
 *                                  同样整段转，token 只有码点版的 1/3。
 *
 * 还原：restoreZhuyin(text, pairs) 按长度从长到短替换回去。
 * 自动生成的注音没有声调、可能有歧义（同音词），所以每次都把「注音串 → 原词」
 * 记进 pairs 一起带回去，保证 100% 往返。查不到的字绝不瞎转，原样保留。
 */

import {
    PINYIN_MAP,
    EXTRA_PINYIN_MAP,
    PY_TO_ZY_SPECIAL,
    PY_TO_ZY_INIT,
    PY_TO_ZY_FIN,
    PY_TO_ZY_JQX_U,
    MASK_ROWS,
} from './zhuyin-data.js';

/** 手工词条：词 → 带声调注音。命中就直接用，比自动转准。 */
const MANUAL = new Map(MASK_ROWS);

/** 手工词条的注音 → 词，用来查歧义。 */
const MANUAL_REVERSE = new Map();
for (const [word, zy] of MANUAL) {
    if (!MANUAL_REVERSE.has(zy)) MANUAL_REVERSE.set(zy, word);
}

/** 注音字符区间（ㄅ U+3105 ~ ㆴ U+31B4）。 */
const ZY_RX = /[\u3105-\u312f]/;

/**
 * 拼音 → 注音符号。
 * 声母优先两字母（zh/ch/sh），韵母走表；j/q/x 后面跟 ü 系的要单独查。
 * 查不到返回空串 —— 调用方据此决定"这个字不转"。
 */
export function pinyinToZhuyin(py) {
    const s = String(py || '').toLowerCase();
    if (!s) return '';
    if (PY_TO_ZY_SPECIAL[s]) return PY_TO_ZY_SPECIAL[s];

    let ini = '';
    let rest = s;
    if (s.startsWith('zh') || s.startsWith('ch') || s.startsWith('sh')) {
        ini = s.slice(0, 2);
        rest = s.slice(2);
    } else if (PY_TO_ZY_INIT[s[0]]) {
        ini = s[0];
        rest = s.slice(1);
    }
    const fin = (ini === 'j' || ini === 'q' || ini === 'x') && PY_TO_ZY_JQX_U[rest]
        ? PY_TO_ZY_JQX_U[rest]
        : PY_TO_ZY_FIN[rest];
    if (!fin) return '';
    return (ini ? PY_TO_ZY_INIT[ini] : '') + fin;
}

/** 查一个字的注音（无声调）。查不到返回空串。 */
function charToZhuyin(ch) {
    const py = PINYIN_MAP[ch] || EXTRA_PINYIN_MAP[ch];
    if (!py) return '';
    return pinyinToZhuyin(py);
}

/**
 * 把一个词转成注音串（无声调）。任何一个字查不到就整个失败 ——
 * 宁可不转，也不能转一半让模型读成别的词。
 *
 * @returns {{text: string, ok: boolean}}
 */
export function wordToZhuyin(word) {
    const plain = String(word || '');
    if (!plain) return { text: '', ok: false };
    // 手工词条优先：带声调、更准确。
    if (MANUAL.has(plain)) return { text: MANUAL.get(plain), ok: true };

    // 含英文字母/日文假名的，注音表达不了，交给调用方决定回退。
    if (/[A-Za-z\u3040-\u30ff]/.test(plain)) return { text: '', ok: false };

    const out = [];
    let numBuf = '';
    let hasZy = false;
    for (const ch of Array.from(plain)) {
        // 数字、波浪号、连字符原样留着（"R18"、"3P" 这类靠这些字符表意）。
        if (/[0-9~～\-]/.test(ch)) { numBuf += ch; continue; }
        if (/\s/.test(ch)) continue;
        if (numBuf) { out.push(numBuf); numBuf = ''; }
        const zy = charToZhuyin(ch);
        if (!zy) return { text: '', ok: false };
        out.push(zy);
        hasZy = true;
    }
    if (numBuf) out.push(numBuf);
    if (!hasZy) return { text: '', ok: false };
    return { text: out.join(' '), ok: true };
}

/**
 * 词级注音：把命中的词换成注音，其余一个字都不动。
 * 这是 token 代价最小的破限手段（只涨命中的那几个词）。
 *
 * @param {string} text
 * @param {string[]} words 要转换的词（按长度降序内部会处理）
 * @param {(msg: string) => void} [onSkip] 遇到转不了（英文/生僻字）的词时回调一次，便于统计
 * @returns {{text: string, hits: number, skipped: number, pairs: Array<[string,string]>}}
 */
export function maskZhuyin(text, words, onSkip) {
    const src = String(text || '');
    const list = (Array.isArray(words) ? words : [])
        .map(w => String(w || '').trim())
        .filter(w => w.length > 0)
        .sort((a, b) => b.length - a.length);
    if (!src || !list.length) return { text: src, hits: 0, skipped: 0, pairs: [] };

    // 先把能转的和不能转的分开，避免每次回调都重算。
    const usable = [];
    let skipped = 0;
    for (const w of list) {
        const r = wordToZhuyin(w);
        if (r.ok) usable.push([w, r.text]);
        else skipped++;
    }
    if (onSkip && skipped) onSkip(`有 ${skipped} 个词注音转不了（含英文或生僻字），这些词这次按原样发出`);

    if (!usable.length) return { text: src, hits: 0, skipped, pairs: [] };

    // 歧义检查：两个不同的词映射到同一个注音串时，后一个不转（否则还原会错）。
    const seen = new Map();
    const final = [];
    for (const [w, zy] of usable) {
        const prev = seen.get(zy);
        if (prev !== undefined) {
            if (prev !== w) skipped++;
            continue;
        }
        // 手工表的注音也不能和自动生成的撞。
        const manualOwner = MANUAL_REVERSE.get(zy);
        if (manualOwner !== undefined && manualOwner !== w) { skipped++; continue; }
        seen.set(zy, w);
        final.push([w, zy]);
    }
    if (!final.length) return { text: src, hits: 0, skipped, pairs: [] };

    // 用一个临时占位符避免"替换出来的注音又被后面的词匹配到"。
    const slots = [];
    let out = src;
    for (const [w, zy] of final) {
        if (!out.includes(w)) continue;
        const token = `\u0000${slots.length}\u0000`;
        slots.push(zy);
        out = out.split(w).join(token);
    }
    let hits = slots.length;
    if (!hits) return { text: src, hits: 0, skipped, pairs: [] };
    out = out.replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)] ?? m);

    // 还原表：只记真正用到的词。
    const used = final.filter(([w]) => src.includes(w));
    return { text: out, hits, skipped, pairs: used.map(([w, zy]) => [zy, w]) };
}

/**
 * 整段注音转义：逐字转，编码不了的字退成码点，绝不会丢字、也不会还原错。
 *
 * 为什么必须返回 pairs：注音是**同音字共用一个串**的（中/钟/忠/终 都是 ㄓㄨㄥ）。
 * 单靠注音本身无法唯一还原，所以每转一个不同的字就把「注音 → 这个字」记下来。
 * 如果同一个注音串已经被别的字占用（真的撞车了），这个字回退成码点 ⟦U:XXXX⟧ ——
 * 码点是自描述的，不需要表也能还原。这样保证 100% 往返。
 *
 * 只转汉字。ASCII、标点、空白、emoji 原样留着 —— 转它们纯属白烧 token，
 * 而且会破坏 JSON 结构（引号、括号、逗号）。
 *
 * @returns {{text: string, hits: number, pairs: Array<[string,string]>, fallback: number}}
 */
export function escapeZhuyin(text) {
    const src = String(text || '');
    if (!src) return { text: src, hits: 0, pairs: [], fallback: 0 };
    let hits = 0;
    let fallback = 0;
    const owner = new Map(); // 注音串 → 它是哪个字
    const out = [];
    let prevWasZy = false;
    for (const ch of Array.from(src)) {
        if (!/[\u4e00-\u9fa5]/.test(ch)) {
            out.push(ch);
            prevWasZy = false;
            continue;
        }
        const zy = charToZhuyin(ch);
        if (!zy) { out.push(ch); prevWasZy = false; continue; }
        const prev = owner.get(zy);
        if (prev !== undefined && prev !== ch) {
            // 同音撞车：交给码点，保证还原不出错。
            out.push(`⟦U:${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧`);
            fallback++;
            prevWasZy = false;
            continue;
        }
        if (prev === undefined) owner.set(zy, ch);
        // 两个注音紧挨着时要插一个空格：注音本身不是自定界的（ㄓ + ㄨㄥ 会拼成 ㄓㄨㄥ）。
        // 汉字与非注音之间不插，免得把标点、JSON 结构撑开。
        if (prevWasZy) out.push(' ');
        out.push(zy);
        hits++;
        prevWasZy = true;
    }
    const pairs = Array.from(owner.entries()).map(([zy, ch]) => [zy, ch]);
    return { text: out.join(''), hits, pairs, fallback };
}

/**
 * 还原注音。按注音串长度从长到短替换，避免短串先把长串切碎。
 * 不在表里的注音（模型自己写出来的）原样保留。
 */
export function restoreZhuyin(text, pairs) {
    const src = String(text || '');
    if (!src || !ZY_RX.test(src)) return src;
    const all = [];
    const seen = new Set();
    for (const p of (Array.isArray(pairs) ? pairs : [])) {
        if (!Array.isArray(p) || !p[0] || !p[1] || seen.has(p[0])) continue;
        seen.add(p[0]);
        all.push(p);
    }
    // MANUAL 是「词 → 注音」，这里要反过来用，别把方向弄反（会还原出一堆汉字当注音）。
    for (const [word, zy] of MANUAL) {
        if (!seen.has(zy)) { seen.add(zy); all.push([zy, word]); }
    }
    all.sort((a, b) => b[0].length - a[0].length);
    let out = src;
    for (const [zy, word] of all) {
        if (out.indexOf(zy) === -1) continue;
        out = out.split(zy).join(word);
    }
    return out;
}

/** 文本里有没有注音字符（用来判断要不要走还原）。 */
export function hasZhuyin(text) {
    return ZY_RX.test(String(text || ''));
}
