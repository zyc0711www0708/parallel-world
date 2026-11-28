/**
 * 生成层：把提示词真的发给模型，并把错误讲成人话。
 * 两条路：走酒馆当前 API（generateRaw，不落楼层、不串预设），或走用户自己填的 OpenAI 兼容接口。
 */

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function joinUrl(base, path) {
    const b = String(base || '').trim().replace(/\/+$/, '');
    if (!b) return '';
    return `${b}${path}`;
}

export function normalizeChatEndpoint(baseUrl) {
    const b = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!b) return '';
    if (/\/chat\/completions$/i.test(b)) return b;
    return `${b}/chat/completions`;
}

function friendlyHttpError(status, body) {
    const snippet = String(body || '').slice(0, 400);
    if (status === 401 || status === 403) return `接口拒绝访问（${status}）：密钥或权限不对。原始返回：${snippet}`;
    if (status === 404) return `接口地址不存在（404）：检查 Base URL，通常要带 /v1。原始返回：${snippet}`;
    if (status === 429) return `请求太频繁（429）：模型服务在限流，等一会儿再试。原始返回：${snippet}`;
    if (status >= 500) return `模型服务出错（${status}）：不是我们的问题，稍后重试。原始返回：${snippet}`;
    return `接口返回 ${status}。原始返回：${snippet}`;
}

async function viaCustomApi(cfg, systemPrompt, prompt, signal) {
    const endpoint = normalizeChatEndpoint(cfg.customApi.baseUrl);
    if (!endpoint) throw new Error('没有填自定义接口地址。要么填 Base URL，要么把模型来源改回「跟随当前」。');

    const body = {
        model: String(cfg.customApi.model || '').trim(),
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
        ],
        stream: false,
    };
    const temp = Number(cfg.customApi.temperature);
    if (Number.isFinite(temp) && temp >= 0) body.temperature = temp;
    const maxTok = Number(cfg.customApi.maxTokens);
    if (Number.isFinite(maxTok) && maxTok > 0) body.max_tokens = Math.round(maxTok);
    if (!body.model) delete body.model;

    let res;
    try {
        res = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(cfg.customApi.apiKey ? { Authorization: `Bearer ${cfg.customApi.apiKey}` } : {}),
            },
            body: JSON.stringify(body),
            signal,
        });
    } catch (e) {
        if (e?.name === 'AbortError') throw new Error('已取消');
        throw new Error(`连不上自定义接口：${e?.message || e}。常见原因：地址写错、服务没开、或对方不允许浏览器跨域（需要对方返回 Access-Control-Allow-Origin）。`);
    }

    const raw = await res.text();
    if (!res.ok) throw new Error(friendlyHttpError(res.status, raw));

    let json;
    try {
        json = JSON.parse(raw);
    } catch {
        throw new Error(`接口返回的不是 JSON：${raw.slice(0, 300)}`);
    }

    const choice = json?.choices?.[0];
    const text = choice?.message?.content;
    const reason = choice?.finish_reason;
    if (Array.isArray(text)) {
        const joined = text.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
        if (!joined.trim()) throw new Error(emptyHint(cfg, reason));
        return joined;
    }
    if (typeof text !== 'string' || !text.trim()) throw new Error(emptyHint(cfg, reason));
    return text;
}

function emptyHint(cfg, reason) {
    const base = '模型返回了空内容。';
    const tail = reason === 'length'
        ? '原因是输出预算被截断（finish_reason=length）：推理模型的思考会吃掉预算，把设置里的「输出预算」调大再试。'
        : '可能是模型的思考占满了预算，或上游偶发空回；重试一次，仍空则把「输出预算」调大。';
    return base + tail;
}

async function viaCurrentApi(cfg, systemPrompt, prompt) {
    const ctx = getContext();
    if (!ctx) throw new Error('拿不到酒馆上下文，无法调用当前 API。');

    const responseLength = Number(cfg.responseLength) > 0 ? Number(cfg.responseLength) : undefined;

    if (typeof ctx.generateRaw === 'function') {
        const text = await ctx.generateRaw({
            prompt,
            systemPrompt,
            responseLength,
            trimNames: false,
        });
        if (typeof text === 'string' && text.trim()) return text;
        throw new Error(emptyHint(cfg, null));
    }

    if (typeof ctx.generateQuietPrompt === 'function') {
        const text = await ctx.generateQuietPrompt({
            quietPrompt: `${systemPrompt}\n\n${prompt}`,
            quietToLoud: false,
            responseLength,
            removeReasoning: true,
        });
        if (typeof text === 'string' && text.trim()) return text;
        throw new Error(emptyHint(cfg, null));
    }

    throw new Error('这个版本的酒馆没有 generateRaw / generateQuietPrompt，无法用「跟随当前」模式。请在设置里改成自定义接口。');
}

/**
 * 生成一次。返回 { text, elapsedMs, via }。
 * 抛出的错误已经是人话，可以直接显示在面板上。
 */
export async function generateWorld(cfg, { systemPrompt, prompt, signal }) {
    const started = Date.now();
    const via = cfg.apiType === 'custom' ? 'custom' : 'current';
    const text = via === 'custom'
        ? await viaCustomApi(cfg, systemPrompt, prompt, signal)
        : await viaCurrentApi(cfg, systemPrompt, prompt, signal);
    return { text, elapsedMs: Date.now() - started, via };
}

/**
 * 拉取自定义接口支持的模型列表（OpenAI 兼容的 GET /models）。
 * 拉不到不是致命问题：面板仍然允许直接手填模型名。
 */
export async function fetchModels(cfg) {
    const base = String(cfg.customApi.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('先填 Base URL，才能拉取模型列表。');
    const url = /\/models$/i.test(base) ? base : `${base}/models`;

    let res;
    try {
        res = await fetch(url, {
            headers: cfg.customApi.apiKey ? { Authorization: `Bearer ${cfg.customApi.apiKey}` } : {},
        });
    } catch (e) {
        throw new Error(`连不上：${e?.message || e}。可能是地址写错，或对方不允许浏览器跨域。`);
    }

    if (!res.ok) throw new Error(friendlyHttpError(res.status, await res.text()));

    const json = await res.json().catch(() => null);
    const list = Array.isArray(json?.data) ? json.data
        : Array.isArray(json?.models) ? json.models
            : Array.isArray(json) ? json : [];
    const ids = list
        .map(m => (typeof m === 'string' ? m : m?.id || m?.name || ''))
        .filter(Boolean);

    if (!ids.length) throw new Error('接口通了，但没返回模型列表（可能这个中转不支持 /models）。直接手填模型名也可以。');
    return ids;
}

/** 设置页的「测试」按钮用：发一句极短的话，只验证能不能通。 */
export async function testCustomApi(cfg) {
    const started = Date.now();
    const text = await viaCustomApi(
        cfg,
        '只回复两个字：通了',
        '现在几点了？不要解释，只回复两个字。',
        undefined,
    );
    return { text: String(text).slice(0, 200), elapsedMs: Date.now() - started };
}
