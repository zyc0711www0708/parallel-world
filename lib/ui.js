/**
 * 界面层：一个悬浮面板，七个页签。
 * 所有动态文本都先转义再拼进 HTML —— 模型返回的内容一律当作不可信数据。
 */

import { createWorldGraph } from './graph.js';
import { effectiveImpact, isInjectable } from './engine.js';
import { fetchModels, testCustomApi } from './generate.js';
import { checkUpdate, runUpdate, localVersion } from './update.js';
import { describePreset } from './preset.js';
import * as think from './think.js';
import { DIFFICULTY } from './dice.js';

const LS_PANEL = 'pw_panel_geometry_v1';
const LS_LAUNCHER = 'pw_launcher_pos_v1';

const IMPACT_TEXT = { none: '无', low: '低', mid: '中', high: '高', critical: '最高' };
const IMPACT_CLASS = { none: 'pw-i-none', low: 'pw-i-low', mid: 'pw-i-mid', high: 'pw-i-high', critical: 'pw-i-crit' };

/**
 * 世界时间的显示文本。没填就显示"未设定"，其余原样展示。
 */
function clockText(worldClock) {
    const s = String(worldClock || '').trim();
    // 不再过滤「第3日」这类写法 —— 有些世界观本来就这么记日，藏掉等于把时间藏了
    return s || '未设定';
}

function esc(v) {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function clip(v, max) {
    const s = String(v ?? '');
    return s.length > max ? `${s.slice(0, max)}…` : s;
}

function fmtTime(iso) {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
    } catch {
        return iso;
    }
}

const TABS = [
    { id: 'ov', icon: '🌌', label: '总览' },
    { id: 'ev', icon: '📜', label: '事件' },
    { id: 'npc', icon: '👤', label: '角色' },
    { id: 'th', icon: '🧠', label: '思考' },
    { id: 'dice', icon: '🎲', label: '命运骰' },
    { id: 'graph', icon: '🌐', label: '世界图' },
    { id: 'cfg', icon: '⚙️', label: '设置' },
];

const LS_LAUNCHER_SEEN = 'pw_launcher_seen_v1';

/**
 * 第一次装上扩展时，右下角那个圆球没人认得出来（用户实测原话：「悬浮按钮没发现」）。
 * 所以在球上方冒一次气泡，点过就永不再出现。
 */
function maybeShowTip(el) {
    try {
        if (localStorage.getItem(LS_LAUNCHER_SEEN) === '1') return;
    } catch {
        return;
    }
    const tip = document.createElement('div');
    tip.className = 'pw-tip';
    tip.textContent = '👆 点这里打开平行世界';
    el.appendChild(tip);
    setTimeout(() => tip.remove(), 8000);
}

function markTipSeen(el) {
    el.querySelector('.pw-tip')?.remove();
    try {
        localStorage.setItem(LS_LAUNCHER_SEEN, '1');
    } catch {
        // 忽略
    }
}

/**
 * 悬浮球的定位必须用 top，不能用 bottom。
 *
 * 手机酒馆里 `html` 带 `-webkit-transform: translateZ(0)`（style.css:143），
 * fixed 元素的包含块因此变成 html；而手机端 `body` 又被设成 `position:fixed`
 * （mobile-styles.css:250），html 里没有在流内容，高度塌成 0。
 * 结果：`bottom:76px` 从那个 0 高度盒子的下边缘（y=0）往上量 → 球跑到 top:-117，
 * 整个在屏幕外面。桌面端 body 不是 fixed，所以看不出问题。
 * 对照实测见 tests/mech-frame.html（A 现状 在视口内=false，C/F 用 top 为 true）。
 */
function launcherGapDefault() {
    return window.innerWidth <= 640 ? 76 : 18;
}

/** 把「离右边多远 / 离底边多远」换算成 right + top 写上去。 */
function applyLauncherPos(el, right, gap) {
    const w = Math.max(0, Math.round(window.innerWidth - right - el.offsetWidth));
    const h = Math.max(0, Math.round(window.innerHeight - gap - el.offsetHeight));
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.left = `${w}px`;
    el.style.top = `${h}px`;
}

/** 读存下来的位置。老的记录里是 bottom，这里统一按 gap 处理。 */
function restoreLauncherPos(el) {
    let right = 0;
    let gap = 0;
    try {
        const raw = localStorage.getItem(LS_LAUNCHER);
        const g = raw ? JSON.parse(raw) : null;
        if (g && Number.isFinite(g.right)) {
            right = Math.max(0, g.right);
            gap = Number.isFinite(g.gap) ? Math.max(0, g.gap)
                : (Number.isFinite(g.bottom) ? Math.max(0, g.bottom) : launcherGapDefault());
        } else {
            right = window.innerWidth <= 640 ? 12 : 18;
            gap = launcherGapDefault();
        }
    } catch {
        right = window.innerWidth <= 640 ? 12 : 18;
        gap = launcherGapDefault();
    }
    // 尺寸要等它进 DOM 并完成布局后才知道，所以这里用 rAF 兜一次
    applyLauncherPos(el, right, gap);
    requestAnimationFrame(() => applyLauncherPos(el, right, gap));
}

/** 存「离右边/底边多远」，窗口缩放或转屏后仍然贴角。 */
function saveLauncherPos(el) {
    try {
        const rect = el.getBoundingClientRect();
        const right = Math.max(0, Math.round(window.innerWidth - rect.right));
        const gap = Math.max(0, Math.round(window.innerHeight - rect.bottom));
        localStorage.setItem(LS_LAUNCHER, JSON.stringify({ right, gap }));
        applyLauncherPos(el, right, gap);
    } catch {
        // 忽略
    }
}

/** 让悬浮球可拖动；没拖动就当作点击。 */
function makeLauncherDraggable(el, onClick) {
    let down = null;
    let moved = false;

    el.addEventListener('pointerdown', e => {
        const rect = el.getBoundingClientRect();
        down = { x: e.clientX, y: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
        moved = false;
        el.setPointerCapture?.(e.pointerId);
    });

    el.addEventListener('pointermove', e => {
        if (!down) return;
        if (!moved && Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) < 6) return;
        moved = true;
        // 拖动期间用 left/top 定位，必须先把 right/bottom 让开，否则两边互相拉扯
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        const left = Math.max(0, Math.min(window.innerWidth - 40, e.clientX - down.dx));
        const top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - down.dy));
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
    });

    const finish = () => {
        if (!down) return;
        down = null;
        lastPointerAction = Date.now();
        if (moved) saveLauncherPos(el);
        else onClick();
    };

    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', () => { down = null; });

    // 兜底：某些手机浏览器/内嵌 WebView 上 pointer 事件会被 body 的
    // touch-action:none 吞掉，只剩 click。这里用一个标记防止同一次操作触发两遍。
    el.addEventListener('click', e => {
        e.preventDefault();
        if (Date.now() - lastPointerAction < 600) return;
        lastPointerAction = Date.now();
        onClick();
    });
}

let lastPointerAction = 0;

/**
 * 往酒馆的魔法棒菜单（#extensionsMenu）里加一个入口。
 * 找不到菜单不是错误 —— 悬浮球和斜杠命令照样能用。
 */
function mountMenuEntry(onClick) {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('pw-menu-item')) return;
    const item = document.createElement('div');
    item.id = 'pw-menu-item';
    item.className = 'list-group-item flex-container flexGap5';
    item.innerHTML = '<div class="fa-solid fa-globe extensionsMenuExtensionButton"></div><span>平行世界</span>';
    item.addEventListener('click', onClick);
    menu.appendChild(item);
}

