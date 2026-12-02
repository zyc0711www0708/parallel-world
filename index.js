/**
 * 入口：把各层接起来，处理事件、自动推进、斜杠命令。
 * 这个文件不写界面细节 —— 界面在 lib/ui.js，样式在 style.css。
 */

import { EXT_NAME, bindContext, loadConfig, saveConfig } from './lib/config.js';
import { emptyData, isDataEmpty, loadData, saveData, clearData, snapshot, restoreLatestSnapshot } from './lib/store.js';
import { advanceTurn, applyResult, missingSlotCount } from './lib/engine.js';
import { buildAdvancePrompt, buildSinglePrompt, historyTurns } from './lib/prompt.js';
import { collectWorldbook } from './lib/worldbook.js';
import { generateWorld } from './lib/generate.js';
import { applyInject, clearInject, buildInjectText } from './lib/inject.js';
import {
    ensureSchedule, shouldRoll, rollDie, recordRoll, fillDiceResult, decayDice, buildDiceAddendum,
} from './lib/dice.js';
import { extractJson, shapeResult } from './lib/parse.js';
import { applyPreset } from './lib/apply-preset.js';
import { decideAdvance, markAdvanced, replySignature } from './lib/turn.js';
import { mountUI } from './lib/ui.js';

const state = {
    cfg: null,
    data: null,
    busy: false,
    generating: false,
    lastError: '',
    lastRun: null,
    lastRaw: '',
    // 「本轮看到了什么」：把这次真正发出去的提示词原样留一份，只读、不参与任何判断。
    // 用户原话："查看本轮这个插件都看到了什么，但是不能影响到插件别的任何功能"。
    lastInput: null,
    autoCounter: 0,
    timers: new Set(),
    ui: null,
};

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function folderName() {
    try {
        const url = import.meta.url;
        const parts = url.split('/');
        const idx = parts.indexOf('third-party');
        if (idx >= 0 && parts[idx + 1]) return parts[idx + 1].split('?')[0];
    } catch {
        // 忽略
    }
    return EXT_NAME;
}

function log(...args) {
    console.log('[平行世界]', ...args);
}

/* ------------------------------------------------------------------ 状态 */

function reloadAll() {
    const ctx = getContext();
    if (ctx) bindContext(ctx);
    state.cfg = loadConfig();
    state.data = loadData();
    if (!state.data) state.data = emptyData();
    adoptCurrentReply(ctx);
    ensureSchedule(state.data, state.cfg);
    // 关掉总开关时必须清注入，不能无条件写回去 —— 否则切换聊天/重载扩展会把
    // 「已关闭」的世界状态重新塞进正文，看起来像还在用。
    if (state.cfg.enabled) applyInject(state.cfg, state.data);
    else {
        clearTimers();
        clearInject();
    }
    state.ui?.refresh?.();
}

/**
 * 载入时把「当前最后一条回复」认成已经推过。
 * 不这么做的话，重进酒馆的第一帧渲染就会被当成一条新回复，白推一次 ——
 * 这正是用户说的「重进酒馆他就更新一下」。
 * 只写内存不落盘：这一步不算推进，等真的出了新回复才写存档。
 */
function adoptCurrentReply(ctx) {
    const sig = replySignature(ctx?.chat);
    if (!sig) return;
    if (!state.data.lastIds || typeof state.data.lastIds !== 'object') state.data.lastIds = {};
    if (!state.data.lastIds.lastAdvance) state.data.lastIds.lastAdvance = sig;
}

function persist() {
    saveData(state.data);
    if (state.cfg.enabled) applyInject(state.cfg, state.data);
    else clearInject();
    state.ui?.refresh?.();
}

/**
 * @param {object} patch 配置补丁
 * @param {{persistNow?: boolean, silent?: boolean}} opts
 *   silent=true 表示"别重绘界面"。文本框每敲一个字都会走这里，
 *   一重绘整块 innerHTML 就被重建，输入框当场失焦 ——
 *   用户实测现象：打一个字输入框就没了，得再点一次才能接着打。
 */
