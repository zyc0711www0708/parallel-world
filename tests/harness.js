/**
 * 浏览器里跑的最小假酒馆：只提供界面层用到的那些 API。
 * 目的不是模拟酒馆，而是让 lib/ui.js 真的在真 Chromium DOM 里挂起来，
 * 检查渲染有没有报错、按钮在不在、全屏与拖拽会不会崩。
 */
(function () {
    const listeners = {};
    const extensionPrompt = {};

    const chatMetadata = {
        pwWorld: null,
    };

    const chat = [
        { is_user: true, name: '你', mes: '早上好。' },
        { is_user: false, name: '角色', mes: '早上好。今天要去镇上吗？' },
    ];

    window.SillyTavern = {
        getContext() {
            return {
                chat,
                chatMetadata,
                name1: '你',
                name2: '角色',
                characters: [{ name: '角色', avatar: 'x.png' }],
                characterId: 0,
                chatId: 'harness - 2026-01-01@00h00m00s',
                maxContext: 32000,
                extensionSettings: {},
                event_types: {
                    APP_READY: 'app_ready',
                    CHAT_CHANGED: 'chat_changed',
                    CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
                    GENERATE_BEFORE_COMBINE_PROMPTS: 'generate_before_combine_prompts',
                    GENERATION_STARTED: 'generation_started',
                    GENERATION_ENDED: 'generation_ended',
                    GENERATION_STOPPED: 'generation_stopped',
                },
                eventSource: {
                    on(name, fn) {
                        (listeners[name] ||= []).push(fn);
                        return { stop: () => {} };
                    },
                    once(name, fn) {
                        (listeners[name] ||= []).push(fn);
                        setTimeout(() => fn(), 0);
                        return { stop: () => {} };
                    },
                    removeListener() {},
                    emit(name, ...args) {
                        for (const fn of listeners[name] || []) fn(...args);
                    },
                },
                saveSettingsDebounced() {},
                saveMetadataDebounced() {},
                setExtensionPrompt(key, value) {
                    extensionPrompt[key] = value;
                },
                getExtensionPrompt: key => extensionPrompt[key] || '',
                async renderExtensionTemplateAsync() {
                    return '';
                },
                async generateRaw() {
                    return '{"generation_thought":"harness","world_clock":"第一日 清晨","global_state":{"title":"哈内斯镇","detail":"测试用"},"modules":[{"id":"new-1","type":"event","title":"集市开张","detail":"镇中央搭起了棚子。","impact_level":"mid","remaining_turns":3}],"npcs":[{"name":"铁匠","location":"铁匠铺","current_thought":"今天该打把刀"}],"npc_relations":[],"inject_summary":{"global_summary":"镇上很热闹","module_summaries":[]}}';
                },
                async generateQuietPrompt() {
                    return '{}';
                },
                SlashCommandParser: {
                    addCommandObject() {},
                },
                SlashCommand: { fromProps: p => p },
                SlashCommandArgument: { fromProps: p => p },
                SlashCommandNamedArgument: { fromProps: p => p },
                ARGUMENT_TYPE: { STRING: 'string' },
            };
        },
    };

    // 酒馆的魔法棒菜单容器，用来验证「菜单入口」这条挂载路径
    const menu = document.createElement('div');
    menu.id = 'extensionsMenu';
    document.body.appendChild(menu);

    const settingsHost = document.createElement('div');
    settingsHost.id = 'extensions_settings2';
    document.body.appendChild(settingsHost);

    const status = document.createElement('pre');
    status.id = 'harness-status';
    status.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;color:#8f8;background:#000a;padding:6px;font-size:11px;max-width:46vw;white-space:pre-wrap;';
    status.textContent = 'harness: 正在启动…';
    document.body.appendChild(status);

    window.__harness = { listeners, extensionPrompt, chatMetadata, status };

    const errors = [];
    window.addEventListener('error', e => errors.push(String(e.message)));
    window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
    window.__errors = errors;

    /** 读出面板的真实盒子，用于断言全屏/还原。 */
    function rectOf(id) {
        const el = document.getElementById(id);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), l: Math.round(r.left), t: Math.round(r.top) };
    }

    const params = new URLSearchParams(location.search);
    const scripted = params.get('script') === '1';
    // open=1：启动后自动点一次悬浮球，用来检查「面板打开时球还在不在、能不能点」
    const autoOpen = params.get('open') === '1';

    // 每次跑都从干净的几何记录开始，否则上一轮累积的坏值会污染这次的断言
    if (params.get('fresh') === '1') {
        try {
            for (const k of Object.keys(localStorage)) {
                if (k.startsWith('pw_')) localStorage.removeItem(k);
            }
        } catch {
            // 忽略
        }
    }

    import('../index.js')
        .then(() => {
            setTimeout(async () => {
                const ctx = window.SillyTavern.getContext();
                ctx.eventSource.emit('app_ready');
                await new Promise(r => setTimeout(r, 300));

                const lines = [];
                const ok = [];
                if (document.getElementById('pw-launcher')) ok.push('悬浮球');
                if (document.getElementById('pw-menu-item')) ok.push('魔法棒菜单');

                /** 悬浮球到底能不能被看见：不能只看 DOM 里有没有，要看它有没有被别的东西盖住。 */
                function probeLauncher(tag) {
                    const el = document.getElementById('pw-launcher');
                    if (!el) return `${tag}悬浮球: 不存在`;
                    const r = el.getBoundingClientRect();
                    const cx = Math.round(r.left + r.width / 2);
                    const cy = Math.round(r.top + r.height / 2);
                    const top = document.elementFromPoint(cx, cy);
                    const cs = getComputedStyle(el);
                    const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
                    const covered = top === el || el.contains(top);
                    return `${tag}悬浮球 ${Math.round(r.width)}x${Math.round(r.height)} @ (${Math.round(r.left)},${Math.round(r.top)}) ${inside ? '在屏内' : '出屏了'} z=${cs.zIndex} display=${cs.display} visibility=${cs.visibility} opacity=${cs.opacity} 球心=${covered ? '自己' : (top ? (top.id || top.className || top.tagName) : '无')}`;
                }

                // 开关长什么样：勾选框被 #pw-body input{width:100%} 拉成大方框就是坏的。
                // 面板默认是关着的，先在没渲染的页面上量不到，所以这条放在 autoOpen 之后。
                function probeSwitch() {
                    const cb = document.querySelector('.pw-switch input[type="checkbox"]');
                    if (!cb) return '开关: 没找到（面板没打开或不在总览页）';
                    const r = cb.getBoundingClientRect();
                    const shapeOk = r.width >= 38 && r.width <= 60 && r.height >= 20 && r.height <= 34;
                    return `开关 ${Math.round(r.width)}x${Math.round(r.height)} ${shapeOk ? '小滑块形状' : '← 形状不对，应为约 44x26'}`;
                }

                const launcherInfo = probeLauncher('关闭态·');

                if (autoOpen) {
                    const l = document.getElementById('pw-launcher');
                    l.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                    l.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                    await new Promise(r => setTimeout(r, 200));
                }

                const launcherOpenInfo = probeLauncher('打开态·');
                const switchInfo = probeSwitch();
                const viewport = `视口 ${innerWidth}x${innerHeight}`;

                if (!scripted) {
                    lines.push(`harness: OK —— ${ok.join(', ') || '没有找到挂载点'}`);
                    lines.push(viewport);
                    lines.push(launcherInfo);
                    if (autoOpen) lines.push(launcherOpenInfo);
                    lines.push(switchInfo);
                    lines.push(`错误：${errors.length ? errors.join(' | ') : '无'}`);
                    status.textContent = lines.join('\n');
                    return;
                }

                // 脚本化：开面板 → 量尺寸 → 全屏 → 量尺寸 → 还原 → 量尺寸
                document.getElementById('pw-launcher').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                document.getElementById('pw-launcher').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                await new Promise(r => setTimeout(r, 120));
                lines.push(`打开后 ${JSON.stringify(rectOf('pw-panel'))}`);

                const fs = document.querySelector('[data-act="fullscreen"]');
                fs.click();
                await new Promise(r => setTimeout(r, 160));
                const full = rectOf('pw-panel');
                lines.push(`全屏后 ${JSON.stringify(full)}  期望约 ${innerWidth}x${innerHeight}`);

                fs.click();
                await new Promise(r => setTimeout(r, 160));
                const back = rectOf('pw-panel');
                lines.push(`还原后 ${JSON.stringify(back)}`);

                // 再开一次，确认全屏态没有被当成保存的几何
                const closed = document.querySelector('[data-act="close"]');
                closed.click();
                await new Promise(r => setTimeout(r, 80));
                document.getElementById('pw-launcher').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                document.getElementById('pw-launcher').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
                await new Promise(r => setTimeout(r, 120));
                const reopened = rectOf('pw-panel');
                lines.push(`再打开 ${JSON.stringify(reopened)}`);

                const verdict = [];
                verdict.push(full.w >= innerWidth - 2 && full.h >= innerHeight - 2 ? '全屏=过' : `全屏=败(${full.w}x${full.h})`);
                verdict.push(Math.abs(back.w - 520) <= 8 && Math.abs(back.h - 560) <= 8 ? '还原=过' : `还原=败(${back.w}x${back.h})`);
                verdict.push(Math.abs(reopened.w - back.w) <= 8 && Math.abs(reopened.h - back.h) <= 8 ? '重开尺寸=过' : `重开尺寸=败(${reopened.w}x${reopened.h})`);

                // 自定义接口那条路：没填 Base URL 时点「拉取模型列表」，要给人话而不是崩
                const cfgTab = [...document.querySelectorAll('.pw-rail-btn')].find(b => b.dataset.tab === 'cfg');
                cfgTab.click();
                await new Promise(r => setTimeout(r, 120));
                const apiSelect = document.querySelector('[data-set="cfg:apiType"]');
                apiSelect.value = 'custom';
                apiSelect.dispatchEvent(new Event('change', { bubbles: true }));
                await new Promise(r => setTimeout(r, 120));
                const hasFetchBtn = !!document.querySelector('[data-act="fetch-models"]');
                const hasTestBtn = !!document.querySelector('[data-act="test-api"]');
                verdict.push(hasFetchBtn && hasTestBtn ? '自定义接口按钮=过' : '自定义接口按钮=败');

                const fetchBtn = document.querySelector('[data-act="fetch-models"]');
                if (fetchBtn) {
                    fetchBtn.click();
                    await new Promise(r => setTimeout(r, 400));
                    const msg = document.querySelector('#pw-api-status')?.textContent || '';
                    lines.push(`拉取模型（空地址）：${msg.slice(0, 80)}`);
                    verdict.push(/先填 Base URL/.test(msg) ? '空地址提示=过' : '空地址提示=败');
                }
                lines.unshift(`harness: ${verdict.join(' ')}｜${ok.join(' + ')}`);
                lines.push(`错误：${errors.length ? errors.join(' | ') : '无'}`);
                status.textContent = lines.join('\n');
            }, 50);
        })
        .catch(e => {
            status.textContent = `harness: 加载失败 —— ${e?.message || e}`;
            errors.push(String(e?.message || e));
        });
})();