export function mountUI({ getState, actions }) {
    const oldPanel = document.getElementById('pw-panel');
    const oldLauncher = document.getElementById('pw-launcher');
    // 只有「面板、悬浮球、接口三者都在」才算真的已经挂好了。
    // 否则一定是扩展更新后残留的旧 DOM（或者模块被重新加载）——必须清掉重建，
    // 不然这里直接返回会让悬浮球永远不再出现（用户实测原话：「依旧没有悬浮球」）。
    if (oldPanel && oldLauncher && existingUi) return existingUi;
    if (oldPanel || oldLauncher) {
        oldPanel?.remove();
        oldLauncher?.remove();
        existingUi = null;
    }

    const launcher = document.createElement('div');
    launcher.id = 'pw-launcher';
    launcher.innerHTML = '<span>🌌</span><em>平行世界</em>';
    document.body.appendChild(launcher);
    restoreLauncherPos(launcher);
    maybeShowTip(launcher);

    const panel = document.createElement('div');
    panel.id = 'pw-panel';
    panel.className = 'pw-hidden';
    panel.innerHTML = `
        <header id="pw-head">
            <div class="pw-title"><span>🌌</span> 平行世界</div>
            <div class="pw-head-actions">
                <span id="pw-busy" class="pw-dot" title="空闲"></span>
                <button class="pw-icon-btn" data-act="fullscreen" title="全屏 / 还原">⛶</button>
                <button class="pw-icon-btn" data-act="close" title="收起">✕</button>
            </div>
        </header>
        <div id="pw-toast" class="pw-hidden">
            <span class="pw-toast-spin"></span>
            <span class="pw-toast-text">正在推进世界…</span>
            <button class="pw-toast-close" data-act="toast-dismiss" title="收起提示">✕</button>
        </div>
        <nav id="pw-rail"></nav>
        <main id="pw-body"></main>
        <footer id="pw-foot"><span id="pw-foot-text">就绪</span></footer>
    `;
    document.body.appendChild(panel);

    const railEl = panel.querySelector('#pw-rail');
    const bodyEl = panel.querySelector('#pw-body');
    const footEl = panel.querySelector('#pw-foot-text');
    const busyEl = panel.querySelector('#pw-busy');
    const toastEl = panel.querySelector('#pw-toast');
    const toastTextEl = panel.querySelector('#pw-toast .pw-toast-text');

    const uiState = {
        open: false, tab: 'ov', graph: null, graphCanvas: null,
        preview: '', models: [], apiStatus: '', toastDismissed: false,
        // 事件详情二级页：存的是事件 id。空 = 在主页面（事件列表）。
        detailId: '',
        // 破限设置二级页：true 时设置页签显示的是破限页而不是常规设置
        breachPage: false,
        // 「本轮看到了什么」二级页：只读快照，空 = 不在这一页
        showInput: false,
        // 更新检查的状态机：idle → checking → latest / behind / norepo / error
        // 结果只放内存，不落盘（每次打开页面重新问一次，免得显示过期结论）
        update: { state: 'idle', local: '', branch: '', commit: '', remoteUrl: '', message: '', busy: false },
    };

    /* -------------------------------------------------------- 推进提示条 */

    // 推进是要等上下游几十秒的事，以前只有一个 8px 的小圆点在闪，手机上根本注意不到。
    // 现在给一条明显的条子：出现即表示正在跑，跑完自动消失，也可以自己点 ✕ 先收掉。
    function setToast(text) {
        if (!toastEl) return;
        if (text) {
            toastTextEl.textContent = text;
            uiState.toastDismissed = false;
            toastEl.classList.remove('pw-hidden');
        } else {
            toastEl.classList.add('pw-hidden');
        }
    }

    function syncToast(s) {
        if (!toastEl) return;
        if (!s.busy) {
            // 跑完了就自动消失，不再需要用户点 ✕
            setToast('');
            return;
        }
        // 用户主动点过 ✕：这一轮就别再冒出来了，等下一次推进再说
        if (uiState.toastDismissed) {
            toastEl.classList.add('pw-hidden');
            return;
        }
        const label = uiState.toastLabel || '正在推进世界…';
        setToast(label);
    }

    railEl.innerHTML = TABS.map(t => `
        <button class="pw-rail-btn" data-act="tab" data-tab="${t.id}">
            <span>${t.icon}</span><em>${t.label}</em>
        </button>
    `).join('');

    function restoreGeometry() {
        try {
            const raw = localStorage.getItem(LS_PANEL);
            if (!raw) return;
            const g = JSON.parse(raw);
            if (!g) return;
            // 以前的版本会在面板藏起来之后再量尺寸（全是 0），存下一堆「缩成最小」的坏记录。
            // 这里把明显不合理的尺寸当损坏丢掉，让面板回到默认大小。
            if (!(Number(g.width) >= 360 && Number(g.height) >= 320)) {
                localStorage.removeItem(LS_PANEL);
                return;
            }
            if (Number.isFinite(g.left)) panel.style.left = `${g.left}px`;
            if (Number.isFinite(g.top)) panel.style.top = `${g.top}px`;
            if (Number.isFinite(g.width)) panel.style.width = `${g.width}px`;
            if (Number.isFinite(g.height)) panel.style.height = `${g.height}px`;
        } catch {
            // 忽略损坏的几何记录
        }
    }

    function saveGeometry() {
        // 全屏态的尺寸不能存：否则下次打开会变成「全屏大小的悬浮窗」
        if (panel.classList.contains('pw-fullscreen')) return;
        // 面板藏起来时量到的尺寸全是 0，存下去下次打开会缩成最小尺寸
        if (panel.classList.contains('pw-hidden')) return;
        try {
            // 用 clientWidth/clientHeight（内容盒）而不是 rect（含边框）：
            // rect 比 style.width 大 2px 边框，存了再还原会每开关一次胖 2px。
            const w = panel.clientWidth;
            const h = panel.clientHeight;
            if (w < 1 || h < 1) return;
            const rect = panel.getBoundingClientRect();
            localStorage.setItem(LS_PANEL, JSON.stringify({
                left: Math.round(rect.left), top: Math.round(rect.top),
                width: Math.round(w), height: Math.round(h),
            }));
        } catch {
            // 忽略
        }
    }

    /* ----------------------------------------------------------- 拖拽 */

    let drag = null;
    panel.querySelector('#pw-head').addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        const rect = panel.getBoundingClientRect();
        drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
        e.currentTarget.setPointerCapture?.(e.pointerId);
    });
    panel.querySelector('#pw-head').addEventListener('pointermove', e => {
        if (!drag) return;
        const left = Math.max(0, Math.min(window.innerWidth - 120, e.clientX - drag.dx));
        const top = Math.max(0, Math.min(window.innerHeight - 60, e.clientY - drag.dy));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
    });
    panel.querySelector('#pw-head').addEventListener('pointerup', () => {
        if (!drag) return;
        drag = null;
        saveGeometry();
    });

    /* ------------------------------------------------------- 各页内容 */

    /* -------------------------------------------------------- 更新那一块 */

    // 第一页放一个「有没有新版」的条子。四种结论各自长什么样：
    //   idle     —— 还没问过，给个「检查更新」按钮
    //   checking —— 转圈，按钮禁用
    //   latest   —— 绿字「已是最新」，附版本号和 commit
    //   behind   —— 黄字「有新版本」，给「更新」按钮（点完要刷新页面）
    //   norepo   —— 灰字说明这份是手动装的，没法一键更新（绝不显示"已是最新"）
    //   error    —— 红字，照抄服务端给的原文
    function updateBlock() {
        const u = uiState.update || {};
        const ver = u.local ? `v${esc(u.local)}` : '';
        const meta = [ver, u.branch && esc(u.branch), u.commit && esc(u.commit)].filter(Boolean).join(' · ');
        const line = (cls, text) => `<p class="${cls}">${text}</p>`;

        if (u.state === 'checking') {
            return `<div class="pw-card">
                <div class="pw-kv"><b>版本</b><span>${meta || '读取中…'}</span></div>
                ${line('pw-hint', '正在问服务器有没有新版…')}
            </div>`;
        }
        if (u.state === 'behind') {
            return `<div class="pw-card">
                <div class="pw-kv"><b>版本</b><span>${meta || ''}</span></div>
                <div class="pw-row">
                    <button class="pw-btn pw-primary" data-act="do-update" ${u.busy ? 'disabled' : ''}>${u.busy ? '正在更新…' : '⤓ 更新到最新版'}</button>
                    <button class="pw-btn pw-sm" data-act="check-update" ${u.busy ? 'disabled' : ''}>再查一次</button>
                </div>
                ${line('pw-hint', '有新版本。点上面的按钮拉下来，拉完要<b>刷新页面</b>才生效。')}
            </div>`;
        }
        if (u.state === 'latest') {
            return `<div class="pw-card">
                <div class="pw-kv"><b>版本</b><span>${meta || ''}</span></div>
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="check-update">再查一次</button>
                </div>
                ${line('pw-ok', u.message ? `✓ ${esc(u.message)}` : '✓ 已是最新版本')}
            </div>`;
        }
        if (u.state === 'norepo') {
            return `<div class="pw-card">
                <div class="pw-kv"><b>版本</b><span>${meta || ''}</span></div>
                ${line('pw-hint', '这份扩展不是从 GitHub 链接装的（文件夹里没有 <code>.git</code>），所以没法在这里一键更新。要用新版本，只能重新拷一份进去，或者删掉重装。')}
            </div>`;
        }
        if (u.state === 'error') {
            return `<div class="pw-card">
                <div class="pw-kv"><b>版本</b><span>${meta || ''}</span></div>
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="check-update">重新检查</button>
                </div>
                ${line('pw-error', `✕ 问不到版本信息：${esc(u.message || '原因不明')}`)}
            </div>`;
        }
        return `<div class="pw-card">
            <div class="pw-kv"><b>版本</b><span>${meta || '未知'}</span></div>
            <div class="pw-row">
                <button class="pw-btn pw-sm" data-act="check-update">检查更新</button>
            </div>
        </div>`;
    }

    function tabOverview(s) {
        const d = s.data;
        const cfg = s.cfg;
        const live = (d.modules || []).filter(isInjectable);
        const counts = { low: 0, mid: 0, high: 0 };
        for (const m of live) {
            const t = effectiveImpact(m);
            if (t === 'high' || t === 'critical') counts.high += 1;
            else if (t === 'mid') counts.mid += 1;
            else counts.low += 1;
        }
        const runInfo = s.lastRun
            ? `上次推进：${fmtTime(s.lastRun.at)}｜${s.lastRun.elapsedMs}ms｜${s.lastRun.via === 'custom' ? '自定义接口' : '当前 API'}${s.lastRun.attempt > 1 ? '｜重试过' : ''}`
            : '还没有推进过';
        return `
            <div class="pw-card">
                <label class="pw-switch">
                    <input type="checkbox" data-act="toggle-enable" ${cfg.enabled ? 'checked' : ''}>
                    <span>启用平行世界</span>
                </label>
                <p class="pw-hint">关掉后不再自动推进，也不再往提示词里注入。数据仍然留着。</p>
            </div>

            <div class="pw-card">
                <div class="pw-kv"><b>轮次</b><span>${esc(d.turn)}</span></div>
                <div class="pw-kv"><b>世界时间</b><span>${esc(clockText(d.worldClock))}</span></div>
                <div class="pw-kv"><b>进行中事件</b><span>${live.length} 个（低 ${counts.low}／中 ${counts.mid}／高 ${counts.high}）</span></div>
                <div class="pw-kv"><b>角色档案</b><span>${(d.npcs || []).length} 个</span></div>
                <div class="pw-kv"><b>下次骰</b><span>第 ${esc(d.dice?.nextTurn ?? 0)} 轮</span></div>
            </div>

            <div class="pw-card">
                <div class="pw-row">
                    <button class="pw-btn pw-primary" data-act="run" ${s.busy || !cfg.enabled ? 'disabled' : ''}>▶ 推进世界</button>
                    <button class="pw-btn" data-act="roll" ${!cfg.dice.enabled ? 'disabled' : ''}>🎲 掷骰</button>
                </div>
                <div class="pw-row">
                    <button class="pw-btn" data-act="preview">👁 预览注入</button>
                    ${cfg.inputPeek === true ? '<button class="pw-btn" data-act="show-input">🔍 本轮看到了什么</button>' : ''}
                    <button class="pw-btn" data-act="restore">↩ 回滚一格</button>
                    <button class="pw-btn pw-danger" data-act="clear">清空数据</button>
                </div>
                ${cfg.inputPeek === true ? '' : '<p class="pw-hint">想在每轮结束后看看我们到底发了什么（多少字、分几段、世界书占多少），到 ⚙️ 设置里打开「🔍 查看本轮看到了什么」。默认是关的，不开就不记录。</p>'}
                <p class="pw-hint">${esc(runInfo)}</p>
                ${s.lastError ? `<p class="pw-error">✕ ${esc(s.lastError)}</p>` : ''}
                ${uiState.preview ? `<pre class="pw-preview">${esc(uiState.preview)}</pre>` : ''}
            </div>

            ${updateBlock()}

            <div class="pw-card">
                <div class="pw-kv"><b>世界总状态</b><span>${esc(d.globalState?.title || '—')}</span></div>
                <p class="pw-detail">${esc(d.globalState?.detail || '还没有世界状态。点一次「推进世界」。')}</p>
            </div>
        `;
    }

    function tabEvents(s) {
        const mods = (s.data.modules || []).slice().sort((a, b) => {
            const rank = { none: 0, low: 1, mid: 2, high: 3, critical: 4 };
            return (rank[effectiveImpact(b)] || 0) - (rank[effectiveImpact(a)] || 0);
        });
        if (!mods.length) {
            return `
                <div class="pw-card"><p class="pw-hint">还没有事件。点「推进世界」，或者手动加一条。</p></div>
                ${manualEventForm()}
            `;
        }
        const rows = mods.map(m => {
            // 时间原样展示。有些世界观本来就写「第3日」，过滤掉等于把时间藏了
            const when = String(m.occurredAt || '').trim();
            const where = String(m.currentLocation || '').trim();
            const meta = [when ? `🕒 ${when}` : '', where ? `📍 ${where}` : ''].filter(Boolean).join('｜');
            return `
            <div class="pw-mod" data-node="${esc(m.id)}">
                <div class="pw-mod-head pw-clickable" data-act="open-module" data-id="${esc(m.id)}">
                    <span class="pw-chip ${IMPACT_CLASS[effectiveImpact(m)] || ''}">${IMPACT_TEXT[effectiveImpact(m)] || '无'}</span>
                    <b>${esc(clip(m.title, 60))}</b>
                    <span class="pw-mod-meta">${esc(m.type)}｜剩 ${esc(m.remainingTurns)} 轮</span>
                </div>
                ${meta ? `<p class="pw-mod-where">${esc(meta)}</p>` : ''}
                <p class="pw-detail">${esc(clip(m.currentState || m.detail, 400))}</p>
                ${m.progressEnabled ? `<div class="pw-progress"><i style="width:${Math.max(0, Math.min(100, Number(m.progress) || 0))}%"></i></div><p class="pw-hint">进度 ${esc(m.progress)}%${m.progressNote ? `｜${esc(clip(m.progressNote, 80))}` : ''}</p>` : ''}
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="single" data-id="${esc(m.id)}">推进这条</button>
                    <button class="pw-btn pw-sm" data-act="open-module" data-id="${esc(m.id)}">详情</button>
                    <button class="pw-btn pw-sm pw-danger" data-act="del-module" data-id="${esc(m.id)}">移除</button>
                </div>
            </div>
        `;
        }).join('');
        return `<div class="pw-card">${rows}</div>${manualEventForm()}`;
    }

    function manualEventForm() {
        return `
            <div class="pw-card pw-add">
                <div class="pw-card-title">手动加一条事件</div>
                <div class="pw-grid2">
                    <label>标题<input data-form="new-title" placeholder="例如 商会内讧"></label>
                    <label>类型
                        <select data-form="new-type">
                            <option value="event">事件</option>
                            <option value="npc">角色动向</option>
                            <option value="faction">势力</option>
                            <option value="location">地点</option>
                            <option value="rumor">传闻</option>
                            <option value="danger">危险</option>
                            <option value="daily">日常</option>
                            <option value="other">其他</option>
                        </select>
                    </label>
                    <label>影响
                        <select data-form="new-impact">
                            <option value="low">低</option>
                            <option value="mid">中</option>
                            <option value="high">高</option>
                            <option value="critical">最高</option>
                            <option value="none">无</option>
                        </select>
                    </label>
                    <label>保留轮数<input type="number" min="1" max="20" value="3" data-form="new-turns"></label>
                    <label>发生时间<input data-form="new-time" placeholder="第3日 傍晚"></label>
                </div>
                <label class="pw-full">地点<input data-form="new-location" placeholder="例如 东市集三层茶楼"></label>
                <label class="pw-full">内容<textarea data-form="new-detail" rows="3" placeholder="什么时候、在什么地方、谁参与、发生了什么、为什么"></textarea></label>
                <div class="pw-row"><button class="pw-btn pw-primary pw-sm" data-act="add-module">加入</button></div>
            </div>
        `;
    }

    function tabNpcs(s) {
        const npcs = (s.data.npcs || []).slice().sort((a, b) => (Number(b.attitudeLevel) || 0) - (Number(a.attitudeLevel) || 0));
        if (!npcs.length) return '<div class="pw-card"><p class="pw-hint">还没有角色档案。推进一次世界，模型会写进来。</p></div>';
        return `<div class="pw-card">${npcs.map(n => `
            <div class="pw-npc">
                <div class="pw-mod-head"><b>${esc(n.name)}</b><span class="pw-mod-meta">${esc(n.location || '位置未知')}｜态度 ${esc(n.attitudeLevel)}</span></div>
                <div class="pw-kv"><b>情绪</b><span>${esc(n.emotion || '—')}（${esc(n.emotionLevel)}）</span></div>
                <div class="pw-kv"><b>想法</b><span>${esc(clip(n.currentThought, 160) || '—')}</span></div>
                <div class="pw-kv"><b>短期</b><span>${esc(clip(n.shortTermGoal, 160) || '—')}</span></div>
                <div class="pw-kv"><b>长期</b><span>${esc(clip(n.longTermGoal, 160) || '—')}</span></div>
                <div class="pw-kv"><b>健康／疲劳</b><span>${esc(n.health || '—')}／${esc(n.fatigue || '—')}</span></div>
                <div class="pw-row"><button class="pw-btn pw-sm pw-danger" data-act="del-npc" data-name="${esc(n.name)}">移除</button></div>
            </div>
        `).join('')}</div>`;
    }

    function tabThink(s) {
        const cfg = s.cfg;
        const mods = think.ensureModules(cfg);
        return `
            <div class="pw-card">
                <label class="pw-switch">
                    <input type="checkbox" data-act="think-enable" ${cfg.think.enabled ? 'checked' : ''}>
                    <span>生成前跑思考模块</span>
                </label>
                <p class="pw-hint">这些是"自查清单"，会拼进生成提示词。开着的模块共 ${think.activeCount(cfg)} 个。</p>
            </div>
            <div class="pw-card">
                ${mods.map(m => `
                    <div class="pw-think">
                        <label class="pw-switch"><input type="checkbox" data-act="think-toggle" data-id="${esc(m.id)}" ${m.enabled ? 'checked' : ''}><span>${esc(m.name)}</span></label>
                        <textarea rows="4" data-set="think:${esc(m.id)}">${esc(m.content)}</textarea>
                        <div class="pw-row">
                            <button class="pw-btn pw-sm" data-act="think-up" data-id="${esc(m.id)}">↑</button>
                            <button class="pw-btn pw-sm" data-act="think-down" data-id="${esc(m.id)}">↓</button>
                            <button class="pw-btn pw-sm pw-danger" data-act="think-del" data-id="${esc(m.id)}">删除</button>
                        </div>
                    </div>
                `).join('')}
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="think-add">加一个模块</button>
                    <button class="pw-btn pw-sm" data-act="think-reset">恢复默认</button>
                </div>
            </div>
        `;
    }

    function tabDice(s) {
        const cfg = s.cfg;
        const d = s.data;
        const log = (d.dice?.log || []).slice().reverse();
        return `
            <div class="pw-card">
                <label class="pw-switch">
                    <input type="checkbox" data-act="dice-enable" ${cfg.dice.enabled ? 'checked' : ''}>
                    <span>启用命运骰</span>
                </label>
                <div class="pw-grid2">
                    <label>最短间隔（轮）<input type="number" min="1" max="99" value="${esc(cfg.dice.intervalMin)}" data-set="cfg:dice.intervalMin"></label>
                    <label>最长间隔（轮）<input type="number" min="1" max="99" value="${esc(cfg.dice.intervalMax)}" data-set="cfg:dice.intervalMax"></label>
                </div>
                <label class="pw-full">难度
                    <select data-set="cfg:dice.difficulty">
                        ${Object.entries(DIFFICULTY).map(([k, v]) => `<option value="${k}" ${cfg.dice.difficulty === k ? 'selected' : ''}>${v.label}（≥${Math.round(v.threshold * 100)}% 才出大事）</option>`).join('')}
                    </select>
                </label>
                <p class="pw-hint">下次骰在第 ${esc(d.dice?.nextTurn ?? 0)} 轮。到点后下一次推进会强制生成一条骰子事件。</p>
                <div class="pw-row"><button class="pw-btn pw-sm" data-act="roll">现在掷一次</button></div>
            </div>
            <div class="pw-card">
                <div class="pw-card-title">掷骰记录</div>
                ${log.length ? log.map(e => `
                    <div class="pw-kv"><b>#${esc(e.turn)}</b><span>${esc(e.value)}／${esc(e.difficulty)} → ${IMPACT_TEXT[e.impact] || esc(e.impact)}｜${esc(clip(e.title, 40))}</span></div>
                `).join('') : '<p class="pw-hint">还没掷过。</p>'}
            </div>
        `;
    }

    function tabGraph(s) {
        if (!s.cfg.graph.enabled) {
            return '<div class="pw-card"><p class="pw-hint">世界图在设置里被关掉了。</p><div class="pw-row"><button class="pw-btn pw-sm" data-act="graph-enable">打开世界图</button></div></div>';
        }
        return `
            <div class="pw-graph-wrap">
                <canvas id="pw-graph-canvas"></canvas>
                <p class="pw-hint pw-graph-hint">拖动旋转｜点亮点看详情｜颜色越红影响越大</p>
            </div>
            <div class="pw-card" id="pw-graph-detail"><p class="pw-hint">点一个亮点，这里会显示它的详情。</p></div>
        `;
    }

    function tabConfig(s) {
        const cfg = s.cfg;
        const custom = cfg.apiType === 'custom';
        return `
            <div class="pw-card">
                <div class="pw-card-title">推进节奏</div>
                <label class="pw-full">自动推进
                    <select data-set="cfg:autoMode">
                        <option value="manual" ${cfg.autoMode === 'manual' ? 'selected' : ''}>只手动</option>
                        <option value="auto" ${cfg.autoMode === 'auto' ? 'selected' : ''}>每条回复后自动</option>
                        <option value="interval" ${cfg.autoMode === 'interval' ? 'selected' : ''}>每 N 条回复</option>
                    </select>
                </label>
                <div class="pw-grid2">
                    <label>N 条
                        <input type="number" min="1" max="99" value="${esc(cfg.autoInterval)}" data-set="cfg:autoInterval">
                    </label>
                    <label>后台镜头数
                        <input type="number" min="1" max="24" value="${esc(cfg.moduleCount)}" data-set="cfg:moduleCount">
                    </label>
                </div>
                <p class="pw-hint">每条回复都会让事件寿命 -1 轮，归零就退场。镜头数决定要维持多少个事件。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">⚖️ 推演节奏（一天别出太多大事）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="pace-guard" ${cfg.paceGuard !== false ? 'checked' : ''}>
                    <span>记账并在超预算时自动降级</span>
                </label>
                <div class="pw-grid2">
                    <label>每个世界日最多几起「高影响」<input type="number" min="0" max="12" value="${esc(cfg.paceHighPerDay)}" data-set="cfg:paceHighPerDay"></label>
                    <label>每个世界日最多几起「极高影响」<input type="number" min="0" max="6" value="${esc(cfg.paceCriticalPerDay)}" data-set="cfg:paceCriticalPerDay"></label>
                </div>
                <label>没有历法时（轻小说、同人常见），每几轮算「一天」<input type="number" min="0" max="200" value="${esc(cfg.paceFallbackTurns)}" data-set="cfg:paceFallbackTurns"></label>
                <p class="pw-hint">填 0 = 不限。默认每天 3 起高影响、1 起极高。超出的新事件会被降级（极高→高→中），面板的运行记录里会写明降了哪条、为什么。关掉这个开关就完全不记账、不降级。第三个数字只在抽不出日期时用：你的题材里没有年月日（写「第 3 天」或者干脆不写时间），就按轮次清账，默认 10 轮。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">📜 事件写法（只管事件）</div>
                <div class="pw-grid2">
                    <label>最短字数<input type="number" min="20" max="3000" value="${esc(cfg.eventWordMin)}" data-set="cfg:eventWordMin"></label>
                    <label>最长字数<input type="number" min="20" max="5000" value="${esc(cfg.eventWordMax)}" data-set="cfg:eventWordMax"></label>
                </div>
                <label class="pw-full">单次最多推进几条已有事件
                    <input type="number" min="0" max="24" value="${esc(cfg.advanceCount)}" data-set="cfg:advanceCount">
                </label>
                <p class="pw-hint">填 0 = 不限，所有事件每轮都动。填 2 = 每轮只挑最该动的 2 条推进，其它留到下一轮。</p>
                <label class="pw-full">影响强度
                    <select data-set="cfg:impactMode">
                        <option value="off" ${cfg.impactMode === 'off' ? 'selected' : ''}>不强制（只当背景）</option>
                        <option value="normal" ${cfg.impactMode === 'normal' ? 'selected' : ''}>正常</option>
                        <option value="strong" ${cfg.impactMode === 'strong' ? 'selected' : ''}>强（高影响必须进主线）</option>
                    </select>
                </label>
                <label class="pw-full">只对事件生效的额外要求（可留空）
                    <textarea rows="3" data-set="cfg:eventGuide" placeholder="例如：多写生活细节，少写打斗；事件要带具体时刻和场所。">${esc(cfg.eventGuide)}</textarea>
                </label>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">🎭 防 OOC（角色态度别跑偏）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="ooc-guard" ${cfg.oocGuard !== false ? 'checked' : ''}>
                    <span>开启防 OOC</span>
                </label>
                <p class="pw-hint">开启后，角色态度必须从角色卡设定、正文里真实发生的事、上一轮的态度值推出来，不许每轮凭空发明。卡里写"暗恋／亲近"的角色，不会被写成戒备、狐疑、冰冷。</p>
                <label class="pw-full">冲突偏好
                    <select data-set="cfg:conflictBias">
                        <option value="balanced" ${cfg.conflictBias === 'balanced' ? 'selected' : ''}>生活为主（默认）</option>
                        <option value="dramatic" ${cfg.conflictBias === 'dramatic' ? 'selected' : ''}>允许更多冲突</option>
                        <option value="peaceful" ${cfg.conflictBias === 'peaceful' ? 'selected' : ''}>这一轮不制造新冲突</option>
                    </select>
                </label>
                <p class="pw-hint">"生活为主"不是没有冲突，是冲突必须有真实动机；日常起居、上班、赶集、修东西同样算合格事件。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">👤 角色写法（只管角色档案）</div>
                <div class="pw-grid2">
                    <label>每次最多更新几个角色<input type="number" min="0" max="24" value="${esc(cfg.npcUpdateCount)}" data-set="cfg:npcUpdateCount"></label>
                    <label>每个字段字数下限<input type="number" min="0" max="500" value="${esc(cfg.npcFieldMin)}" data-set="cfg:npcFieldMin"></label>
                    <label>每个字段字数上限<input type="number" min="10" max="2000" value="${esc(cfg.npcFieldMax)}" data-set="cfg:npcFieldMax"></label>
                </div>
                <p class="pw-hint">角色数填 0 = 不限。下限只管"想法／短期／长期／状态／健康／疲劳／地位／承诺／人情／秘密"这些要写内容的字段；态度词、情绪词、地名是标签，不受下限约束（硬凑字数会把「态度：亲近」写散）。写长了不会被截断，多几个字不用删。</p>
                <label class="pw-full">只对角色生效的额外要求（可留空）
                    <textarea rows="3" data-set="cfg:npcGuide" placeholder="例如：角色说话要符合身份；不要写空泛的心理描写。">${esc(cfg.npcGuide)}</textarea>
                </label>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">🧩 角色一致性（别写成不像人的样子）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="consistency" ${cfg.consistency !== false ? 'checked' : ''}>
                    <span>开启角色一致性</span>
                </label>
                <p class="pw-hint">开启后，写角色档案前必须先想清楚：这个人是谁（身份／年龄／职业／和你的关系）、他是什么性格、他手上正在做什么。想法要用第一人称、要和态度对得上、要跟刚发生的事挂钩，不许面无表情地跳回自己的日程。用词口吻也会按身份来选，但这一条权重低于前面的身份判断。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">📚 世界书（角色卡设定为主）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="worldbook" ${cfg.worldbook !== false ? 'checked' : ''}>
                    <span>读角色卡和全局选中的世界书</span>
                </label>
                <p class="pw-hint">开启后，推进时会问酒馆本身要一份「本轮命中的世界书条目」（角色卡绑定的 + 你在酒馆里全局勾选的那几本），按酒馆自己的绿灯判定，命中多少用多少，扩展这边不再限字数。不写只读、不改世界书、不触发世界书自己的事件。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">🧬 跟随当前预设（破限用这个，不再自己打码）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="breach" ${cfg.followPreset === true ? 'checked' : ''}>
                    <span>跟随当前预设</span>
                </label>
                <p class="pw-hint">开启后，我们发的请求会带上<b>你酒馆当前预设里</b>那几段「让人设说话」的内容（人设注入、示范对话），必要时再让模型把结果塞进工具参数。不再自己改字、不再打码、不再注音 —— 那些开关已经整页撤掉了。<b>关掉 = 我们只用自己的措辞。</b></p>
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="open-breach">⚙️ 打开预设设置</button>
                    <span class="pw-hint" style="margin:0;">${esc(presetSummary(cfg))}</span>
                </div>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">🧾 结构化输出（让 JSON 变成硬约束）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="json-schema" ${cfg.jsonSchema === true ? 'checked' : ''}>
                    <span>让模型按固定格式返回</span>
                </label>
                <p class="pw-hint">开启后，我们不再只是在提示词里"求你输出 JSON"，而是把格式本身作为参数交给接口（酒馆原生支持，会转成 OpenAI 的 response_format 或 Gemini 的 responseSchema）。这样模型少说一句废话、或者多包一层代码块，都不至于让我们解析失败。</p>
                <p class="pw-hint"><b>v0.5.5 起默认关。</b>原因：很多中转（尤其谷歌 PG 反代这类）根本不认 <code>response_format</code>，一上来就报 400 或者干脆把连接掐掉，我们只能退回纯文本再发一次 —— 白烧一次 token。而且它和「流式输出」互斥（两个参数同时出现时更容易被掐断），流式开着时我们会自动不带它。上游明确拒绝时仍会自动退回纯文本，不会因此失败。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">📡 流式输出（对付两分钟就断的中转）</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="stream" ${cfg.stream !== false ? 'checked' : ''}>
                    <span>边生成边接收</span>
                </label>
                <p class="pw-hint">默认开。有些中转（比如谷歌 PG 反代）对<b>非流式</b>请求有大约 120 秒的硬超时：全程没有一个字流过连接，两分钟一到就掐断，报 <code>Failed to fetch</code>，跟请求大小没关系。改成流式后对方每吐一个字都在喂那个空闲计时器，长回答就不会被腰斩。</p>
                <p class="pw-hint">关掉它会回到「一次收完整段」的老办法 —— 如果你发现自己填的接口不支持流式（报「接口声称是流式，但响应里没有可读的数据流」），就把它关掉。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">🔍 查看本轮看到了什么</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="input-peek" ${cfg.inputPeek === true ? 'checked' : ''}>
                    <span>记录每轮发出去的完整提示词</span>
                </label>
                <p class="pw-hint">默认关。打开后，总览页会多一个「🔍 本轮看到了什么」按钮，能看到这一轮到底发了多少字、分了几段、世界书占多少、哪几本世界书被翻了、每条命中多少。纯粹是给人看的，不改提示词、不发额外请求、不影响任何现有功能。</p>
                <p class="pw-hint"><b>为什么要单独开关：</b>开了之后每轮都要把十几万字的提示词多留一份在内存里直到下一轮。你不看的时候没必要付这个成本，所以关着的时候连存都不存（不是存了不显示）。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">事件／角色都适用</div>
                <label class="pw-full">给模型的额外要求（可留空）
                    <textarea rows="3" data-set="cfg:userGuide">${esc(cfg.userGuide)}</textarea>
                </label>
                <p class="pw-hint">上面两个框只影响事件或只影响角色；这个框两边都会生效。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">注入位置</div>
                <div class="pw-grid2">
                    <label>插到哪儿
                        <select data-set="cfg:injectPosition">
                            <option value="0" ${Number(cfg.injectPosition) === 0 ? 'selected' : ''}>末尾（对话最后）</option>
                            <option value="2" ${Number(cfg.injectPosition) === 2 ? 'selected' : ''}>开头（角色设定前）</option>
                        </select>
                    </label>
                    <label>深度
                        <input type="number" min="0" max="99" value="${esc(cfg.injectDepth)}" data-set="cfg:injectDepth">
                    </label>
                </div>
                <div class="pw-grid2">
                    <label>最多注入事件<input type="number" min="1" max="50" value="${esc(cfg.maxInjectModules)}" data-set="cfg:maxInjectModules"></label>
                    <label>高影响最多<input type="number" min="1" max="10" value="${esc(cfg.maxUrgentEvents)}" data-set="cfg:maxUrgentEvents"></label>
                </div>
                <p class="pw-hint">深度只对"插进聊天记录"的模式有用；末尾/开头模式忽略它。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">模型来源</div>
                <label class="pw-full">用哪个接口
                    <select data-set="cfg:apiType">
                        <option value="current" ${!custom ? 'selected' : ''}>跟随当前（酒馆正在用的模型）</option>
                        <option value="custom" ${custom ? 'selected' : ''}>单独填一个接口</option>
                    </select>
                </label>
                <div class="pw-grid2">
                    <label>输出预算（token，0=跟随预设）<input type="number" min="0" max="8000" value="${esc(cfg.responseLength)}" data-set="cfg:responseLength"></label>
                </div>
                ${custom ? `
                    <label class="pw-full">Base URL<input data-set="cfg:customApi.baseUrl" value="${esc(cfg.customApi.baseUrl)}" placeholder="https://api.example.com/v1"></label>
                    <label class="pw-full">API Key<input data-set="cfg:customApi.apiKey" value="${esc(cfg.customApi.apiKey)}" placeholder="sk-..."></label>
                    <label class="pw-full">模型名
                        <input data-set="cfg:customApi.model" value="${esc(cfg.customApi.model)}" placeholder="deepseek-v4.1-flash" list="pw-model-list">
                    </label>
                    <datalist id="pw-model-list">
                        ${(uiState.models || []).map(m => `<option value="${esc(m)}"></option>`).join('')}
                    </datalist>
                    ${(uiState.models || []).length ? `
                        <label class="pw-full">从拉到的列表里选
                            <select data-act="pick-model">
                                <option value="">— 选择一个模型 —</option>
                                ${(uiState.models || []).map(m => `<option value="${esc(m)}" ${esc(cfg.customApi.model) === esc(m) ? 'selected' : ''}>${esc(m)}</option>`).join('')}
                            </select>
                        </label>
                    ` : ''}
                    <div class="pw-row">
                        <button class="pw-btn pw-sm" data-act="fetch-models">🔄 拉取模型列表</button>
                        <button class="pw-btn pw-sm" data-act="test-api">📡 测试连通</button>
                    </div>
                    <p class="pw-hint" id="pw-api-status">${esc(uiState.apiStatus || '')}</p>
                    ${(uiState.models || []).length ? `<p class="pw-hint">已拉到 ${uiState.models.length} 个模型。在「模型名」框里点一下就能选。</p>` : ''}
                    <div class="pw-grid2">
                        <label>温度<input data-set="cfg:customApi.temperature" value="${esc(cfg.customApi.temperature)}" placeholder="0.7"></label>
                        <label>最大 token<input data-set="cfg:customApi.maxTokens" value="${esc(cfg.customApi.maxTokens)}" placeholder="2000"></label>
                    </div>
                    <p class="pw-hint">浏览器直连第三方接口时会受跨域限制：对方要允许跨域（返回 Access-Control-Allow-Origin），否则请填你自己能访问的地址。</p>
                ` : ''}
            </div>

            <div class="pw-card">
                <div class="pw-card-title">其他</div>
                <label class="pw-switch">
                    <input type="checkbox" data-act="graph-enable" ${cfg.graph.enabled ? 'checked' : ''}>
                    <span>启用 3D 世界图</span>
                </label>
                <div class="pw-grid2">
                    <label>读最近几轮正文<input type="number" min="0" max="200" value="${esc(cfg.chatHistoryTurns)}" data-set="cfg:chatHistoryTurns"></label>
                    <label>单条最多读多少字<input type="number" min="0" max="200000" step="100" value="${esc(cfg.chatMessageMax)}" data-set="cfg:chatMessageMax"></label>
                </div>
                <p class="pw-hint">1 轮 = 你一句 + 角色一句。填 10 就是读最近 10 个来回；填 0 = 从开头读到现在（很费 token，慎用）。这个轮数同时决定「最近发生了什么」和抽取世界观时间用多少正文。</p>
                <p class="pw-hint"><b>单条最多读多少字</b>：一条正文超过这个长度就只取开头。填 <b>0 = 有多少读多少</b>。总字数不用另外设 —— 「读几轮」× 这个数天然就有上限（v0.5.7 之前这里写死 320 字，所以读 5 轮和读 50 轮字数差不多）。</p>
            </div>
        `;
    }

    /* 事件详情二级页：只显示这一个事件的全部字段，关掉就回事件列表。
     * 用户原话：「我点击事件，就可以进入事件的详情，只显示这一个事件，关掉这个次级页面就回主页面」。
     * 注意这是覆盖式的二级页，不是新增页签 —— 关掉要回到"事件"页签，而不是总览。 */
    function tabEventDetail(s) {
        const all = s.data.modules || [];
        const m = all.find(x => String(x.id) === String(uiState.detailId));
        if (!m) {
            // 事件被删掉了／被收尾了，别把用户卡在空白页
            return `
                <div class="pw-card">
                    <p class="pw-hint">这条事件已经不在了（可能被移除或已收尾）。</p>
                    <div class="pw-row"><button class="pw-btn pw-sm" data-act="close-detail">← 回到事件列表</button></div>
                </div>
            `;
        }
        const lvl = effectiveImpact(m);
        const when = String(m.occurredAt || '').trim();
        const where = String(m.currentLocation || '').trim();
        const kv = (k, v) => (v ? `<div class="pw-kv"><b>${k}</b><span>${esc(v)}</span></div>` : '');
        const list = (k, arr) => {
            const vals = Array.isArray(arr) ? arr.filter(Boolean) : [];
            if (!vals.length) return '';
            return `<div class="pw-kv"><b>${k}</b><span>${esc(vals.join('、'))}</span></div>`;
        };
        return `
            <div class="pw-card pw-detailpage">
                <div class="pw-row pw-detailbar">
                    <button class="pw-btn pw-sm" data-act="close-detail">← 回到事件列表</button>
                    ${all.length > 1 ? '<span class="pw-hint">点左上角返回，不会丢掉这一页</span>' : ''}
                </div>
                <div class="pw-mod-head">
                    <span class="pw-chip ${IMPACT_CLASS[lvl] || ''}">${IMPACT_TEXT[lvl] || '无'}</span>
                    <b>${esc(m.title || '（无标题）')}</b>
                </div>
                <div class="pw-kv"><b>类型</b><span>${esc(m.type || '—')}${m.id ? `｜id ${esc(m.id)}` : ''}</span></div>
                ${kv('视角', m.perspective)}
                ${kv('发生时间', when)}
                ${kv('地点', where)}
                ${m.progressEnabled || m.progress ? `<div class="pw-progress"><i style="width:${Math.max(0, Math.min(100, Number(m.progress) || 0))}%"></i></div>` : ''}
                ${m.progressEnabled || m.progress ? `<div class="pw-kv"><b>进度</b><span>${esc(m.progress)}%${m.progressNote ? `｜${esc(m.progressNote)}` : ''}</span></div>` : ''}
                ${m.detail ? `<p class="pw-detail pw-detail-full">${esc(m.detail)}</p>` : ''}
                ${kv('当前局面', m.currentState)}
                ${kv('与用户角色的关系', m.independence)}
                ${kv('下一步倾向', m.nextTendency)}
                ${kv('风险等级', m.dangerLevel)}
                ${kv('还能持续', m.remainingTurns ? `${m.remainingTurns} 轮` : '')}
                ${kv('推动者的目标', m.sourceGoal)}
                ${kv('他在乎什么', m.sourceStake)}
                ${kv('为什么现在动手', m.initiativeReason)}
                ${list('关联角色', m.linkedNpcIds)}
                ${list('发起角色', m.initiatorNpcIds)}
                <div class="pw-row">
                    <button class="pw-btn pw-sm" data-act="single" data-id="${esc(m.id)}">推进这条</button>
                    <button class="pw-btn pw-sm pw-danger" data-act="del-module" data-id="${esc(m.id)}">移除</button>
                </div>
            </div>
        `;
    }

    /* ------------------------------------------------- 本轮看到了什么（只读） */

    /**
     * 把上一次真正发出去的提示词原样摊开给人看。
     * 数据来源只有一个：actions.lastInput() —— 推进时顺手拷的那一份。
     * 这一页不重新拼提示词、不读世界书、不发请求，所以「看一眼」不会改变任何行为。
     */
    function tabInputPeek(s) {
        const cfg = s.cfg || {};
        const snap = actions.lastInput?.();
        if (!snap) {
            const why = cfg.inputPeek === true
                ? '还没有推进过，所以没有可看的内容。点一次「推进世界」，这里就会留下这一轮实际发出去的提示词。'
                : '这一页现在是关着的。到 ⚙️ 设置里打开「🔍 查看本轮看到了什么」，之后每推进一步就会留一份。';
            return `
                <div class="pw-card pw-detailpage">
                    <div class="pw-row pw-detailbar">
                        <button class="pw-btn pw-sm" data-act="close-input">← 返回</button>
                    </div>
                    <p class="pw-hint">${esc(why)}</p>
                    <p class="pw-hint">这一页只看不改：不会重新拼提示词，也不会发请求。</p>
                </div>
            `;
        }
        const sys = String(snap.systemPrompt || '');
        const usr = String(snap.prompt || '');
        const wb = String(snap.worldbook || '');
        const total = sys.length + usr.length;

        /* 按【…】标题把正文切成段，量出每段多少字 —— 用户真正想知道的是"谁占了多少"，
         * 而不是"总共多少"。世界书和正文历史谁是大头，一眼就看得出来。 */
        const segs = [];
        const marks = [...usr.matchAll(/^【[^】\n]+】/gm)];
        for (let i = 0; i < marks.length; i++) {
            const start = marks[i].index;
            const end = i + 1 < marks.length ? marks[i + 1].index : usr.length;
            const head = marks[i][0];
            segs.push({ title: head, len: end - start });
        }
        const before = marks.length ? marks[0].index : usr.length;
        if (before > 0) segs.unshift({ title: '（开头）', len: before });

        const pct = n => (total ? ((n / total) * 100).toFixed(1) : '0.0');
        const bar = n => {
            const w = total ? Math.min(100, (n / total) * 100) : 0;
            return `<div class="pw-progress"><i style="width:${w.toFixed(1)}%"></i></div>`;
        };

        const diag = snap.worldbookDiag;
        const books = Array.isArray(diag?.books) ? diag.books : [];

        return `
            <div class="pw-card pw-detailpage">
                <div class="pw-row pw-detailbar">
                    <button class="pw-btn pw-sm" data-act="close-input">← 返回</button>
                    <span class="pw-hint">只看不改：不会重新拼提示词，也不会发请求</span>
                </div>

                <div class="pw-kv"><b>这次是什么时候发的</b><span>${esc(fmtTime(snap.at))}｜${esc(snap.label || '推进世界')}${snap.singleId ? `｜单条 ${esc(snap.singleId)}` : ''}</span></div>
                <div class="pw-kv"><b>总共发出去</b><span>${total.toLocaleString()} 字（系统 ${sys.length.toLocaleString()} ＋ 正文 ${usr.length.toLocaleString()}）</span></div>
                <div class="pw-kv"><b>设置的是读几轮</b><span>${esc(snap.chatTurns)} 轮｜聊天共 ${esc(snap.chatTotal)} 条消息</span></div>

                <p class="pw-hint">下面每段占多少字，是这一轮真实发出去的比例。某一段特别大，就说明它把别的挤掉了。</p>
                ${segs.map(g => `
                    <div class="pw-kv"><b>${esc(g.title)}</b><span>${g.len.toLocaleString()} 字｜${pct(g.len)}%</span></div>
                    ${bar(g.len)}
                `).join('')}

                ${wb ? `
                    <p class="pw-hint">世界书本身 ${wb.length.toLocaleString()} 字（占 ${pct(wb.length)}%）。</p>
                ` : ''}
                ${books.length ? `
                    <div class="pw-kv"><b>翻过的世界书</b><span>${books.length} 本</span></div>
                    ${books.map(b => `<div class="pw-kv"><b>${esc(b.book || '—')}</b><span>${esc(b.from || '')}｜${esc(b.total)} 条里用了 ${esc(b.hit)} 条</span></div>`).join('')}
                ` : ''}

                <details class="pw-fold">
                    <summary>正文那部分（${usr.length.toLocaleString()} 字）</summary>
                    <pre class="pw-preview">${esc(usr)}</pre>
                </details>
                <details class="pw-fold">
                    <summary>系统提示那部分（${sys.length.toLocaleString()} 字）</summary>
                    <pre class="pw-preview">${esc(sys)}</pre>
                </details>
            </div>
        `;
    }

    // 破限页里"当前生效什么"的一句话摘要，给设置页那张卡显示。
    /** 一排小按钮（双马尾那种分段选择器）。val 一律走字符串，布尔用 'true'/'false'。 */
    function segGroup(key, cur, opts, act = 'set-cfg') {
        const now = String(cur);
        return `<div class="pw-seg">${opts.map(([val, label]) => {
            const v = String(val);
            return `<button type="button" class="pw-segbtn${v === now ? ' pw-on' : ''}" data-act="${esc(act)}" data-key="${esc(key)}" data-val="${esc(v)}">${esc(label)}</button>`;
        }).join('')}</div>`;
    }

    /** 一行设置：左边标题与说明，右边控件。对应双马尾那种 2.x 行。 */
    function setRow(no, title, sub, control) {
        return `
            <div class="pw-setrow">
                <div class="pw-setrow-t">
                    <b>${no ? `<i>${esc(no)}</i>` : ''}${esc(title)}</b>
                    ${sub ? `<span>${sub}</span>` : ''}
                </div>
                ${control}
            </div>`;
    }

    // 设置页那张卡上的「当前生效什么」。
    function presetSummary(cfg) {
        if (cfg.followPreset !== true) return '当前：没开，只用自己的措辞';
        const bits = [];
        if (cfg.presetPersona !== false) bits.push('人设段');
        if (cfg.presetTurns !== false) bits.push('示范对话');
        if (cfg.useToolOutput !== false) bits.push('工具提交');
        if (cfg.outputEncode === true) bits.push('输出编码');
        if (!bits.length) return '当前：开了但五项全关，等于没开';
        return `当前：${bits.join('｜')}`;
    }

    /** 破限页里「挑到了什么」的实况：读不到预设也要如实说，不能装作生效了。 */
    function presetProbe() {
        try {
            const ctx = window.SillyTavern?.getContext?.();
            if (!ctx) return { ok: false, error: '拿不到酒馆上下文（可能还没进聊天）' };
            const d = describePreset(ctx);
            return { ok: true, ...d };
        } catch (e) {
            return { ok: false, error: String(e?.message || e) };
        }
    }

    const KIND_TEXT = { persona: '人设/身份', turns: '上下文构造', permit: '免责/许可' };

    /**
     * 「跟随当前预设」设置页（v0.9.0）。
     *
     * 用户 m10203 明确要求：旧的破限页（思考等级/原生思考/塞垃圾/防路由/破甲/
     * 输入转义/输出小修）整套撤掉，用「读我当前预设」这一个思路替代。
     * 所以这一页只有五项 + 一张实况卡 —— 不再有打码、注音、破甲、塞垃圾。
     *
     * 每一项都独立开关、默认值是「打开总开关就能用」，不用逐项去点。
     */
    function tabBreach(s) {
        const cfg = s.cfg;
        const on = cfg.followPreset === true;
        const probe = presetProbe();
        const thinkLevel = cfg.thinkLevel || 'low';
        const nativeThinking = cfg.nativeThinking || 'forbid';

        let probeHtml;
        if (!probe.ok) {
            probeHtml = `<p class="pw-error">读预设失败：${esc(probe.error)}</p>`;
        } else if (!probe.total) {
            probeHtml = '<p class="pw-error">当前预设里一条提示词都没有。可能没选中预设，或者选的是个空预设。</p>';
        } else if (!probe.segments || !probe.segments.length) {
            probeHtml = `<p class="pw-hint">当前预设共 ${esc(probe.total)} 条提示词，但没挑到「人设 / 上下文构造 / 免责许可」这三类 —— 常见于纯文风预设。这种情况下打开总开关也改变不了什么，仍然是我们自己的措辞。</p>`;
        } else {
            probeHtml = `
                <ul class="pw-plain">
                    ${probe.segments.map(p => `<li><b>${esc(KIND_TEXT[p.kind] || p.kind)}</b>：${esc(p.name)}（${esc(p.chars)} 字）</li>`).join('')}
                </ul>
                <p class="pw-hint">示范对话拆出 ${esc(probe.turns)} 轮。这些是<b>原样</b>从当前预设读来的，你在酒馆里改了预设，这里跟着变。</p>`;
        }

        return `
            <div class="pw-detailbar">
                <button class="pw-btn pw-sm" data-act="close-breach">← 回到设置</button>
                <span class="pw-hint">总开关关着时，下面的勾选一律不生效。</span>
            </div>
            ${on ? '' : '<div class="pw-card"><p class="pw-error">总开关是关的。要生效请先回设置页把「跟随当前预设」打开。</p></div>'}

            <div class="pw-card">
                <div class="pw-card-title">跟随当前预设</div>
                ${setRow('2.1', '总开关',
                    '把当前预设里那几段原样带进请求。关掉 = 只用自己的措辞。',
                    segGroup('followPreset', on, [[false, '关'], [true, '开']]))}
                ${setRow('2.2', '人设/身份段',
                    '预设里「人设注入」这类段落，原样放在 system 最前面。拒答通常就死在这一层。',
                    segGroup('presetPersona', cfg.presetPersona !== false, [[false, '关'], [true, '开']]))}
                ${setRow('2.3', '示范对话',
                    '预设里 <code>|角色| 台词</code> 这种逐行对话，拆成真消息塞进对话历史（最多留末尾 6 轮）。',
                    segGroup('presetTurns', cfg.presetTurns !== false, [[false, '关'], [true, '开']]))}
                ${setRow('2.4', '工具强塞',
                    '让模型把结果塞进 submit_world 工具的参数里，不直接回聊天文本。你预设里那条「防截断2.0」就是这个思路。上游不认工具会自动退回纯文本重发一次。',
                    segGroup('useToolOutput', cfg.useToolOutput !== false, [[false, '关'], [true, '开']]))}
                ${setRow('2.5', '输出侧编码',
                    '让模型把正文写成 \\uXXXX 码点，回来由我们还原成正常字。你预设里那条「防截断」1.0 是这个。',
                    segGroup('outputEncode', cfg.outputEncode === true, [[false, '关'], [true, '开']]))}
                <p class="pw-hint">这五项都不改角色卡、不改正文、不改你已经写好的东西，只管我们自己发出去的那一次请求。</p>
            </div>

            <div class="pw-card">
                <div class="pw-card-title">实况：从当前预设里挑到了什么</div>
                ${probeHtml}
            </div>

            <div class="pw-card">
                <div class="pw-card-title">思考与解析（跟破限无关，省钱用）</div>
                ${setRow('3.1', '思考等级',
                    '只对「自定义接口」生效。低一点能省 token，正文也更不容易被思考吃掉。',
                    `<select data-set="cfg:thinkLevel" class="pw-mini-select">
                        <option value="low" ${thinkLevel === 'low' ? 'selected' : ''}>low（默认）</option>
                        <option value="medium" ${thinkLevel === 'medium' ? 'selected' : ''}>medium</option>
                        <option value="high" ${thinkLevel === 'high' ? 'selected' : ''}>high</option>
                        <option value="auto" ${thinkLevel === 'auto' ? 'selected' : ''}>跟随上游</option>
                        <option value="off" ${thinkLevel === 'off' ? 'selected' : ''}>关掉思考</option>
                    </select>`)}
                ${setRow('3.2', '原生思考',
                    '禁 = 把 thinking 那些字段整段删掉，再补一句「不要花思考预算」。',
                    segGroup('nativeThinking', nativeThinking, [['follow', '跟随'], ['allow', '允许'], ['forbid', '禁止']]))}
                ${setRow('3.3', '输出侧小修',
                    '有的上游吞掉开头的 &lt;think&gt; 只回 &lt;/think&gt;，导致 JSON 前面多一段解析失败。开启后补一个开头标签再解析。',
                    segGroup('breachThinkRepair', cfg.breachThinkRepair !== false, [[false, '关'], [true, '开']]))}
            </div>
        `;
    }
    const RENDERERS = {
        ov: tabOverview, ev: tabEvents, npc: tabNpcs,
        th: tabThink, dice: tabDice, graph: tabGraph, cfg: tabConfig,
    };

    function render() {
        const s = getState();
        if (uiState.open) {
            // 事件详情是"事件"页签里的二级页：靠 detailId 切换，页签本身不变
            const inDetail = uiState.tab === 'ev' && !!uiState.detailId;
            // 破限设置是"设置"页签里的二级页，同样靠一个标记切换
            const inBreach = uiState.tab === 'cfg' && uiState.breachPage === true;
            bodyEl.innerHTML = uiState.showInput
                ? tabInputPeek(s)
                : (inDetail
                    ? tabEventDetail(s)
                    : (inBreach
                        ? tabBreach(s)
                        : (RENDERERS[uiState.tab] || tabOverview)(s)));
            for (const btn of railEl.querySelectorAll('.pw-rail-btn')) {
                btn.classList.toggle('pw-on', btn.dataset.tab === uiState.tab);
            }
            footEl.textContent = s.busy
                ? '正在推进世界…'
                : `${s.cfg.enabled ? '已启用' : '未启用'}｜轮次 ${s.data.turn}｜事件 ${(s.data.modules || []).length}`;
            busyEl.classList.toggle('pw-on', !!s.busy);
            busyEl.title = s.busy ? '正在推进' : '空闲';
            syncToast(s);
            // 二级页盖在主页面上面时，主页面那张画布已经不在 DOM 里了，别再往上挂
            if (!uiState.showInput && !inDetail && !inBreach && uiState.tab === 'graph') mountGraph(s);
        }
        launcher.classList.toggle('pw-alert', !!s.lastError);
        // 推进中给悬浮球加个转圈提示，面板收起着也能知道它在跑
        launcher.classList.toggle('pw-busy', !!s.busy);
    }

    /* --------------------------------------------------------- 世界图 */

    function mountGraph(s) {
        const canvas = bodyEl.querySelector('#pw-graph-canvas');
        if (!canvas) {
            uiState.graph?.destroy();
            uiState.graph = null;
            uiState.graphCanvas = null;
            return;
        }
        // render() 每次都重建 bodyEl.innerHTML，旧 canvas 已经脱离 DOM 了。
        // 世界图对象如果还留着，它绑的是那张废画布，refresh() 会画到看不见的地方 ——
        // 表现就是"关掉再打开，怎么推进都是一片空白"。所以必须比对元素引用。
        if (uiState.graph && uiState.graphCanvas === canvas) {
            uiState.graph.resize();
            uiState.graph.refresh();
            return;
        }
        uiState.graph?.destroy();
        uiState.graph = null;
        uiState.graphCanvas = null;
        uiState.graph = createWorldGraph(canvas, {
            getData: () => {
                const cur = getState();
                return {
                    modules: cur.data.modules || [],
                    npcs: cur.data.npcs || [],
                    relations: cur.data.npcRelations || [],
                };
            },
            onSelect: node => {
                const box = bodyEl.querySelector('#pw-graph-detail');
                if (!box) return;
                const cur = getState();
                if (node.kind === 'module') {
                    const m = (cur.data.modules || []).find(x => String(x.id) === node.id);
                    box.innerHTML = m ? `
                        <div class="pw-mod-head"><span class="pw-chip ${IMPACT_CLASS[effectiveImpact(m)] || ''}">${IMPACT_TEXT[effectiveImpact(m)] || '无'}</span><b>${esc(m.title)}</b></div>
                        <p class="pw-detail">${esc(m.detail || '—')}</p>
                        <div class="pw-row"><button class="pw-btn pw-sm" data-act="single" data-id="${esc(m.id)}">推进这条</button></div>
                    ` : '<p class="pw-hint">这条事件已经不在了。</p>';
                } else {
                    const name = node.id.replace(/^npc:/, '');
                    const n = (cur.data.npcs || []).find(x => String(x.name) === name);
                    box.innerHTML = n ? `
                        <div class="pw-mod-head"><b>${esc(n.name)}</b></div>
                        <div class="pw-kv"><b>想法</b><span>${esc(clip(n.currentThought, 200) || '—')}</span></div>
                        <div class="pw-kv"><b>短期目标</b><span>${esc(clip(n.shortTermGoal, 200) || '—')}</span></div>
                    ` : '<p class="pw-hint">这个角色已经不在了。</p>';
                }
            },
        });
        uiState.graphCanvas = canvas;
        uiState.graph.start();
    }

    /* ----------------------------------------------------------- 动作 */

    async function handleAction(act, el) {
        const s = getState();
        switch (act) {
            case 'pick-model': {
                const v = String(el.value || '').trim();
                if (!v) return;
                const clone = JSON.parse(JSON.stringify(s.cfg));
                clone.customApi = { ...clone.customApi, model: v };
                actions.setConfig(clone);
                render();
                return;
            }
            case 'tab':
                uiState.tab = el.dataset.tab;
                // 切页签就把详情状态清掉，免得下次点回"事件"还停在旧事件的详情页
                uiState.detailId = '';
                uiState.breachPage = false;
                uiState.showInput = false;
                if (uiState.tab !== 'graph') {
                    uiState.graph?.stop();
                }
                render();
                return;
            case 'open-module':
                // 覆盖式二级页：只换 body 的内容，页签仍是"事件"
                uiState.tab = 'ev';
                uiState.detailId = String(el.dataset.id || el.dataset.node || '');
                uiState.breachPage = false;
                uiState.showInput = false;
                uiState.graph?.stop();
                render();
                return;
            case 'close-detail':
                uiState.detailId = '';
                render();
                return;
            case 'open-breach':
                // 破限设置也是覆盖式二级页：页签仍是"设置"
                uiState.tab = 'cfg';
                uiState.breachPage = true;
                uiState.detailId = '';
                uiState.showInput = false;
                uiState.graph?.stop();
                render();
                return;
            case 'close-breach':
                uiState.breachPage = false;
                render();
                return;
            case 'close':
                close();
                return;
            case 'fullscreen':
                toggleFullscreen();
                return;
            case 'toggle-enable': {
                const on = el.checked;
                actions.setConfig({ enabled: on });
                // 关掉时把排队中的自动推进定时器一起清掉，
                // 否则关掉后 1.2 秒还有一个 timer 会醒来（虽然会被 runGeneration 的守卫拦住，
                // 但用户看到控制台/网络面板有动静会以为还在偷偷用 API）。
                if (!on) actions.stopTimers?.();
                actions.persist();
                return;
            }
            case 'toast-dismiss': {
                // 只是收起这一轮的提示，不影响推进本身
                uiState.toastDismissed = true;
                setToast('');
                return;
            }
            case 'run': {
                // 新的一轮推进，把上一轮点过 ✕ 的状态清掉
                uiState.toastDismissed = false;
                uiState.toastLabel = '正在推进世界…';
                const res = await actions.advance({ slots: null });
                if (!res.ok) uiState.preview = '';
                render();
                return;
            }
            case 'single': {
                uiState.toastLabel = '正在推进这一条…';
                actions.advanceSingle?.(el.dataset.id);
                return;
            }
            case 'fetch-models': {
                uiState.apiStatus = '正在拉取模型列表…';
                render();
                try {
                    uiState.models = await fetchModels(s.cfg);
                    uiState.apiStatus = `拉到了 ${uiState.models.length} 个模型。`;
                } catch (e) {
                    uiState.models = [];
                    uiState.apiStatus = `拉取失败：${e?.message || e}`;
                }
                render();
                return;
            }
            case 'test-api': {
                uiState.apiStatus = '正在测试…';
                render();
                try {
                    const res = await testCustomApi(s.cfg);
                    uiState.apiStatus = `通了（${res.elapsedMs}ms）：${res.text}`;
                } catch (e) {
                    uiState.apiStatus = `失败：${e?.message || e}`;
                }
                render();
                return;
            }
            case 'roll': {
                actions.roll();
                render();
                return;
            }
            case 'preview': {
                uiState.preview = uiState.preview ? '' : actions.injectPreview();
                render();
                return;
            }
            case 'show-input': {
                // 纯只读：只切一个页面开关，不碰数据、不碰网络
                uiState.showInput = true;
                render();
                return;
            }
            case 'close-input': {
                uiState.showInput = false;
                render();
                return;
            }
            case 'check-update': {
                if (uiState.update.busy) return;
                uiState.update = { ...uiState.update, state: 'checking', busy: true };
                render();
                const ctx = window.SillyTavern?.getContext?.();
                const r = await checkUpdate(ctx);
                uiState.update = { ...uiState.update, busy: false, ...r };
                render();
                return;
            }
            case 'do-update': {
                if (uiState.update.busy) return;
                uiState.update = { ...uiState.update, busy: true, message: '' };
                render();
                const ctx = window.SillyTavern?.getContext?.();
                const r = await runUpdate(ctx);
                if (r.ok) {
                    // 拉完必须刷页面才生效，这点照实说，不要假装已经用上新版
                    uiState.update = {
                        ...uiState.update, busy: false, state: 'latest',
                        commit: r.commit || uiState.update.commit,
                        message: r.already ? '' : `已拉到 ${r.commit || '最新'}，刷新页面后生效`,
                    };
                    const ver = await localVersion();
                    uiState.update.local = ver || uiState.update.local;
                } else {
                    uiState.update = { ...uiState.update, busy: false, state: 'error', message: r.message || '更新失败' };
                }
                render();
                return;
            }
            case 'restore': {
                if (!actions.restore()) uiState.preview = '';
                render();
                return;
            }
            case 'clear': {
                if (window.confirm('清空当前聊天的平行世界数据？这一步不能撤销（除了回滚快照）。')) {
                    actions.clear();
                }
                return;
            }
            case 'del-module': {
                s.data.modules = (s.data.modules || []).filter(m => String(m.id) !== el.dataset.id);
                s.data.inject.moduleSummaries = (s.data.inject.moduleSummaries || []).filter(m => String(m.id) !== el.dataset.id);
                // 删掉的正好是正在看的那条详情 → 退回列表，别留在空白页
                if (String(uiState.detailId) === String(el.dataset.id)) uiState.detailId = '';
                actions.persist();
                uiState.graph?.refresh();
                render();
                return;
            }
            case 'del-npc': {
                s.data.npcs = (s.data.npcs || []).filter(n => String(n.name) !== el.dataset.name);
                actions.persist();
                uiState.graph?.refresh();
                render();
                return;
            }
            case 'add-module': {
                const title = bodyEl.querySelector('[data-form="new-title"]')?.value?.trim();
                if (!title) {
                    window.alert('至少写个标题。');
                    return;
                }
                const detail = bodyEl.querySelector('[data-form="new-detail"]')?.value?.trim() || '';
                const type = bodyEl.querySelector('[data-form="new-type"]')?.value || 'event';
                const impact = bodyEl.querySelector('[data-form="new-impact"]')?.value || 'low';
                const turns = Number(bodyEl.querySelector('[data-form="new-turns"]')?.value) || 3;
                const when = bodyEl.querySelector('[data-form="new-time"]')?.value?.trim() || '';
                const where = bodyEl.querySelector('[data-form="new-location"]')?.value?.trim() || '';
                s.data.modules = s.data.modules || [];
                s.data.modules.push({
                    id: `manual_${Date.now().toString(36)}`,
                    type, title, detail: detail || title,
                    perspective: '', independence: '',
                    occurredAt: when,
                    impactLevel: impact,
                    progressEnabled: false, progress: 0, progressNote: '',
                    currentLocation: where, currentState: detail || title, nextTendency: '',
                    dangerLevel: 'none', linkedNpcIds: [], initiatorNpcIds: [],
                    sourceGoal: '', sourceStake: '', initiativeReason: '',
                    parentEvent: '', creationReason: '用户手动添加',
                    remainingTurns: turns, lifecycleState: 'ready', createdAtTurn: s.data.turn,
                });
                actions.persist();
                uiState.graph?.refresh();
                render();
                return;
            }
            case 'think-enable': {
                actions.setConfig({ think: { ...s.cfg.think, enabled: el.checked } });
                render();
                return;
            }
            case 'think-toggle': {
                think.toggleModule(s.cfg, el.dataset.id, el.checked);
                actions.setConfig({});
                return;
            }
            case 'think-up':
                think.moveModule(s.cfg, el.dataset.id, -1);
                actions.setConfig({});
                render();
                return;
            case 'think-down':
                think.moveModule(s.cfg, el.dataset.id, 1);
                actions.setConfig({});
                render();
                return;
            case 'think-del':
                think.removeModule(s.cfg, el.dataset.id);
                actions.setConfig({});
                render();
                return;
            case 'think-add':
                think.addModule(s.cfg, { name: '新模块', content: '在这里写要求…' });
                actions.setConfig({});
                render();
                return;
            case 'think-reset':
                think.resetModules(s.cfg);
                actions.setConfig({});
                render();
                return;
            case 'dice-enable':
                actions.setConfig({ dice: { ...s.cfg.dice, enabled: el.checked } });
                render();
                return;
            case 'graph-enable':
                actions.setConfig({ graph: { enabled: el.checked === undefined ? !s.cfg.graph.enabled : el.checked } });
                render();
                return;
            case 'ooc-guard':
                actions.setConfig({ oocGuard: el.checked !== false });
                render();
                return;
            case 'consistency':
                actions.setConfig({ consistency: el.checked !== false });
                render();
                return;
            case 'pace-guard':
                // v0.9.4：关掉就完全不记账、不降级（回到 0.9.3 的行为）
                actions.setConfig({ paceGuard: el.checked !== false });
                render();
                return;
            case 'worldbook':
                actions.setConfig({ worldbook: el.checked !== false });
                render();
                return;
            case 'breach':
                // v0.9.0：这个开关现在的名字是「跟随当前预设」，键名沿用 breach
                // 是为了让老配置里的 breach 值不会突然变成 undefined。
                actions.setConfig({ followPreset: el.checked !== false });
                render();
                return;
            case 'set-cfg': {
                // 分段按钮统一出口：data-key 是配置键，data-val 是值（'true'/'false' 还原成布尔）
                const key = el.dataset.key;
                if (!key) return;
                const raw = el.dataset.val;
                const val = raw === 'true' ? true : (raw === 'false' ? false : raw);
                actions.setConfig({ [key]: val });
                render();
                return;
            }
            case 'json-schema':
                actions.setConfig({ jsonSchema: el.checked !== false });
                render();
                return;
            case 'stream':
                actions.setConfig({ stream: el.checked !== false });
                render();
                return;
            case 'input-peek': {
                const on = el.checked === true;
                actions.setConfig({ inputPeek: on });
                // 关掉时立刻把已经存的那份扔掉。留着的话，用户关了开关
                // 还能点进「本轮看到了什么」看到上一轮的内容 —— 与「关闭就失效」不符。
                if (!on) actions.dropInputPeek?.();
                render();
                return;
            }
            default:
                render();
        }
    }

    panel.addEventListener('click', e => {
        const el = e.target.closest('[data-act]');
        if (!el) return;
        // 下拉框不能在 click 里处理，两个原因：
        // ① 点开原生选择器的那一刻 value 还是旧值，拿到的是上一次的选择；
        // ② click 里 render() 会把正在展开的 <select> 整个重建，原生选择器当场失效。
        // 用户实测现象：「选了一次之后就再也选不动，得先把模型名手动删掉」。
        if (el.tagName === 'SELECT') return;
        handleAction(el.dataset.act, el);
    });

    panel.addEventListener('change', e => {
        const el = e.target.closest('[data-set]');
        if (el) {
            // 文字类字段连 change 也不重绘：多数手机浏览器在输入法提交那次
            // 也会补一个 change，这时候光标还在框里，重绘就把输入法打断了。
            // 数字与下拉照旧重绘 —— 它们改完要让提示文字跟着更新。
            const isText = el.tagName === 'TEXTAREA'
                || (el.tagName === 'INPUT' && !['number', 'checkbox', 'radio', 'range'].includes(el.type || 'text'));
            applyField(el.dataset.set, el.value, { silent: isText });
            return;
        }
        // <select> 取值只认 change：这时候 value 才是用户真正选中的那个。
        if (e.target.dataset?.act === 'pick-model') {
            handleAction('pick-model', e.target);
            return;
        }
        if (e.target.dataset?.act === 'toggle-enable') {
            handleAction('toggle-enable', e.target).then(() => render());
        }
    });

    panel.addEventListener('input', e => {
        const el = e.target.closest('textarea[data-set], input[data-set]');
        if (!el) return;
        if (el.tagName === 'TEXTAREA') applyField(el.dataset.set, el.value, { silent: true });
    });

    function applyField(path, value, opts = {}) {
        const s = getState();
        if (path.startsWith('think:')) {
            const id = path.slice(6);
            think.setModuleContent(s.cfg, id, { content: value });
            // silent 只控制"要不要重绘"，存盘照做 —— 否则边打边丢字。
            actions.setConfig({}, { silent: !!opts.silent });
            return;
        }
        if (!path.startsWith('cfg:')) return;
        const keys = path.slice(4).split('.');
        const clone = JSON.parse(JSON.stringify(s.cfg));
        let target = clone;
        for (let i = 0; i < keys.length - 1; i++) {
            if (!target[keys[i]] || typeof target[keys[i]] !== 'object') target[keys[i]] = {};
            target = target[keys[i]];
        }
        const last = keys[keys.length - 1];
        const numeric = ['autoInterval', 'moduleCount', 'advanceCount', 'eventWordMin', 'eventWordMax', 'npcUpdateCount', 'npcFieldMin', 'npcFieldMax', 'maxInjectModules', 'maxUrgentEvents', 'injectDepth', 'chatHistoryTurns', 'chatMessageMax', 'responseLength', 'intervalMin', 'intervalMax', 'breachPaddingChars'];
        if (numeric.includes(last)) target[last] = Number(value);
        else if (last === 'injectPosition') target[last] = Number(value);
        else target[last] = value;
        // silent:true 时不重绘。文本框边打边重绘会把正在输入的 <textarea> 整个换掉，
        // 光标和焦点一起丢，表现就是"打一个字输入框就消失"。
        actions.setConfig(clone, { silent: !!opts.silent });
    }

    function onLauncher() {
        markTipSeen(launcher);
        if (uiState.open) close();
        else open();
    }

    function open() {
        uiState.open = true;
        panel.classList.remove('pw-hidden');
        restoreGeometry();
        render();
        // 面板开着时球变成「收起」，并在悬浮球上给个视觉提示
        launcher.classList.add('pw-open');
        launcher.querySelector('em').textContent = '收起';
    }

    function close() {
        // 先记几何再藏起来：藏了之后量到的尺寸全是 0
        saveGeometry();
        uiState.open = false;
        panel.classList.add('pw-hidden');
        uiState.graph?.stop();
        launcher.classList.remove('pw-open');
        launcher.querySelector('em').textContent = '平行世界';
    }

    /** 全屏：占满可视区；再点一次还原成原来的悬浮尺寸。 */
    function toggleFullscreen() {
        if (!panel.classList.contains('pw-fullscreen')) {
            // 进全屏前先把当前几何记下来，还原时用
            saveGeometry();
            panel.classList.add('pw-fullscreen');
        } else {
            panel.classList.remove('pw-fullscreen');
            for (const key of ['left', 'top', 'width', 'height']) {
                panel.style[key] = '';
            }
            restoreGeometry();
        }
        // 世界图画布尺寸跟着容器变，切完要重算一次
        setTimeout(() => uiState.graph?.resize(), 60);
        render();
    }

    makeLauncherDraggable(launcher, onLauncher);
    mountMenuEntry(onLauncher);
    // 菜单可能比扩展晚渲染，隔一会儿再补一次；找不到就算了。
    setTimeout(() => mountMenuEntry(onLauncher), 1500);

    // 转屏 / 软键盘弹出都会改视口高度。因为定位是用 top 的像素值算的，
    // 不重算就会留在旧位置甚至跑出屏幕。
    const onViewportChange = () => {
        if (!launcher.isConnected) return;
        const rect = launcher.getBoundingClientRect();
        const right = Math.max(0, Math.round(window.innerWidth - rect.right));
        const gap = Math.max(0, Math.round(window.innerHeight - rect.bottom));
        applyLauncherPos(launcher, right, gap);
    };
    window.addEventListener('orientationchange', () => setTimeout(onViewportChange, 250));
    window.addEventListener('resize', onViewportChange);

    const api = {
        refresh: () => render(),
        open,
        close,
        toggle: onLauncher,
        destroy: () => {
            uiState.graph?.destroy();
            launcher.remove();
            panel.remove();
            existingUi = null;
        },
    };

    existingUi = api;
    restoreGeometry();
    return api;
}

let existingUi = null;