function setConfig(patch, { persistNow = true, silent = false } = {}) {
    state.cfg = { ...state.cfg, ...patch };
    if (persistNow) {
        saveConfig(state.cfg);
        if (state.cfg.enabled) applyInject(state.cfg, state.data);
        else clearInject();
    }
    if (!silent) state.ui?.refresh?.();
}

/* ------------------------------------------------------------------ 推进 */

function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
        state.timers.delete(id);
        try {
            fn();
        } catch (e) {
            log('定时任务出错', e);
        }
    }, ms);
    state.timers.add(id);
    return id;
}

function clearTimers() {
    for (const id of state.timers) clearTimeout(id);
    state.timers.clear();
}

async function runGeneration({ slots, singleId = null, label = '推进世界' } = {}) {
    if (state.busy) return { ok: false, error: '已经有一次推进在跑，等它结束。' };
    if (!state.cfg.enabled) return { ok: false, error: '总开关是关的。先在面板里打开「启用平行世界」。' };

    const ctx = getContext();
    if (!ctx?.chat?.length) return { ok: false, error: '这个聊天还是空的，没有上下文可参考。' };

    state.busy = true;
    state.lastError = '';
    state.ui?.refresh?.();

    const wantSlots = slots != null ? slots : missingSlotCount(state.data, state.cfg);
    let roll = null;
    try {
        snapshot(label);

        // 世界书要在建 prompt 之前拿到（buildAdvancePrompt 是同步的，不碰异步）。
        // 读失败不能把整次推进搞挂 —— collectWorldbook 内部已经兜住了，这里只记一笔。
        let wbText = '';
        let wbDiag = null;
        try {
            const wb = await collectWorldbook(state.cfg, ctx);
            wbText = wb.text || '';
            wbDiag = wb.diag || null;
            if (wb.error) {
                log('世界书：', wb.error);
            } else if (wb.count) {
                const d = wb.diag || {};
                const detail = `翻 ${(d.books || []).length} 本、扫描 ${d.scanChars || 0} 字｜常驻 ${d.constant || 0} 条、关键词命中 ${d.matched || 0} 条、酒馆补 ${d.tavern || 0} 条`;
                log(`世界书：用上 ${wb.count} 段，共 ${wbText.length} 字（${detail}）`);
            }
        } catch (e) {
            log('读世界书出错（已忽略）', e);
        }

        let systemPrompt;
        let prompt;
        /* 历史要不要拆成真对话，取决于这次到底走哪条路：
         * custom（我们自己的 fetch）能带 messages，就把角色说的话放进 assistant 轮；
         * current（酒馆的 generateRaw）只能塞 prompt，接不住假轮次，
         * 那就退回老做法，让历史摘要留在 user 提示里，绝不能两边都没有。 */
        const asTurns = state.cfg.apiType === 'custom';
        if (singleId) {
            const built = buildSinglePrompt(state.cfg, state.data, ctx, singleId, { worldbook: wbText, historyAsTurns: asTurns });
            systemPrompt = built.systemPrompt;
            prompt = built.prompt;
        } else {
            const built = buildAdvancePrompt(state.cfg, state.data, ctx, { slots: wantSlots, worldbook: wbText, historyAsTurns: asTurns });
            systemPrompt = built.systemPrompt;
            prompt = built.prompt;
            if (shouldRoll(state.data, state.cfg)) {
                roll = rollDie(state.cfg);
                prompt += `\n${buildDiceAddendum(roll, state.cfg)}`;
            }
        }

        /* v0.9.0「跟随当前预设」。
         * 用户实测：同一套提示词在酒馆里写得好好的，接到我们这儿就被拒。
         * 差别是请求长什么样 —— 预设里有几段专门让模型肯写，我们 system 里一个字都没有。
         * 这里把当前预设那几段原样读出来拼进去；勾了「工具强塞」再追加提交指令。
         *
         * 全部从酒馆自己的数据里读，不联网、不执行预设里的脚本。
         * 一项都没勾时整段跳过，行为与旧版完全一样。 */
        let fakeTurns = null;
        let tools = null;
        let presetInfo = null;
        if (state.cfg.followPreset === true) {
            // 五项接线在 lib/apply-preset.js 里（纯函数，可单测）。
            // v0.9.0 第一版写在这里，把 collectSegments 的返回值当数组用，
            // 用户一点开关就报 `collected.map is not a function`。
            const applied = applyPreset(state.cfg, ctx, systemPrompt);
            systemPrompt = applied.systemPrompt;
            fakeTurns = applied.fakeTurns;
            tools = applied.tools;
            presetInfo = applied.info;
            if (applied.note) log(applied.note);
        }

        /* v0.9.2：历史正文改成真正的多轮消息，接在预设示范对话前面。
         * 起因：上游回 blockReason=PROHIBITED_CONTENT（"The prompt could not be submitted"），
         * 也就是输入侧就被拦了，模型一个字都没生成。同一模型同一条路，酒馆里同样的字能过，
         * 差别在形状 —— 我们把整段剧情当文字塞进最后那条 user 消息，等于以「用户提交」的身份
         * 递给审核；酒馆是把同一段字放在 assistant 轮里。 */
        const histTurns = asTurns ? historyTurns(ctx, state.cfg) : [];
        if (histTurns.length) {
            fakeTurns = [...histTurns, ...(Array.isArray(fakeTurns) ? fakeTurns : [])];
        }

        /* 记一份「本轮到底发了什么」。
         * 纯旁路：不改 prompt、不传进请求、不参与任何判断，只在面板里给人看。
         *
         * 只在设置里打开「查看本轮看到了什么」时才记（默认关）。
         * 关着的时候连对象都不建 —— 不是建了不显示。这么写有两个原因：
         *   ① 这两个字符串（prompt 可能十几万字）只要被引用就一直占着内存，
         *      下一轮之前不会释放；
         *   ② 用户的原话是「打开就生效，关闭就失效」，那关掉时就该连痕迹都不留。
         * 计算（切段、算百分比、算世界书占比）不在这里做，全放在 lib/ui.js
         * 打开那一页的时候算 —— 不打开就一分钱不花。 */
        if (state.cfg.inputPeek === true) {
            state.lastInput = {
                at: new Date().toISOString(),
                label,
                singleId: singleId || '',
                systemPrompt,
                prompt,
                worldbook: wbText,
                worldbookDiag: wbDiag,
                chatTurns: state.cfg.chatHistoryTurns,
                chatTotal: ctx.chat.length,
            };
        } else if (state.lastInput) {
            state.lastInput = null;
        }

        let text = '';
        let value = null;
        let parseError = '';
        for (let attempt = 1; attempt <= 2; attempt++) {
            // 用户可能在这一次请求还没回来时就把总开关关了。
            // 已经在飞的那一个请求拦不住（fetch / generateRaw 没有中断句柄），
            // 但重试的那一次必须停手 —— 不然关掉之后还会再烧一次 token。
            if (attempt > 1 && !state.cfg.enabled) {
                throw new Error('总开关在推进过程中被关掉了，取消了自动重试。');
            }
            const res = await generateWorld(state.cfg, { systemPrompt, prompt, fakeTurns, tools });
            state.lastRun = {
                at: new Date().toISOString(),
                elapsedMs: res.elapsedMs,
                via: res.via,
                attempt,
                structured: !!res.structured,
                schemaFallback: !!res.schemaFallback,
                toolFallback: !!res.toolFallback,
                viaTool: !!res.viaTool,
                preset: presetInfo,
                guard: res.guard || null,
                thinkRepaired: !!res.thinkRepaired,
            };
            text = res.text;
            value = res.value || null;
            state.lastRaw = String(text).slice(0, 4000);
            if (res.guard && (res.guard.cleaned || res.guard.masked || res.guard.escaped || res.guard.padded)) {
                const bits = [];
                if (res.guard.cleaned) bits.push(`改写 ${res.guard.cleaned} 处措辞`);
                if (res.guard.masked) bits.push(`打码 ${res.guard.masked} 个词`);
                if (res.guard.escaped) bits.push(`转义 ${res.guard.escaped} 个字`);
                if (res.guard.padded) bits.push(`填充 ${res.guard.padded} 字噪音`);
                log(`破限：${bits.join('，')}`);
            }
            if (res.thinkRepaired) log('输出里有一段没开头的思维内容，已补上开头标签再解析');
            if (res.schemaFallback) log('结构化输出不被上游接受，已退回纯文本模式（本次仍然成功）');

            // 结构化输出成功时，酒馆已经把 JSON 抽好了，不用再抠一遍文本。
            if (value) {
                parseError = '';
                break;
            }
            const parsed = extractJson(text);
            if (parsed.ok) {
                value = parsed.value;
                parseError = '';
                break;
            }
            parseError = parsed.error;
            if (attempt === 2) {
                throw new Error(`${parseError}。模型返回的开头是：${String(text).slice(0, 200)}`);
            }
        }

        if (!value) {
            const again = extractJson(text);
            if (!again.ok) throw new Error(`${again.error}。模型返回的开头是：${String(text).slice(0, 200)}`);
            value = again.value;
        }
        const shaped = shapeResult(value);
        const applied = applyResult(state.data, shaped, state.cfg, { existingOnly: !!singleId });

        if (roll) {
            const top = [...shaped.modules].sort((a, b) => (b.impactLevel === 'critical' ? 1 : 0) - (a.impactLevel === 'critical' ? 1 : 0))[0];
            recordRoll(state.data, state.cfg, roll, {
                title: top?.title || '骰子事件',
                summary: shaped.inject.globalSummary || shaped.reason,
            });
            fillDiceResult(state.data, {
                title: top?.title,
                detail: top?.detail,
                consequence: top?.nextTendency,
            });
        }

        persist();
        state.ui?.refresh?.();
        return { ok: true, applied, warnings: applied.warnings, elapsedMs: state.lastRun.elapsedMs };
    } catch (e) {
        state.lastError = String(e?.message || e);
        state.ui?.refresh?.();
        return { ok: false, error: state.lastError };
    } finally {
        state.busy = false;
        state.ui?.refresh?.();
    }
}

