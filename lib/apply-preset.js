/**
 * 把「跟随当前预设」这五项接到一次请求上。
 *
 * 为什么单独抽出来：这段逻辑原来写在 index.js 的 runGeneration 里，
 * 而 index.js 是酒馆入口，单测覆盖不到它 —— v0.9.0 第一版就在这儿把
 * collectSegments 的返回值（{segments, picked, total}）当数组用，
 * 用户一点开关就报 `collected.map is not a function`。
 * 抽成纯函数之后，这条路径能被 run-tests.mjs 直接跑到。
 *
 * 输入输出都是普通值，不碰 window / SillyTavern / DOM。
 */

import { readPresetPrompts, collectSegments, presetPrefix, presetTurns, describePreset } from './preset.js';
import { worldTools, TOOL_INSTRUCTION, OUTPUT_ENCODE_INSTRUCTION } from './tools.js';

/**
 * @param {object} cfg   扩展配置（用 followPreset / presetPersona / presetTurns / useToolOutput / outputEncode 五项）
 * @param {object} ctx   酒馆上下文（只需 chatCompletionSettings.prompts）
 * @param {string} systemPrompt 已经拼好的 system（我们自己的措辞）
 * @returns {{systemPrompt: string, fakeTurns: Array|null, tools: Array|null, info: object|null, note: string}}
 *          note 是给日志/面板看的说明；followPreset 关着时为空串。
 */
export function applyPreset(cfg, ctx, systemPrompt) {
    const out = { systemPrompt, fakeTurns: null, tools: null, info: null, note: '' };
    if (cfg?.followPreset !== true) return out;

    const collected = collectSegments(readPresetPrompts(ctx));
    // collectSegments 返回对象，不是数组。这里统一取一次，后面只用 segs。
    const segs = Array.isArray(collected?.segments) ? collected.segments : [];

    const prefix = presetPrefix(collected, { usePersona: cfg.presetPersona !== false });
    if (prefix) out.systemPrompt = `${prefix}\n\n${out.systemPrompt}`;

    if (cfg.presetTurns !== false) {
        const turns = presetTurns(collected);
        if (Array.isArray(turns) && turns.length) out.fakeTurns = turns;
    }

    if (cfg.useToolOutput !== false) {
        out.systemPrompt += `\n\n${TOOL_INSTRUCTION}`;
        out.tools = worldTools();
    }

    if (cfg.outputEncode === true) {
        out.systemPrompt += `\n\n${OUTPUT_ENCODE_INSTRUCTION}`;
    }

    const chars = segs.reduce((n, s) => n + (String(s?.content || '').length), 0);
    out.info = {
        kinds: segs.map(s => s.kind),
        names: segs.map(s => s.name),
        chars,
        turns: Array.isArray(out.fakeTurns) ? out.fakeTurns.length : 0,
        tool: !!out.tools,
        encode: cfg.outputEncode === true,
    };

    if (!segs.length) {
        const d = describePreset(ctx);
        out.note = `跟随预设：当前预设里有 ${d?.total || 0} 条提示词，但没挑到「人设/上下文构造/免责许可」这几类，本轮只用我们自己的措辞。`;
    } else {
        out.note = `跟随预设：挑到 ${segs.length} 段共 ${chars} 字（${segs.map(s => s.name).join('｜')}）`
            + (out.fakeTurns ? `；伪造 ${out.fakeTurns.length} 轮对话` : '')
            + (out.tools ? '；开启工具提交' : '');
    }
    return out;
}