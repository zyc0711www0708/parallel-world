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

    // 记下「读过哪几本世界书」，用来断言 v0.5.1 真的走了自己遍历那条路
    const loadedBooks = [];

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
                characters: [{
                    name: '角色',
                    avatar: 'x.png',
                    // 角色卡里带一套历法，事件时间应该照这个写（不是"入夜"这种笼统词）
                    description: '这是一个斗罗历2888年的世界，魂师与魂兽并存。',
                    scenario: '斗罗历2888年12月5日，你在史莱克学院。',
                }],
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
                /* v0.5.1：世界书改成自己按书名取条目，假酒馆得给一个能返回条目的 loadWorldInfo。
                   故意给两条：一条常驻（constant，界面上是蓝灯，不需要关键词），
                   一条要靠关键词「史莱克」才命中。 */
                async loadWorldInfo(name) {
                    loadedBooks.push(name);
                    if (name !== '斗罗宇宙') return null;
                    return {
                        entries: {
                            1: { uid: 1, comment: '世界背景', content: '斗罗历2888年，魂师等级森严。', constant: true, key: [] },
                            2: { uid: 2, comment: '史莱克', content: '史莱克学院只收怪物。', constant: false, key: ['史莱克'] },
                        },
                    };
                },
                powerUserSettings: {
                    persona_description: '你是一个普通人。',
                    world_info: { globalSelect: ['斗罗宇宙'] },
                },
                async generateRaw(payload) {
                    // 记下最后一次发给模型的载荷，用来断言世界书真的进了 system/prompt
                    window.__harness.lastGenRaw = payload;
                    // __slowGenerate = 毫秒数：用来让「推进中」的状态持续够久，方便断言提示条
                    if (window.__slowGenerate) {
                        await new Promise(r => setTimeout(r, window.__slowGenerate));
                    }
                    // 时间用角色卡里的历法写全（斗罗历2888年…），不是"入夜"这种笼统词
                    return '{"generation_thought":"harness","world_clock":"斗罗历2888年12月5日下午2点20分","global_state":{"title":"哈内斯镇","detail":"测试用"},"modules":[{"id":"new-1","type":"event","title":"集市开张","detail":"镇中央搭起了棚子。","occurred_at":"斗罗历2888年12月5日下午2点15分","current_location":"东市集三层茶楼","impact_level":"mid","remaining_turns":3}],"npcs":[{"name":"铁匠","location":"铁匠铺","current_thought":"今天该打把刀","short_term_goal":"打完这批订单","long_term_goal":"攒钱盘下隔壁铺面","attitude":"熟客","attitude_level":66,"emotion":"专注","emotion_level":40}],"npc_relations":[],"inject_summary":{"global_summary":"镇上很热闹","module_summaries":[]}}';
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

    window.__harness = { listeners, extensionPrompt, chatMetadata, status, loadedBooks };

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

    // models=1：把 fetch 换成一个假的 /models 接口，用来验证「拉取 → 下拉选择」这条路。
    // 真浏览器里跨域会被拦，所以只能在这里打桩。
    // script=1 时顺便把酒馆的「检查更新」两个端点也打桩：真酒馆里它们是服务端去 git fetch，
    // 这里没有服务端，只能假装有一个「有新版本」的仓库。
    const stubModels = params.get('models') === '1';
    if (stubModels || scripted) {
        const realFetch = window.fetch.bind(window);
        window.fetch = async (url, opts) => {
            const s = String(url);
            if (stubModels && /\/models(\?|$)/i.test(s)) {
                return {
                    ok: true,
                    status: 200,
                    async json() {
                        return { data: [{ id: 'test-model-alpha' }, { id: 'test-model-beta' }] };
                    },
                    async text() {
                        return '{"data":[{"id":"test-model-alpha"},{"id":"test-model-beta"}]}';
                    },
                };
            }
            if (scripted && /\/api\/extensions\/version/.test(s)) {
                // 假装：文件夹是 git 仓库、远端是 GitHub、本地落后一个提交
                const payload = {
                    currentBranchName: 'main',
                    currentCommitHash: 'deadbee',
                    isUpToDate: false,
                    remoteUrl: 'https://github.com/zyc0711www0708/parallel-world',
                };
                return { ok: true, status: 200, async json() { return payload; }, async text() { return JSON.stringify(payload); } };
            }
            if (scripted && /\/api\/extensions\/update/.test(s)) {
                const payload = { shortCommitHash: 'abc1234', extensionPath: '/x/parallel-world', isUpToDate: false, remoteUrl: 'https://github.com/zyc0711www0708/parallel-world' };
                return { ok: true, status: 200, async json() { return payload; }, async text() { return JSON.stringify(payload); } };
            }
            return realFetch(url, opts);
        };
    }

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

                // 拉列表 → 用下拉选模型 → 再选另一个。
                // 用户实测的 bug：选过一次之后下拉就点不动了，必须先把模型名手动删掉。
                // 根因是 click 里取值 + 立刻 render() 重建了 <select>，改成 change 事件后不再复现。
                const baseInput = document.querySelector('[data-set="cfg:customApi.baseUrl"]');
                if (baseInput) {
                    baseInput.value = 'http://127.0.0.1:9/v1';
                    baseInput.dispatchEvent(new Event('change', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 120));
                    document.querySelector('[data-act="fetch-models"]')?.click();
                    await new Promise(r => setTimeout(r, 400));

                    const sel1 = document.querySelector('select[data-act="pick-model"]');
                    verdict.push(sel1 ? '模型下拉出现=过' : '模型下拉出现=败');
                    if (sel1) {
                        sel1.value = 'test-model-alpha';
                        sel1.dispatchEvent(new Event('change', { bubbles: true }));
                        await new Promise(r => setTimeout(r, 150));
                        const afterFirst = document.querySelector('[data-set="cfg:customApi.model"]')?.value || '';
                        lines.push(`选第一个后模型名=${afterFirst}`);

                        // 关键：第二次选择必须还能生效
                        const sel2 = document.querySelector('select[data-act="pick-model"]');
                        const canPickAgain = !!sel2;
                        if (sel2) {
                            sel2.value = 'test-model-beta';
                            sel2.dispatchEvent(new Event('change', { bubbles: true }));
                            await new Promise(r => setTimeout(r, 150));
                        }
                        const afterSecond = document.querySelector('[data-set="cfg:customApi.model"]')?.value || '';
                        lines.push(`选第二个后模型名=${afterSecond}`);

                        const firstOk = afterFirst === 'test-model-alpha';
                        const secondOk = canPickAgain && afterSecond === 'test-model-beta';
                        verdict.push(firstOk && secondOk ? '连续两次下拉选择=过'
                            : `连续两次下拉选择=败(第一次=${afterFirst},第二次=${afterSecond},下拉还在=${canPickAgain})`);
                    }
                }

                // 推进中提示条：出现 → 可点 ✕ 收起 → 跑完自动消失
                // 注意：上面的用例把「模型来源」改成了自定义接口，推进时会真的去连假地址然后失败，
                // 提示条根本不会出现。这里必须先改回「跟随当前」，否则测的是别的东西。
                const apiSelBack = document.querySelector('[data-set="cfg:apiType"]');
                if (apiSelBack) {
                    apiSelBack.value = 'current';
                    apiSelBack.dispatchEvent(new Event('change', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 150));
                }
                const ovTab = [...document.querySelectorAll('.pw-rail-btn')].find(b => b.dataset.tab === 'ov');
                ovTab.click();
                await new Promise(r => setTimeout(r, 120));
                // 总开关默认是关的，推进按钮会 disabled，先打开
                const enabler = document.querySelector('[data-act="toggle-enable"]');
                if (enabler && !enabler.checked) {
                    enabler.checked = true;
                    enabler.dispatchEvent(new Event('change', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 150));
                }
                window.__slowGenerate = 1500;
                document.querySelector('[data-act="run"]')?.click();
                await new Promise(r => setTimeout(r, 350));
                const toastEl = document.getElementById('pw-toast');
                const toastShown = !!toastEl && !toastEl.classList.contains('pw-hidden');
                lines.push(`推进中提示条=${toastShown ? '出现了' : '没出现'}`);
                verdict.push(toastShown ? '推进提示=过' : '推进提示=败');

                // 主动点 ✕ 收起
                document.querySelector('[data-act="toast-dismiss"]')?.click();
                await new Promise(r => setTimeout(r, 120));
                const toastDismissed = !!toastEl && toastEl.classList.contains('pw-hidden');
                verdict.push(toastDismissed ? '主动收起提示=过' : '主动收起提示=败');

                // 等它跑完，提示条应自动消失
                await new Promise(r => setTimeout(r, 1800));
                const toastAfter = !!toastEl && toastEl.classList.contains('pw-hidden');
                lines.push(`跑完后提示条=${toastAfter ? '已隐藏' : '还在'}`);
                verdict.push(toastAfter ? '跑完自动消失=过' : '跑完自动消失=败');

                /* ---- 世界图：关掉再打开还能不能画 ----
                 * 用户报的 bug：关掉世界图再打开，无论推进多少次都是一片空白。
                 * 根因是 render() 每次重建 innerHTML，旧的世界图对象还绑着已经脱离 DOM 的旧画布，
                 * mountGraph 只判断「对象在不在」就 refresh()，于是画在废画布上。
                 * 断言办法：数当前画布上有多少个不透明像素。画在废画布上 → 当前画布全是 0。
                 */
                function canvasInk() {
                    const all = [...document.querySelectorAll('canvas')];
                    const c = document.querySelector('#pw-graph-canvas');
                    if (!c) return { exists: false, ink: 0, w: 0, h: 0, canvases: all.length };
                    const g = c.getContext('2d');
                    let ink = 0;
                    let selfCheck = false;
                    try {
                        const d = g.getImageData(0, 0, c.width, c.height).data;
                        for (let i = 3; i < d.length; i += 4) if (d[i] > 8) ink++;
                        // 自检：自己涂一个像素再读回来。读不回来说明 getImageData 本身有问题，
                        // 不能把 ink=0 当成「没画」。
                        g.save();
                        g.fillStyle = '#ff0000';
                        g.fillRect(0, 0, 2, 2);
                        const d2 = g.getImageData(0, 0, 1, 1).data;
                        selfCheck = d2[3] > 200;
                        g.restore();
                    } catch {
                        ink = -1;
                    }
                    return {
                        exists: true,
                        ink,
                        selfCheck,
                        w: c.width,
                        h: c.height,
                        canvases: all.length,
                        connected: c.isConnected,
                    };
                }

                // 页签按钮每次 render() 都会重建，旧节点会失效，必须每次现查。
                function clickTab(name) {
                    const b = [...document.querySelectorAll('.pw-rail-btn')].find(x => x.dataset.tab === name);
                    if (b) b.click();
                }

                // 先确保世界图是开着的
                clickTab('cfg');
                await new Promise(r => setTimeout(r, 120));
                // 用真点击而不是「改 checked + 派发 change」：产品的勾选框走 click 委派
                // （原生 click 会先翻转 checked 再冒泡），只派发 change 是模拟不出用户操作的。
                let gEnable = document.querySelector('[data-act="graph-enable"]');
                if (gEnable && !gEnable.checked) {
                    gEnable.click();
                    await new Promise(r => setTimeout(r, 150));
                }
                // 切到世界图，先记住正常打开时的墨迹量
                clickTab('graph');
                await new Promise(r => setTimeout(r, 300));
                const inkOn = canvasInk();
                lines.push(`世界图·正常 ${inkOn.exists ? `${inkOn.w}x${inkOn.h} 墨迹=${inkOn.ink}` : '画布不存在'}`);
                verdict.push(inkOn.exists && inkOn.w > 0 && inkOn.ink > 0 ? '世界图正常绘制=过' : `世界图正常绘制=败(${JSON.stringify(inkOn)})`);

                // 关掉世界图（在设置页勾掉，此时 tab 是 cfg，不会经过 mountGraph 的清理分支）
                clickTab('cfg');
                await new Promise(r => setTimeout(r, 120));
                gEnable = document.querySelector('[data-act="graph-enable"]');
                if (gEnable) {
                    gEnable.click();
                    await new Promise(r => setTimeout(r, 150));
                }
                clickTab('graph');
                await new Promise(r => setTimeout(r, 200));
                const closeHint = document.querySelector('#pw-body')?.textContent || '';
                lines.push(`关掉世界图后=${/被关掉了/.test(closeHint) ? '显示提示' : '没有提示'}`);
                verdict.push(/被关掉了/.test(closeHint) ? '关掉后显示提示=过' : '关掉后显示提示=败');

                // 再打开 —— 这一步就是用户踩的坑
                clickTab('cfg');
                await new Promise(r => setTimeout(r, 120));
                gEnable = document.querySelector('[data-act="graph-enable"]');
                if (gEnable) {
                    gEnable.click();
                    await new Promise(r => setTimeout(r, 150));
                }
                clickTab('graph');
                await new Promise(r => setTimeout(r, 300));
                const inkBack = canvasInk();
                lines.push(`世界图·关掉再打开 ${inkBack.exists ? `${inkBack.w}x${inkBack.h} 墨迹=${inkBack.ink}` : '画布不存在'}`);
                verdict.push(inkBack.exists && inkBack.w > 0 && inkBack.ink > 0
                    ? '关掉再打开还能画=过'
                    : `关掉再打开还能画=败(${JSON.stringify(inkBack)})`);

                /* ---- 设置页：事件写法 / 角色写法 必须分开 ---- */
                clickTab('cfg');
                await new Promise(r => setTimeout(r, 150));
                const cfgTxt = document.querySelector('#pw-body')?.textContent || '';
                const hasEventCard = /事件写法/.test(cfgTxt) && /advanceCount|单次最多推进/.test(cfgTxt);
                const hasNpcCard = /角色写法/.test(cfgTxt) && !!document.querySelector('[data-set="cfg:npcUpdateCount"]');
                const hasEventGuide = !!document.querySelector('[data-set="cfg:eventGuide"]');
                const hasNpcGuide = !!document.querySelector('[data-set="cfg:npcGuide"]');
                // v0.9.4：推演节奏三个控件必须在参数页里，且默认值照默认配置来
                const paceChk = document.querySelector('[data-act="pace-guard"]');
                const paceHigh = document.querySelector('[data-set="cfg:paceHighPerDay"]');
                const paceCrit = document.querySelector('[data-set="cfg:paceCriticalPerDay"]');
                verdict.push(paceChk && paceChk.checked
                    ? '节奏记账开关在参数页且默认开=过'
                    : `节奏记账开关在参数页且默认开=败(存在=${!!paceChk} 勾选=${paceChk ? paceChk.checked : 'n/a'})`);
                const paceFall = document.querySelector('[data-set=\"cfg:paceFallbackTurns\"]');
verdict.push(paceFall && paceFall.value === '10'
  ? '没有历法时按轮次兜底默认 10=过'
  : `没有历法时按轮次兜底默认 10=败(值=${paceFall ? paceFall.value : 'n/a'})`);
verdict.push(paceHigh && paceHigh.value === '3' && paceCrit && paceCrit.value === '1'
                    ? '节奏额度默认 每天3起高影响/1起极高=过'
                    : `节奏额度默认 每天3起高影响/1起极高=败(高=${paceHigh ? paceHigh.value : 'n/a'} 极高=${paceCrit ? paceCrit.value : 'n/a'})`);
                verdict.push(hasEventCard && hasNpcCard && hasEventGuide && hasNpcGuide
                    ? '设置页事件/角色分开=过'
                    : `设置页事件/角色分开=败(事件卡=${hasEventCard} 角色卡=${hasNpcCard} 事件要求框=${hasEventGuide} 角色要求框=${hasNpcGuide})`);
                // 「单次推进条数」只属于事件卡：确认它不在角色卡里
                const evCardText = (() => {
                    const cards = [...document.querySelectorAll('.pw-card')];
                    return cards.find(c => /事件写法/.test(c.textContent))?.textContent || '';
                })();
                const npcCardText = (() => {
                    const cards = [...document.querySelectorAll('.pw-card')];
                    return cards.find(c => /角色写法/.test(c.textContent))?.textContent || '';
                })();
                verdict.push(/推进/.test(evCardText) && !/推进/.test(npcCardText)
                    ? '推进条数只在事件卡=过'
                    : `推进条数只在事件卡=败(事件卡含推进=${/推进/.test(evCardText)} 角色卡含推进=${/推进/.test(npcCardText)})`);

                /* ---- 事件卡要显示时间与地点 ---- */
                clickTab('ev');
                await new Promise(r => setTimeout(r, 150));
                const evTxt = document.querySelector('#pw-body')?.textContent || '';
                verdict.push(/斗罗历2888年12月5日下午2点15分/.test(evTxt) && /东市集三层茶楼/.test(evTxt)
                    ? '事件卡显示时间地点=过'
                    : `事件卡显示时间地点=败(文字=${evTxt.slice(0, 240)})`);

                /* ---- 文本框边打边重绘会把输入框整个换掉，光标一起丢 ----
                   用户实测：设置页那四个「额外要求」框，打一个字输入框就消失，
                   得重新点一次才能接着打。这里直接模拟连续输入。 */
                clickTab('cfg');
                await new Promise(r => setTimeout(r, 150));
                const guideInputs = [...document.querySelectorAll('textarea[data-set$="Guide"]')];
                const typedLog = [];
                for (const ta of guideInputs) {
                    const key = ta.dataset.set;
                    ta.focus();
                    ta.value = '测';
                    ta.dispatchEvent(new Event('input', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 40));
                    // 重绘的话这个节点会被丢出 DOM，或者焦点跑到别处
                    const alive = ta.isConnected;
                    const focused = document.activeElement === ta;
                    // 再打第二个字，确认还能连续输入
                    if (alive && focused) {
                        ta.value = '测试';
                        ta.dispatchEvent(new Event('input', { bubbles: true }));
                        await new Promise(r => setTimeout(r, 40));
                    }
                    typedLog.push(`${key}:${alive ? (focused ? (ta.value === '测试' ? '连打正常' : '值没跟上') : '焦点丢了') : '输入框被重建'}`);
                    if (alive && focused) ta.blur();
                }
                const typeOk = typedLog.length === 3 && typedLog.every(x => /连打正常$/.test(x));
                verdict.push(typeOk
                    ? '三个要求框能连续输入=过'
                    : `三个要求框能连续输入=败(共${typedLog.length}个 ${typedLog.join(' / ')})`);

                /* ---- 防 OOC 卡：开关点得动、冲突偏好三档都在 ---- */
                const oocChk = document.querySelector('input[data-act="ooc-guard"]');
                const biasSel = document.querySelector('select[data-set="cfg:conflictBias"]');
                const oocCard = [...document.querySelectorAll('.pw-card')].find(c => /防 OOC/.test(c.textContent));
                let oocNote = 'ok';
                if (!oocChk) oocNote = '没有开关';
                else if (!biasSel) oocNote = '没有冲突偏好下拉';
                else {
                    const before = oocChk.checked;
                    oocChk.click();               // 产品走 click 委派，不能手改 checked
                    await new Promise(r => setTimeout(r, 120));
                    const after = document.querySelector('input[data-act="ooc-guard"]')?.checked;
                    if (after === before) oocNote = '点了没反应';
                    else {
                        // 再点回来，别把状态留在测试里
                        document.querySelector('input[data-act="ooc-guard"]')?.click();
                        await new Promise(r => setTimeout(r, 120));
                    }
                }
                const biasCount = biasSel ? biasSel.options.length : 0;
                verdict.push(oocNote === 'ok' && biasCount === 3 && !!oocCard
                    ? '防 OOC 卡与冲突偏好=过'
                    : `防 OOC 卡与冲突偏好=败(开关=${oocNote} 档位=${biasCount} 卡片=${!!oocCard})`);

                /* ---- v0.4.5：一致性开关 / 世界书卡 / 字数下限 / 事件详情页 ---- */
                const consChk = document.querySelector('input[data-act="consistency"]');
                const wbChk = document.querySelector('input[data-act="worldbook"]');
                const minInput = document.querySelector('[data-set="cfg:npcFieldMin"]');
                const maxInput = document.querySelector('[data-set="cfg:npcFieldMax"]');
                verdict.push(consChk && wbChk && minInput && maxInput
                    ? '一致性/世界书/字数下限控件都在=过'
                    : `一致性/世界书/字数下限控件都在=败(一致性=${!!consChk} 世界书=${!!wbChk} 下限=${!!minInput} 上限=${!!maxInput})`);
                verdict.push(minInput && String(minInput.value) === '60' && maxInput && String(maxInput.value) === '200'
                    ? '字数默认 60~200=过'
                    : `字数默认 60~200=败(下限=${minInput?.value} 上限=${maxInput?.value})`);

                /* ---- v0.4.7：世界书不再有字数上限，聊天按「轮」可调 ---- */
                const wbBudgetGone = document.querySelector('[data-set="cfg:worldbookBudget"]');
                const wbUnlGone = document.querySelector('input[data-act="worldbook-unlimited"]');
                verdict.push(!wbBudgetGone && !wbUnlGone
                    ? '世界书的字数上限与不限开关都已移除=过'
                    : `世界书的字数上限与不限开关都已移除=败(预算框=${!!wbBudgetGone} 不限开关=${!!wbUnlGone})`);
                const turnsInput = document.querySelector('[data-set="cfg:chatHistoryTurns"]');
                verdict.push(turnsInput && String(turnsInput.value) === '10'
                    ? '读最近几轮默认 10=过'
                    : `读最近几轮默认 10=败(值=${turnsInput?.value})`);

                /* ---- v0.5.6：正文读多少字也能调（单条上限）----
                   以前单条写死 320 字，导致读 5 轮和读 50 轮字数差不多。
                   v0.5.7 按用户要求删掉了「每轮预留」，只留这一个数字。 */
                const msgMaxInput = document.querySelector('[data-set="cfg:chatMessageMax"]');
                const turnBudgetGone = document.querySelector('[data-set="cfg:chatTurnBudget"]');
                verdict.push(msgMaxInput && !turnBudgetGone && String(msgMaxInput.value) === '3000'
                    ? '单条最多读多少字默认 3000、每轮预留已删除=过'
                    : `正文读多少字控件=败(单条=${msgMaxInput?.value} 每轮预留还在=${!!turnBudgetGone})`);

                /* ---- v0.5.5：流式输出（默认开）与「查看本轮看到了什么」（默认关）----
                   用户的组合要求是「流式默认开、结构化输出默认关、查看默认关」。
                   查看关着的时候，总览页不该出现那个按钮，而且要在按钮原来的位置
                   告诉人去设置里打开 —— 否则功能等于藏起来了。 */
                const streamChk = document.querySelector('input[data-act="stream"]');
                const peekChk = document.querySelector('input[data-act="input-peek"]');
                const schemaChk = document.querySelector('input[data-act="json-schema"]');
                verdict.push(streamChk && streamChk.checked === true
                    && peekChk && peekChk.checked === false
                    && schemaChk && schemaChk.checked === false
                    ? '流式默认开、结构化输出默认关、查看默认关=过'
                    : `默认值=败(流式=${streamChk?.checked} 结构化=${schemaChk?.checked} 查看=${peekChk?.checked})`);

                // 关着时总览页不该有按钮，但要有指路的话
                let peekOffNote = 'ok';
                try {
                    document.querySelector('.pw-rail-btn[data-tab="ov"]')?.click();
                    await new Promise(r => setTimeout(r, 120));
                    if (document.querySelector('[data-act="show-input"]')) peekOffNote = '默认关着却出现了按钮';
                    else if (!/设置里打开/.test(document.body.innerText || '')) peekOffNote = '没有提示去哪打开';
                    document.querySelector('.pw-rail-btn[data-tab="cfg"]')?.click();
                    await new Promise(r => setTimeout(r, 120));
                } catch (e) { peekOffNote = String(e?.message || e); }
                verdict.push(peekOffNote === 'ok'
                    ? '查看关着时按钮不出现、并提示去哪开=过'
                    : `查看关着时的表现=败(${peekOffNote})`);

                // 打开它，后面那次推进才会留快照（关着时连存都不存）
                let peekOnNote = 'ok';
                try {
                    document.querySelector('input[data-act="input-peek"]')?.click();
                    await new Promise(r => setTimeout(r, 150));
                    const after = document.querySelector('input[data-act="input-peek"]');
                    if (!after || after.checked !== true) peekOnNote = '点了没打开';
                } catch (e) { peekOnNote = String(e?.message || e); }
                verdict.push(peekOnNote === 'ok'
                    ? '打开「查看本轮看到了什么」能生效=过'
                    : `打开「查看本轮看到了什么」=败(${peekOnNote})`);

                /* ---- v0.5.1：世界书改成自己按书名取条目，不再只靠酒馆扫描 2 条 ----
                   验证链条：点一次「推进」→ 走 collectWorldbook → 真去 loadWorldInfo('斗罗宇宙')
                   → 常驻条目（constant，界面蓝灯）无条件收、关键词「史莱克」命中收
                   → 两段都进了发给模型的 prompt（注意：世界书走的是推进请求，不是正文注入）。 */
                let wbNote = 'ok';
                try {
                    const booksBefore = (window.__harness.loadedBooks || []).length;
                    document.querySelector('.pw-rail-btn[data-tab="ov"]')?.click();
                    await new Promise(r => setTimeout(r, 120));
                    const runBtn = document.querySelector('[data-act="run"]');
                    if (!runBtn) wbNote = '找不到推进按钮';
                    else {
                        runBtn.click();
                        for (let i = 0; i < 50; i++) {
                            await new Promise(r => setTimeout(r, 100));
                            if ((window.__harness.loadedBooks || []).length > booksBefore) break;
                        }
                        const loaded = window.__harness.loadedBooks || [];
                        if (!loaded.includes('斗罗宇宙')) wbNote = `没去读世界书（读到的是 ${JSON.stringify(loaded)}）`;
                        else {
                            const raw = window.__harness.lastGenRaw || {};
                            const sent = `${raw.systemPrompt || ''}\n${raw.prompt || ''}`;
                            const hasConst = sent.includes('魂师等级森严');
                            const hasKey = sent.includes('只收怪物');
                            if (hasConst && hasKey) wbNote = 'ok';
                            else if (!hasConst && !hasKey) wbNote = `两段都没进 prompt（长度 ${sent.length}）`;
                            else wbNote = `常驻=${hasConst} 关键词=${hasKey}`;
                        }
                    }
                } catch (e) { wbNote = String(e?.message || e); }
                verdict.push(wbNote === 'ok'
                    ? '世界书自己遍历条目（常驻+关键词）并注入=过'
                    : `世界书自己遍历条目（常驻+关键词）并注入=败(${wbNote})`);

                // 回到设置页，后面的开关断言都在这一页
                document.querySelector('.pw-rail-btn[data-tab="cfg"]')?.click();
                await new Promise(r => setTimeout(r, 150));

/* ---- v0.9.0：破限整页换成「跟随当前预设」----
                   v0.5.5 起结构化输出默认关（用户的中转不认 response_format）。
                   跟随预设默认也关（用户 m10203：要不要用预设由他自己点）。 */
                const breachChk = document.querySelector('input[data-act="breach"]');
                const breachOpen = document.querySelector('[data-act="open-breach"]');
                const schemaChkCfg = document.querySelector('input[data-act="json-schema"]');
                verdict.push(breachChk && breachChk.checked === false && breachOpen
                    && schemaChkCfg && schemaChkCfg.checked === false
                    ? '跟随预设默认关、结构化输出默认关=过'
                    : `跟随预设默认关、结构化输出默认关=败(开关=${!!breachChk}/${breachChk?.checked} 入口=${!!breachOpen} 结构化=${!!schemaChkCfg}/${schemaChkCfg?.checked})`);
                let breachNote = 'ok';
                if (breachChk) {
                    breachChk.click();
                    await new Promise(r => setTimeout(r, 120));
                    const after = document.querySelector('input[data-act="breach"]');
                    if (!after) breachNote = '点完开关不见了';
                    else if (after.checked !== true) breachNote = '点了没打开';
                    else {
                        after.click();
                        await new Promise(r => setTimeout(r, 120));
                        const back = document.querySelector('input[data-act="breach"]');
                        if (back?.checked) breachNote = '再点一次没关掉';
                    }
                } else breachNote = '没有开关';
                verdict.push(breachNote === 'ok'
                    ? '跟随预设开关能开能关=过'
                    : `跟随预设开关能开能关=败(${breachNote})`);

                /* ---- v0.9.0：预设页 = 五项 + 实况卡；旧的打码/注音/破甲整套不该再出现 ---- */
                let pageNote = 'ok';
                const entry = document.querySelector('[data-act="open-breach"]');
                if (!entry) pageNote = '设置页没有打开预设设置的入口';
                else {
                    entry.click();
                    await new Promise(r => setTimeout(r, 150));
                    const need = [
                        ['[data-act="set-cfg"][data-key="followPreset"]', '总开关'],
                        ['[data-act="set-cfg"][data-key="presetPersona"]', '人设段'],
                        ['[data-act="set-cfg"][data-key="presetTurns"]', '示范对话'],
                        ['[data-act="set-cfg"][data-key="useToolOutput"]', '工具强塞'],
                        ['[data-act="set-cfg"][data-key="outputEncode"]', '输出编码'],
                        ['[data-set="cfg:thinkLevel"]', '思考等级'],
                        ['[data-act="set-cfg"][data-key="nativeThinking"]', '原生思考'],
                        ['[data-act="set-cfg"][data-key="breachThinkRepair"]', '输出侧小修'],
                    ];
                    const missing = need.filter(([sel]) => !document.querySelector(sel)).map(([, name]) => name);
                    if (missing.length) pageNote = `缺 ${missing.join('/')}`;
                    else {
                        // 旧的破限开关必须一个都不剩（用户 m10203 要求整页撤掉）
                        const gone = [
                            ['[data-key="breachInputMode"]', '输入转义'],
                            ['[data-key="breachPadding"]', '塞垃圾'],
                            ['[data-key="breachMask"]', '打码'],
                            ['[data-act="breach-level"]', '破甲'],
                            ['[data-set="cfg:breachCustomRules"]', '自定义清洗'],
                        ];
                        const left = gone.filter(([sel]) => document.querySelector(sel)).map(([, name]) => name);
                        if (left.length) pageNote = `旧开关没删干净：${left.join('/')}`;
                    }
                    if (pageNote === 'ok') {
                        // 实况卡必须在（读不到预设也要如实说，不能空着）
                        const hasProbe = [...document.querySelectorAll('.pw-card-title')]
                            .some(t => t.textContent.includes('实况'));
                        if (!hasProbe) pageNote = '没有「实况」卡';
                    }
                    if (pageNote === 'ok') {
                        // 五个分段按钮各点一遍：点第二项要选中，再点第一项要回得来
                        const groups = ['presetPersona', 'presetTurns', 'useToolOutput', 'outputEncode'];
                        for (const key of groups) {
                            const btns = document.querySelectorAll(`[data-act="set-cfg"][data-key="${key}"]`);
                            if (btns.length < 2) { pageNote = `${key} 分段按钮不足两个`; break; }
                            const target = btns[1];
                            target.click();
                            await new Promise(r => setTimeout(r, 80));
                            const now = document.querySelector(`[data-act="set-cfg"][data-key="${key}"].pw-on`);
                            if (!now || now.dataset.val !== target.dataset.val) { pageNote = `${key} 点了没选中`; break; }
                            const first = document.querySelector(`[data-act="set-cfg"][data-key="${key}"]`);
                            first.click();
                            await new Promise(r => setTimeout(r, 80));
                            const back = document.querySelector(`[data-act="set-cfg"][data-key="${key}"].pw-on`);
                            if (!back || back.dataset.val !== first.dataset.val) { pageNote = `${key} 没点回来`; break; }
                        }
                    }
                    if (pageNote === 'ok') {
                        const backBtn = document.querySelector('[data-act="close-breach"]');
                        if (!backBtn) pageNote = '没有返回按钮';
                        else {
                            backBtn.click();
                            await new Promise(r => setTimeout(r, 150));
                            if (!document.querySelector('input[data-act="breach"]')) pageNote = '返回后没回到设置页';
                        }
                    }
                }
                verdict.push(pageNote === 'ok'
                    ? '预设页：五项开关、实况卡、旧开关清干净、返回=过'
                    : `预设页：五项开关、实况卡、旧开关清干净、返回=败(${pageNote})`);

                /* ---- 事件详情二级页：点事件卡进去，只显示这一条，关掉回列表 ---- */
                // 先切到事件页签
                document.querySelector('.pw-rail-btn[data-tab="ev"]')?.click();
                await new Promise(r => setTimeout(r, 150));
                const listBefore = document.querySelectorAll('.pw-mod').length;
                const opener = document.querySelector('[data-act="open-module"]');
                let detailNote = 'ok';
                if (!opener) detailNote = '没有可点的事件卡';
                else {
                    opener.click();
                    await new Promise(r => setTimeout(r, 150));
                    const page = document.querySelector('.pw-detailpage');
                    const stillList = document.querySelectorAll('.pw-mod').length;
                    if (!page) detailNote = '点了没进详情页';
                    else if (stillList !== 0) detailNote = `详情页里还混着列表(${stillList})`;
                    else {
                        // 关掉要能回到列表
                        document.querySelector('[data-act="close-detail"]')?.click();
                        await new Promise(r => setTimeout(r, 150));
                        const back = document.querySelectorAll('.pw-mod').length;
                        if (back !== listBefore) detailNote = `关掉后没回到列表(${back}/${listBefore})`;
                    }
                }
                verdict.push(detailNote === 'ok'
                    ? '事件详情页能进能出=过'
                    : `事件详情页能进能出=败(${detailNote})`);

                /* ---- 「本轮看到了什么」只读页 ----
                   上面刚点过一次「推进世界」，所以 lastInput 里应该有东西。
                   要验三件事：① 按钮在、能进能出；② 页面里真能看到分段字数；
                   ③ 最关键 —— 打开这一页不能改变任何东西（不能再发请求、不能改状态）。 */
                let peekNote = 'ok';
                try {
                    document.querySelector('.pw-rail-btn[data-tab="ov"]')?.click();
                    await new Promise(r => setTimeout(r, 120));
                    const peekBtn = document.querySelector('[data-act="show-input"]');
                    if (!peekBtn) peekNote = '总览页没有「本轮看到了什么」按钮';
                    else {
                        const rawBefore = JSON.stringify(window.__harness.lastGenRaw || {});
                        const promptBefore = window.__harness.extensionPrompt?.['pw_ext_parallel_world'] || '';
                        peekBtn.click();
                        await new Promise(r => setTimeout(r, 200));
                        const page = document.querySelector('.pw-detailpage');
                        const text = page ? (page.innerText || '') : '';
                        if (!page) peekNote = '点了没进页面';
                        else if (!text.includes('总共发出去')) peekNote = '页面里没有总量那一行';
                        else if (!text.includes('【最近的对话')) peekNote = '没有按段列出发出去的内容';
                        else if (!text.includes('设置的是读几轮')) peekNote = '没显示读几轮';
                        // 只读校验：进这一页前后，请求体和注入都必须一模一样
                        else {
                            const rawAfter = JSON.stringify(window.__harness.lastGenRaw || {});
                            const promptAfter = window.__harness.extensionPrompt?.['pw_ext_parallel_world'] || '';
                            if (rawAfter !== rawBefore) peekNote = '看了一下就重发了请求';
                            else if (promptAfter !== promptBefore) peekNote = '看了一下就改了注入';
                            else {
                                document.querySelector('[data-act="close-input"]')?.click();
                                await new Promise(r => setTimeout(r, 150));
                                if (!document.querySelector('[data-act="show-input"]')) peekNote = '关掉后没回到总览页';
                            }
                        }
                    }
                } catch (e) { peekNote = String(e?.message || e); }
                verdict.push(peekNote === 'ok'
                    ? '本轮看到了什么：能看、分段有字数、且只看不改=过'
                    : `本轮看到了什么=败(${peekNote})`);

                /* ---- v0.4.8：注入预览里不该再有态度数值 / 防 OOC / 世界时间 ---- */
                document.querySelector('.pw-rail-btn[data-tab="ov"]')?.click();
                await new Promise(r => setTimeout(r, 120));
                document.querySelector('[data-act="preview"]')?.click();
                await new Promise(r => setTimeout(r, 200));
                const previewText = document.body.innerText || '';
                const leaked = ['【角色态度锚点', '对用户角色态度：', '此刻情绪：', '【后台世界时间】', '/100）']
                    .filter(s => previewText.includes(s));
                verdict.push(leaked.length === 0
                    ? '注入预览里没有态度数值/防OOC/世界时间=过'
                    : `注入预览里没有态度数值/防OOC/世界时间=败(残留=${leaked.join(',')})`);
                const kept = ['心里在想', '近期打算', '长远打算'].filter(s => previewText.includes(s));
                verdict.push(kept.length === 3
                    ? '注入预览里保留想法与目标=过'
                    : `注入预览里保留想法与目标=败(有=${kept.join(',')})`);

                /* ---- v0.4.9：关掉总开关后注入必须清空，切聊天也不能写回来 ---- */
                // 用户报的现象：关掉平行世界后「感觉 API 还在用」，换模型才停。
                // 真实原因是 reloadAll()/initOnce() 无条件 applyInject，关掉后切个聊天
                // 又把世界状态塞回正文了。这条断言就是钉住它。
                const KEY = 'pw_ext_parallel_world';
                const enabler2 = document.querySelector('[data-act="toggle-enable"]');
                let offNote = 'ok';
                if (!enabler2) offNote = '没有总开关';
                else {
                    if (enabler2.checked) {
                        enabler2.checked = false;
                        enabler2.dispatchEvent(new Event('change', { bubbles: true }));
                        await new Promise(r => setTimeout(r, 200));
                    }
                    const afterOff = window.__harness.extensionPrompt[KEY] || '';
                    if (String(afterOff).trim()) offNote = `关掉后注入还有 ${afterOff.length} 字`;
                    else {
                        // 关着的时候模拟「切换聊天」：reloadAll 会被调，不写回来才算对
                        window.__harness.extensionPrompt[KEY] = '（假装是上一次残留的注入）';
                        ctx.eventSource.emit('chat_changed');
                        await new Promise(r => setTimeout(r, 200));
                        const afterChat = window.__harness.extensionPrompt[KEY] || '';
                        if (String(afterChat).trim()) offNote = `切聊天后又被写回来了 ${afterChat.length} 字`;
                    }
                }
                verdict.push(offNote === 'ok'
                    ? '关掉总开关后不再注入=过'
                    : `关掉总开关后不再注入=败(${offNote})`);

                /* ---- v0.5.8：第一页的更新按钮 ----
                   验四件事：① 总览页有「检查更新」；② 点了能查到「有新版本」并给出更新按钮；
                   ③ 点更新后变成「已是最新」或给出「刷新页面后生效」；④ 全程不碰推进逻辑
                   （上面的 lastGenRaw 与注入不能被这次检查改动）。 */
                let upNote = 'ok';
                try {
                    document.querySelector('.pw-rail-btn[data-tab="ov"]')?.click();
                    await new Promise(r => setTimeout(r, 150));
                    const rawBefore2 = JSON.stringify(window.__harness.lastGenRaw || {});
                    const promptBefore2 = window.__harness.extensionPrompt?.['pw_ext_parallel_world'] || '';
                    const checkBtn = document.querySelector('[data-act="check-update"]');
                    if (!checkBtn) upNote = '总览页没有更新按钮';
                    else {
                        checkBtn.click();
                        await new Promise(r => setTimeout(r, 400));
                        const afterCheck = document.body.innerText || '';
                        if (!afterCheck.includes('更新到最新版')) upNote = `没显示「更新到最新版」（当前页面没出现该字样）`;
                        else {
                            const doBtn = document.querySelector('[data-act="do-update"]');
                            if (!doBtn) upNote = '有新版却没给更新按钮';
                            else {
                                doBtn.click();
                                await new Promise(r => setTimeout(r, 400));
                                const afterUpdate = document.body.innerText || '';
                                if (!/已拉到|已是最新/.test(afterUpdate)) upNote = '更新完没有结果提示';
                            }
                        }
                        const rawAfter2 = JSON.stringify(window.__harness.lastGenRaw || {});
                        const promptAfter2 = window.__harness.extensionPrompt?.['pw_ext_parallel_world'] || '';
                        if (upNote === 'ok' && rawAfter2 !== rawBefore2) upNote = '检查更新时重发了推进请求';
                        if (upNote === 'ok' && promptAfter2 !== promptBefore2) upNote = '检查更新时改了注入';
                    }
                } catch (e) { upNote = String(e?.message || e); }
                verdict.push(upNote === 'ok'
                    ? '第一页有更新按钮：能查、能拉、且不碰推进=过'
                    : `第一页有更新按钮=败(${upNote})`);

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