/* ------------------------------------------------------------- 事件接线 */

function onAssistantMessage() {
    const ctx = getContext();
    if (!ctx) return;
    if (!state.cfg.enabled) return;
    if (state.generating) return;

    /* 只有「真的多出一条角色回复」才推进。
     * 用户实测的问题：重进酒馆、变量更新、别的插件改消息，都会让渲染事件再响一次，
     * 以前每响一次就推一次。这里按「第几条 + 发送时间」认身份，同一条只推一次。 */
    const verdict = decideAdvance(state.data, ctx.chat);
    if (!verdict.advance) return;
    markAdvanced(state.data, verdict.signature);

    const retired = advanceTurn(state.data);
    decayDice(state.data);
    ensureSchedule(state.data, state.cfg);
    persist();
    if (retired.length) log('退场事件：', retired.join('、'));

    state.autoCounter += 1;
    if (state.cfg.autoMode === 'auto') {
        scheduleTimer(() => { runGeneration({ label: '自动推进' }); }, 1200);
    } else if (state.cfg.autoMode === 'interval') {
        const every = Math.max(1, Number(state.cfg.autoInterval) || 5);
        if (state.autoCounter % every === 0) {
            scheduleTimer(() => { runGeneration({ label: '定时推进' }); }, 1200);
        }
    }
}

