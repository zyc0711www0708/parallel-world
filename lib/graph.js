/**
 * 3D 世界图（伪三维）：用 canvas 2D 把世界状态投影成一个可以转的球。
 * 不引 three.js —— 零依赖、断网也能用、体积极小。
 *
 * 读法：球面每个亮点是一个后台事件或角色；颜色=影响等级；
 * 靠前的亮、靠后的暗；有关系的角色之间连一条线。
 */

const IMPACT_COLOR = {
    none: [107, 114, 128],
    low: [52, 211, 153],
    mid: [251, 191, 36],
    high: [248, 113, 113],
    critical: [239, 68, 68],
};

function hash01(seed) {
    let h = 2166136261 >>> 0;
    const s = String(seed);
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return ((h >>> 0) % 100000) / 100000;
}

/** fibonacci 球均匀分布，保证点不挤在一起，且同一批数据每次位置相同。 */
function fibonacciPoint(index, total) {
    const n = Math.max(1, total);
    const y = 1 - (index / Math.max(1, n - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = index * 2.399963229728653;
    return { x: Math.cos(theta) * radius, y, z: Math.sin(theta) * radius };
}

function rotate(p, yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cx = Math.cos(pitch), sx = Math.sin(pitch);
    const x1 = p.x * cy + p.z * sy;
    const z1 = -p.x * sy + p.z * cy;
    const y1 = p.y * cx - z1 * sx;
    const z2 = p.y * sx + z1 * cx;
    return { x: x1, y: y1, z: z2 };
}

export function createWorldGraph(canvas, options = {}) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const getData = options.getData || (() => ({ modules: [], npcs: [], relations: [] }));
    const onSelect = options.onSelect || (() => {});

    let yaw = 0.6;
    let pitch = 0.25;
    let velYaw = 0.0016;
    let velPitch = 0;
    let fov = 2.6;
    let running = false;
    let rafId = 0;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let nodes = [];
    let hovered = null;
    let dpr = 1;
    let width = 0;
    let height = 0;

    function resize() {
        dpr = Math.min(2, window.devicePixelRatio || 1);
        const rect = canvas.getBoundingClientRect();
        width = Math.max(120, Math.round(rect.width));
        height = Math.max(120, Math.round(rect.height));
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function buildNodes() {
        const data = getData() || {};
        const mods = Array.isArray(data.modules) ? data.modules : [];
        const npcs = Array.isArray(data.npcs) ? data.npcs : [];
        const total = mods.length + npcs.length;
        nodes = [];
        let i = 0;
        for (const m of mods) {
            nodes.push({
                kind: 'module',
                id: String(m.id),
                label: String(m.title || m.id),
                impact: m.impactLevel || 'none',
                base: fibonacciPoint(i++, total),
                jitter: hash01(`m:${m.id}`),
            });
        }
        for (const n of npcs) {
            nodes.push({
                kind: 'npc',
                id: `npc:${n.name}`,
                label: String(n.name || ''),
                impact: 'none',
                base: fibonacciPoint(i++, total),
                jitter: hash01(`n:${n.name}`),
            });
        }
        // 半径微调，避免完全重合的观感
        for (const n of nodes) {
            const r = 0.92 + n.jitter * 0.08;
            n.base = { x: n.base.x * r, y: n.base.y * r, z: n.base.z * r };
        }
    }

    function project(p, radius, cx, cy) {
        const rp = rotate(p, yaw, pitch);
        const scale = fov / (fov - rp.z);
        return {
            x: cx + rp.x * scale * radius,
            y: cy + rp.y * scale * radius,
            z: rp.z,
            scale,
        };
    }

    function nodeIndexById() {
        const map = new Map();
        for (let i = 0; i < nodes.length; i++) map.set(nodes[i].id, i);
        return map;
    }

    let cachedIndex = null;

    function drawSphereGuide(cx, cy, radius) {
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
        ctx.lineWidth = 1;
        // 纬度线
        for (let lat = -2; lat <= 2; lat++) {
            const y = -lat / 2.6;
            const r = Math.sqrt(Math.max(0, 1 - y * y));
            const steps = 48;
            ctx.beginPath();
            for (let s = 0; s <= steps; s++) {
                const t = (s / steps) * Math.PI * 2;
                const p = { x: Math.cos(t) * r, y, z: Math.sin(t) * r };
                const q = project(p, radius, cx, cy);
                if (s === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            ctx.stroke();
        }
        ctx.restore();
    }

    function draw() {
        ctx.clearRect(0, 0, width, height);
        const cx = width / 2;
        const cy = height / 2;
        const radius = Math.min(width, height) * 0.38;

        drawSphereGuide(cx, cy, radius);

        if (!nodes.length) {
            ctx.save();
            ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
            ctx.font = '13px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('世界还没开动。点一次「推进世界」就有了。', cx, cy);
            ctx.restore();
            return;
        }

        if (!cachedIndex) cachedIndex = nodeIndexById();

        const data = getData() || {};
        const rels = Array.isArray(data.relations) ? data.relations : [];
        const projected = nodes.map(n => project(n.base, radius, cx, cy));

        // 关系线
        ctx.save();
        for (const rel of rels) {
            const a = cachedIndex.get(`npc:${rel.from}`);
            const b = cachedIndex.get(`npc:${rel.to}`);
            if (a == null || b == null) continue;
            const pa = projected[a];
            const pb = projected[b];
            const depth = (pa.z + pb.z) / 2;
            const strength = Math.min(1, Math.abs(Number(rel.level) || 0) / 60);
            ctx.strokeStyle = `rgba(148, 163, 184, ${0.06 + strength * 0.28 * (depth + 1) / 2})`;
            ctx.lineWidth = 1 + strength * 1.4;
            ctx.beginPath();
            ctx.moveTo(pa.x, pa.y);
            ctx.lineTo(pb.x, pb.y);
            ctx.stroke();
        }
        ctx.restore();

        // 由远到近画节点
        const order = projected.map((p, i) => i).sort((i, j) => projected[i].z - projected[j].z);
        for (const i of order) {
            const n = nodes[i];
            const p = projected[i];
            const alpha = 0.35 + ((p.z + 1) / 2) * 0.65;
            const rgb = IMPACT_COLOR[n.impact] || IMPACT_COLOR.none;
            const size = (n.kind === 'npc' ? 3.4 : 4.4) * p.scale;
            const isHot = n.impact === 'high' || n.impact === 'critical';
            const pulse = isHot ? 0.75 + 0.25 * Math.sin(Date.now() / 380 + i) : 1;

            const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, size * 4.2);
            glow.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.5 * alpha * pulse})`);
            glow.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(p.x, p.y, size * 4.2, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
            ctx.beginPath();
            ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
            ctx.fill();

            if (n.kind === 'npc') {
                ctx.strokeStyle = `rgba(255,255,255,${0.18 * alpha})`;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.arc(p.x, p.y, size + 2.5, 0, Math.PI * 2);
                ctx.stroke();
            }

            const showLabel = p.z > 0.05 || hovered === i;
            if (showLabel) {
                ctx.save();
                ctx.font = `${n.kind === 'npc' ? 10.5 : 11.5}px system-ui, sans-serif`;
                ctx.textAlign = 'center';
                ctx.fillStyle = `rgba(226, 232, 240, ${0.55 + 0.45 * alpha})`;
                const text = n.label.length > 14 ? `${n.label.slice(0, 13)}…` : n.label;
                ctx.fillText(text, p.x, p.y - size - 6);
                ctx.restore();
            }
        }
    }

    function tick() {
        if (!running) return;
        if (!dragging) {
            yaw += velYaw;
            pitch += velPitch;
            velYaw *= 0.995;
            velPitch *= 0.94;
            if (Math.abs(velYaw) < 0.0008) velYaw = 0.0008;
        }
        if (pitch > 1.2) pitch = 1.2;
        if (pitch < -1.2) pitch = -1.2;
        draw();
        rafId = requestAnimationFrame(tick);
    }

    function pickNode(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        const cx = width / 2;
        const cy = height / 2;
        const radius = Math.min(width, height) * 0.38;
        const projected = nodes.map(n => project(n.base, radius, cx, cy));
        let best = -1;
        let bestDist = 22;
        for (let i = 0; i < projected.length; i++) {
            const d = Math.hypot(projected[i].x - x, projected[i].y - y);
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        }
        return best;
    }

    function onPointerDown(e) {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
        canvas.setPointerCapture?.(e.pointerId);
    }

    function onPointerMove(e) {
        const rect = canvas.getBoundingClientRect();
        if (!dragging) {
            const idx = pickNode(e.clientX, e.clientY);
            hovered = idx >= 0 ? idx : null;
            canvas.style.cursor = idx >= 0 ? 'pointer' : 'grab';
            return;
        }
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        yaw += dx * 0.008;
        pitch += dy * 0.006;
        velYaw = dx * 0.0016;
        velPitch = dy * 0.0012;
    }

    function onPointerUp(e) {
        if (!dragging) return;
        dragging = false;
        canvas.releasePointerCapture?.(e.pointerId);
        const idx = pickNode(e.clientX, e.clientY);
        if (idx >= 0) onSelect(nodes[idx]);
    }

    function onWheel(e) {
        e.preventDefault();
        fov = Math.max(1.6, Math.min(5.5, fov + Math.sign(e.deltaY) * 0.15));
    }

    function start() {
        if (running) return;
        running = true;
        resize();
        buildNodes();
        cachedIndex = null;
        // 先同步画一帧：标签页在后台、或者动画还没排上时，rAF 可能迟迟不跑，
        // 不先画一帧就会出现「画布在、内容空」的一瞬。
        draw();
        rafId = requestAnimationFrame(tick);
    }

    function stop() {
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
    }

    function refresh() {
        buildNodes();
        cachedIndex = null;
        // 不管动画有没有在跑，数据变了就立刻重画一帧
        resize();
        draw();
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', resize);

    return {
        start,
        stop,
        refresh,
        resize,
        select(id) {
            const idx = cachedIndex?.get(id);
            hovered = idx == null ? null : idx;
        },
        destroy() {
            stop();
            canvas.removeEventListener('pointerdown', onPointerDown);
            canvas.removeEventListener('pointermove', onPointerMove);
            canvas.removeEventListener('pointerup', onPointerUp);
            canvas.removeEventListener('pointercancel', onPointerUp);
            canvas.removeEventListener('wheel', onWheel);
            window.removeEventListener('resize', resize);
        },
    };
}
