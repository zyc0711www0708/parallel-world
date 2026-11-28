/**
 * 入口：把各层接起来，处理事件、自动推进、斜杠命令。
 * 这个文件不写界面细节 —— 界面在 lib/ui.js，样式在 style.css。
 */

import { EXT_NAME, bindContext, loadConfig, saveConfig } from './lib/config.js';
import { emptyData, isDataEmpty, loadData, saveData, clearData, snapshot, restoreLatestSnapshot } from './lib/store.js';
import { advanceTurn, applyResult, missingSlotCount } from './lib/engine.js';
import { buildAdvancePrompt, buildSinglePrompt } from './lib/prompt.js';
import { generateWorld, testCustomApi } from './lib/generate.js';
import { applyInject, clearInject, buildInjectText } from './lib/inject.js';
import {
    ensureSchedule, shouldRoll, rollDie, recordRoll, reschedule, fillDiceResult, decayDice, buildDiceAddendum,
} from './lib/dice.js';
import { extractJson, shapeResult } from './lib/parse.js';
import { mountUI } from './lib/ui.js';

const state = {
    cfg: null,
    data: null,
    busy: false,
    generating: false,
    lastError: '',
    lastRun: null,
    lastRaw: '',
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
    ensureSchedule(state.data, state.cfg);
    applyInject(state.cfg, state.data);
    state.ui?.refresh?.();
}

function persist() {
    saveData(state.data);
    if (state.cfg.enabled) applyInject(state.cfg, state.data);
    else clearInject();
    state.ui?.refresh?.();
}

function setConfig(patch, { persistNow = true } = {}) {
    state.cfg = { ...state.cfg, ...patch };
    if (persistNow) {
        saveConfig(state.cfg);
        if (state.cfg.enabled) applyInject(state.cfg, state.data);
        else clearInject();
    }
    state.ui?.refresh?.();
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

        let systemPrompt;
        let prompt;
        if (singleId) {
            const built = buildSinglePrompt(state.cfg, state.data, ctx, singleId);
            systemPrompt = built.systemPrompt;
            prompt = built.prompt;
        } else {
            const built = buildAdvancePrompt(state.cfg, state.data, ctx, { slots: wantSlots });
            systemPrompt = built.systemPrompt;
            prompt = built.prompt;
            if (shouldRoll(state.data, state.cfg)) {
                roll = rollDie(state.cfg);
                prompt += `\n${buildDiceAddendum(roll, state.cfg)}`;
            }
        }

        let text = '';
        let parseError = '';
        for (let attempt = 1; attempt <= 2; attempt++) {
            const res = await generateWorld(state.cfg, { systemPrompt, prompt });
            state.lastRun = { at: new Date().toISOString(), elapsedMs: res.elapsedMs, via: res.via, attempt };
            text = res.text;
            state.lastRaw = text.slice(0, 4000);
            const parsed = extractJson(text);
            if (parsed.ok) {
                parseError = '';
                break;
            }
            parseError = parsed.error;
            if (attempt === 2) {
                throw new Error(`${parseError}。模型返回的开头是：${String(text).slice(0, 200)}`);
            }
        }

        const parsed = extractJson(text);
        const shaped = shapeResult(parsed.value);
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

function wireSettingsPanel($root) {
    const $enable = $root.find('#pw_cfg_enabled');
    $enable.prop('checked', state.cfg.enabled).on('change', () => {
        setConfig({ enabled: $enable.prop('checked') });
        persist();
    });

    const $apiType = $root.find('#pw_cfg_api_type');
    $apiType.val(state.cfg.apiType).on('change', () => {
        setConfig({ apiType: $apiType.val() });
        $root.find('#pw_custom_api_box').toggle(state.cfg.apiType === 'custom');
    });
    $root.find('#pw_custom_api_box').toggle(state.cfg.apiType === 'custom');

    for (const [id, key] of [
        ['pw_cfg_base_url', 'baseUrl'],
        ['pw_cfg_api_key', 'apiKey'],
        ['pw_cfg_model', 'model'],
        ['pw_cfg_max_tokens', 'maxTokens'],
    ]) {
        const $el = $root.find(`#${id}`);
        $el.val(state.cfg.customApi[key] ?? '').on('change', () => {
            state.cfg.customApi = { ...state.cfg.customApi, [key]: $el.val() };
            saveConfig(state.cfg);
        });
    }

    $root.find('#pw_cfg_test_api').on('click', async () => {
        const out = $root.find('#pw_cfg_test_result');
        out.text('测试中…');
        try {
            const res = await testCustomApi(state.cfg);
            out.text(`通了（${res.elapsedMs}ms）：${res.text}`);
        } catch (e) {
            out.text(`失败：${e?.message || e}`);
        }
    });

    $root.find('#pw_cfg_open_panel').on('click', () => state.ui?.open?.());
    $root.find('#pw_cfg_run').on('click', () => runGeneration({ label: '手动推进' }));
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
    applyInject(state.cfg, state.data);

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
            applyInjectNow: () => applyInject(state.cfg, state.data),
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