function hookEvents() {
    const ctx = getContext();
    if (!ctx?.eventSource) return;
    const et = ctx.event_types || ctx.eventTypes || {};
    const es = ctx.eventSource;

    if (et.CHARACTER_MESSAGE_RENDERED) {
        es.on(et.CHARACTER_MESSAGE_RENDERED, () => onAssistantMessage());
    } else if (et.MESSAGE_RECEIVED) {
        es.on(et.MESSAGE_RECEIVED, () => onAssistantMessage());
    }

    if (et.CHAT_CHANGED) {
        es.on(et.CHAT_CHANGED, () => {
            clearTimers();
            state.autoCounter = 0;
            reloadAll();
        });
    }

    if (et.GENERATION_STARTED) {
        es.on(et.GENERATION_STARTED, () => { state.generating = true; });
    }
    if (et.GENERATION_ENDED) {
        es.on(et.GENERATION_ENDED, () => { state.generating = false; });
    }
    if (et.GENERATION_STOPPED) {
        es.on(et.GENERATION_STOPPED, () => { state.generating = false; });
    }
}

/* ------------------------------------------------------------ 斜杠命令 */

function hookSlashCommands() {
    const ctx = getContext();
    const Parser = ctx?.SlashCommandParser;
    const SlashCommand = ctx?.SlashCommand;
    const Arg = ctx?.SlashCommandArgument;
    const NamedArg = ctx?.SlashCommandNamedArgument;
    const TYPE = ctx?.ARGUMENT_TYPE;
    if (!Parser || !SlashCommand || !TYPE) return;

    const add = (name, help, callback, args = [], namedArgs = []) => {
        try {
            Parser.addCommandObject(SlashCommand.fromProps({
                name,
                helpString: help,
                callback,
                argumentList: args,
                namedArgumentList: namedArgs,
            }));
        } catch (e) {
            log(`注册 /${name} 失败`, e);
        }
    };

    add('pw-run', '手动推进一次平行世界', () => {
        runGeneration({ label: '手动推进' });
        return '正在推进，稍后看面板结果。';
    });

    add('pw-open', '打开平行世界面板', () => {
        state.ui?.open?.();
        return '';
    });

    add('pw-clear', '清空当前聊天的平行世界数据', () => {
        state.data = clearData();
        ensureSchedule(state.data, state.cfg);
        persist();
        return '已清空本聊天的世界数据。';
    });

    add('pw-status', '查看平行世界当前状态', () => {
        const d = state.data;
        const live = (d.modules || []).filter(m => m.lifecycleState === 'ready').length;
        return `轮次 ${d.turn}｜世界时间 ${d.worldClock || '未设定'}｜进行中事件 ${live} 个｜角色 ${(d.npcs || []).length} 个｜下次骰 ${d.dice?.nextTurn ?? '未定'}`;
    });

    add('pw-roll', '立刻掷一次命运骰', () => {
        const roll = rollDie(state.cfg);
        recordRoll(state.data, state.cfg, roll, { title: '手动掷骰', summary: '用户在面板外手动触发' });
        persist();
        return `骰面 ${roll.value}（${roll.min}~${roll.max}，难度 ${roll.difficulty}）→ ${roll.impact}`;
    });

    add('pw-advance', '只推进指定事件', (_, id) => {
        runGeneration({ singleId: String(id || ''), slots: 0, label: '单条推进' });
        return '正在推进该事件。';
    }, [Arg ? Arg.fromProps({ type: TYPE.STRING, description: '事件 id' }) : null].filter(Boolean));
}

