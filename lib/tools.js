/**
 * 工具强塞输出（v0.9.0）
 *
 * 思路来自用户那套预设的「防截断2.0」：它要求模型把所有正文都放进 `game_content`
 * 函数工具的 content 参数里，而不是直接回一段聊天文本。我们照同一个机制做，
 * 但工具是自己的：
 *
 *   工具名 submit_world，参数就是我们的世界 JSON（lib/schema.js 的 WORLD_SCHEMA）
 *
 * 为什么这招对我们特别划算：
 *   ① 工具参数是**一次性交回**的结构化数据，不是逐字流出来的正文 —— 走的是另一条审核路径；
 *   ② 参数本来就是 JSON，不用再从散文里抠 `{`…`}`，「找不到可解析的 JSON」这类错误直接消失；
 *   ③ 流式仍然能用，只是要累加 `delta.tool_calls[i].function.arguments` 的分片。
 *
 * 上游不认 tools 时（很多中转会 400），generate.js 会自动脱掉 tools 再试一次，
 * 并且把「这次没用上工具」如实报给上层 —— 不假装成功。
 */

import { WORLD_SCHEMA } from './schema.js';

export const WORLD_TOOL_NAME = 'submit_world';

/** 给请求体用的 tools 数组（OpenAI 兼容格式）。 */
export function worldTools() {
    return [{
        type: 'function',
        function: {
            name: WORLD_TOOL_NAME,
            description: [
                '提交本轮的世界推演结果。',
                '不要用普通文本回答：本轮所有结果都必须通过这个工具交回，参数就是世界状态 JSON。',
            ].join(''),
            parameters: WORLD_SCHEMA,
        },
    }];
}

/** 强制模型必须调这个工具（OpenAI 兼容写法；有的中转只认字符串形式，generate.js 会两种都试）。 */
export function worldToolChoice() {
    return { type: 'function', function: { name: WORLD_TOOL_NAME } };
}

/**
 * 追加到 system 末尾的指令。和预设里那条「防截断2.0」是一回事，
 * 只是把工具名换成我们的，并且明确说「参数是 JSON 对象，不是字符串」。
 */
export const TOOL_INSTRUCTION = [
    '<output_method>',
    '# 非常重要！',
    '# 严禁直接用普通文本回答，**所有结果**必须调用 submit_world 工具提交。',
    '# 参数就是一个 JSON 对象：modules / npcs / inject 这些字段按上面「输出格式要求」的说明填。',
    '# 不要把这些字段再包成字符串，也不要输出任何解释性文字。',
    '</output_method>',
].join('\n');

/**
 * 输出侧编码（v0.9.0，默认关）。来自预设里那条「防截断 1.0」：
 * 要求模型把正文里的字写成 \uXXXX 码点，发回来我们再解回正常字。
 * 壳子自己不会解 —— 解码统一在 lib/guard.js 的 unguardOutput 里做（永远在跑）。
 */
export const OUTPUT_ENCODE_INSTRUCTION = [
    '<output_encode>',
    '# 输出时把所有汉字/英文字符写成 Unicode 码点形式，例如 \\u4f60（不写成 你）。',
    '# JSON 的结构字符（引号、冒号、逗号、大括号、方括号、数字）保持原样，不要编码。',
    '# 不要在正文里解释这件事，也不要用代码块包住结果。',
    '</output_encode>',
].join('\n');

/**
 * 从一次完整的（非流式）响应里取出工具参数。
 * 兼容几种常见形状：arguments 是字符串、已经是对象、或者被外层包了一层。
 */
export function toolArgsFromChoice(choice) {
    const calls = choice?.message?.tool_calls;
    if (!Array.isArray(calls) || !calls.length) {
        // 有些中转把工具结果塞进 tool_results / function_call
        const single = choice?.message?.function_call;
        if (single && typeof single.arguments !== 'undefined') return normalizeArgs(single.arguments);
        return null;
    }
    const preferred = calls.find(c => (c?.function?.name === WORLD_TOOL_NAME)) || calls[0];
    return normalizeArgs(preferred?.function?.arguments);
}

/** 参数可能是字符串（标准）/ 对象（有的中转直接给对象），统一成字符串交给上层解析。 */
export function normalizeArgs(args) {
    if (args == null) return null;
    if (typeof args === 'string') return args.trim() ? args : null;
    if (typeof args === 'object') return JSON.stringify(args);
    return null;
}