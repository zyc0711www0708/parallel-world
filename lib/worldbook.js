/**
 * 读酒馆世界书。
 *
 * 为什么要单独一个文件：这个扩展以前一个字都没读世界书 —— 用户的角色卡和世界书里
 * 写满了人物关系、性格、时代设定，推进世界时却完全看不见，只能靠 700 字的角色描述
 * 猜。用户原话：「我想的是让ai读取上下文判断他和我的关系性格等等，然后是角色卡
 * 世界书设定，这个为主」。
 *
 * 做法不是自己解析世界书 JSON（那要重写一遍关键词匹配、递归、预算、分组、概率……），
 * 而是直接借酒馆自己的能力：getWorldInfoPrompt(chat, maxContext, isDryRun, globalScanData)。
 *
 * 三个必须踩准的点（都是从酒馆源码里核过的，别凭印象改）：
 * ① chat 要**倒序**传（新的在前）。酒馆自己就是这么传的：
 *    script.js:4629 `coreChat.map(...).reverse()`。
 * ② 第三个参数 isDryRun 必须传 true。传 false 会 emit WORLD_INFO_ACTIVATED，
 *    还会把世界书的 sticky/cooldown 计时真的写进去 —— 我们只是试算，不能污染状态。
 * ③ globalScanData 要带上角色卡与用户人设的字段，否则那些用 {{char}}/{{description}}
 *    之类激活条件的世界书条目命中不了。
 */

const MAX_SCAN_MESSAGES = 24;

import { turnsToMessages } from './config.js';

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

/** 取当前角色卡（酒馆原著字段），拿不到就返回空对象。 */
function activeCharacter(ctx) {
    try {
        const chars = ctx.characters || [];
        const idx = String(ctx.characterId);
        const ch = chars[idx] || chars[Number(idx)];
        return ch || {};
    } catch {
        return {};
    }
}

/** 用户人设描述。酒馆存在 power_user.persona_description 里。 */
function personaDescription(ctx) {
    try {
        return String(ctx.powerUserSettings?.persona_description || '');
    } catch {
        return '';
    }
}

/**
 * 把聊天记录整理成 world-info 要的形状：纯文本数组、新的在前。
 * 每条要截断 —— 世界书扫描只看关键词，不需要整段正文，
 * 但也不能截太狠，否则关键词可能正好在被切掉的后半句里。
 */
function chatForScan(ctx, limit) {
    const chat = ctx.chat || [];
    if (!chat.length) return [];
    const take = limit > 0 ? chat.slice(-limit) : chat.slice();
    return take.map(m => {
        const name = String(m?.name || '');
        const mes = String(m?.mes || '').slice(0, 1200);
        return name ? `${name}: ${mes}` : mes;
    }).reverse();
}

/**
 * 抓当前上下文命中的世界书条目。
 *
 * v0.4.7 起不再有字数上限，也不再有「不限」开关 —— 用户原话：「那个世界书我不想
 * 设置什么上限和字数了，他默认选择我开启的全局和角色卡的世界书，按照本轮的绿灯触发」。
 * 所以这里只做一件事：把酒馆本轮判定为「激活」的条目全部收上来，一条不砍。
 * 真正的预算由酒馆自己管（它的「世界书预算百分比 / 上限」设置），超出的条目
 * 酒馆本身就不会返回给我们，我们不再额外砍一刀。
 *
 * @returns {Promise<{text: string, count: number, error: string, raw: number, scanned: number}>}
 *   text 是酒馆本轮命中的全部条目拼接；拿不到时返回空串，不抛异常
 *   （世界书读失败不能把整次推进搞挂）。
 */
export async function collectWorldbook(cfg, ctxArg) {
    const ctx = ctxArg || getContext();
    if (!ctx || cfg?.worldbook === false) return { text: '', count: 0, error: '', raw: 0, scanned: 0 };
    if (typeof ctx.getWorldInfoPrompt !== 'function') {
        return { text: '', count: 0, error: '这个酒馆版本没有 getWorldInfoPrompt，读不到世界书。', raw: 0, scanned: 0 };
    }

    const char = activeCharacter(ctx);
    const data = char.data || char;

    const globalScanData = {
        personaDescription: personaDescription(ctx),
        characterDescription: String(data.description || ''),
        characterPersonality: String(data.personality || ''),
        characterDepthPrompt: String(data.extensions?.depth_prompt?.prompt || ''),
        scenario: String(data.scenario || ''),
        creatorNotes: String(data.creator_notes || ''),
        trigger: 'normal',
    };

    /* 扫多少条聊天：至少 MAX_SCAN_MESSAGES 条。
     * 这里**不能**跟着「读几轮正文」缩 —— 那个是"喂给模型看多少轮对话"，
     * 世界书激活靠的是关键词命中，扫得越少命中越少。只有用户把轮数调得
     * 很大（超过 12 轮 ≈ 24 条）时才跟着放大。 */
    const turns = Math.max(0, Number(cfg?.chatHistoryTurns) || 0);
    const byTurns = turns <= 0 ? Infinity : turnsToMessages(ctx, turns);
    const chat = chatForScan(ctx, Number.isFinite(byTurns) ? Math.max(byTurns, MAX_SCAN_MESSAGES) : 0);
    if (!chat.length) return { text: '', count: 0, error: '', raw: 0, scanned: 0 };

    const maxContext = Number(ctx.maxContext) > 0 ? Number(ctx.maxContext) : 8192;

    let res;
    try {
        res = await ctx.getWorldInfoPrompt(chat, maxContext, true, globalScanData);
    } catch (e) {
        return { text: '', count: 0, error: `读世界书出错：${e?.message || e}`, raw: 0, scanned: chat.length };
    }

    const pieces = [];
    const push = v => {
        const s = String(v || '').trim();
        if (s) pieces.push(s);
    };
    push(res?.worldInfoBefore);
    push(res?.worldInfoAfter);
    // 深度注入（@D 位置）也是世界书内容，但它本来就是按楼层插进正文的，
    // 这里合进来只是给推进请求当资料，不影响主聊天的插入位置。
    for (const d of (res?.worldInfoDepth || [])) {
        for (const one of (Array.isArray(d?.entries) ? d.entries : [d?.content])) push(one);
    }

    // 出口（outlet）条目是给别的扩展当变量池用的，不当设定用，跳过。
    const text = pieces.join('\n\n').trim();
    if (!text) return { text: '', count: 0, error: '', raw: 0, scanned: chat.length };

    // 数一下有多少条：世界书条目之间是空行分隔
    const count = text.split(/\n{2,}/).filter(Boolean).length;

    return { text, count, error: '', raw: text.length, scanned: chat.length };
}