/* ------------------------------------------------------------- 设置面板 */

async function mountSettingsPanel() {
    const ctx = getContext();
    const $ = globalThis.jQuery;
    if (!ctx || !$) return;
    try {
        const host = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
        if (!host.length) {
            log('找不到扩展设置区，设置项先不挂（悬浮面板照常可用）');
            return;
        }
        let container = $('#pw-settings-container');
        if (!container.length) {
            container = $('<div id="pw-settings-container"></div>');
            host.append(container);
        }
        const html = await ctx.renderExtensionTemplateAsync(`third-party/${folderName()}`, 'settings');
        if (!html) {
            log('settings.html 没有渲染出来（可能是扩展目录名不对）');
            return;
        }
        container.empty().append(html);
        wireSettingsPanel(container);
    } catch (e) {
        log('设置面板挂载失败', e);
    }
}

/**
 * 扩展设置区只保留总开关和两个快捷按钮 —— 所有模型配置都在悬浮面板里，
 * 避免同一个设置出现两套输入框、两边互相覆盖。
 */
function wireSettingsPanel($root) {
    const $enable = $root.find('#pw_cfg_enabled');
    $enable.prop('checked', state.cfg.enabled).off('.pw').on('change.pw', () => {
        const on = $enable.prop('checked');
        setConfig({ enabled: on });
        // 和面板里那个开关保持一致：关掉就连排队中的自动推进定时器一起清掉。
        if (!on) clearTimers();
        persist();
    });

    $root.find('#pw_cfg_open_panel').off('.pw').on('click.pw', () => state.ui?.open?.());
    $root.find('#pw_cfg_run').off('.pw').on('click.pw', () => runGeneration({ label: '手动推进' }));
}

/* ---------------------------------------------------------------- 启动 */

function initOnce() {
    const ctx = getContext();
    if (!ctx) {
        log('拿不到酒馆上下文，扩展没启动');
        return;
    }
    bindContext(ctx);
    state.cfg = loadConfig();
    state.data = loadData();
    if (!state.data) state.data = emptyData();
    ensureSchedule(state.data, state.cfg);
    // 同上：启动时如果开关是关的，就不要把世界状态塞进正文。
    if (state.cfg.enabled) applyInject(state.cfg, state.data);
    else clearInject();

    state.ui = mountUI({
        getState: () => state,
        actions: {
            setConfig,
            persist,
            reloadAll,
            advance: opts => runGeneration({ ...opts, label: '手动推进' }),
            advanceSingle: id => runGeneration({ singleId: id, slots: 0, label: '单条推进' }),
            roll: () => {
                const roll = rollDie(state.cfg);
                recordRoll(state.data, state.cfg, roll, { title: '手动掷骰', summary: '面板内手动触发' });
                persist();
                return roll;
            },
            clear: () => {
                state.data = clearData();
                state.lastInput = null;
                ensureSchedule(state.data, state.cfg);
                persist();
            },
            restore: () => {
                const restored = restoreLatestSnapshot();
                if (restored) {
                    state.data = restored;
                    ensureSchedule(state.data, state.cfg);
                    persist();
                    return true;
                }
                return false;
            },
            injectPreview: () => buildInjectText(state.cfg, state.data),
            /* 只读：把上一次真正发出去的提示词原样交出去。
             * 不重新拼、不读世界书、不碰网络 —— 这样"查看"永远不会改变任何行为。 */
            lastInput: () => state.lastInput,
            /* 把已经存下的那份扔掉。设置里关掉「查看本轮看到了什么」时调用，
             * 保证"关闭就失效"：关了之后既不再记录，也看不到旧的那一份。 */
            dropInputPeek: () => { state.lastInput = null; },
            applyInjectNow: () => applyInject(state.cfg, state.data),
            stopTimers: () => clearTimers(),
            isDataEmpty: () => isDataEmpty(state.data),
        },
    });

    hookEvents();
    hookSlashCommands();
    mountSettingsPanel();
    log('已启动。总开关：', state.cfg.enabled ? '开' : '关');
}

function boot() {
    const ctx = getContext();
    if (ctx?.eventSource && ctx.event_types?.APP_READY) {
        ctx.eventSource.once(ctx.event_types.APP_READY, () => {
            initOnce();
            refreshPromptOnRender();
        });
    } else {
        // v1.14 兼容路径：没有 APP_READY 就等 DOM 就绪
        const jQuery = globalThis.jQuery;
        if (jQuery) jQuery(() => setTimeout(initOnce, 0));
        else window.addEventListener('DOMContentLoaded', () => setTimeout(initOnce, 0));
    }
}

/** 每次开始生成前把注入刷新一遍，保证注入的是最新世界状态。 */
function refreshPromptOnRender() {
    const ctx = getContext();
    if (!ctx?.eventSource) return;
    const et = ctx.event_types || {};
    if (!et.GENERATE_BEFORE_COMBINE_PROMPTS) return;
    ctx.eventSource.on(et.GENERATE_BEFORE_COMBINE_PROMPTS, () => {
        if (!state.cfg.enabled) return;
        try {
            applyInject(state.cfg, state.data);
        } catch (e) {
            log('刷新注入失败', e);
        }
    });
}

boot();

export function onEnable() {
    reloadAll();
}

export function onDisable() {
    clearTimers();
    clearInject();
    state.ui?.destroy?.();
    state.ui = null;
}

export function onClean() {
    clearTimers();
    clearInject();
}
