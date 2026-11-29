/**
 * 生成层：把提示词真的发给模型，并把错误讲成人话。
 * 两条路：走酒馆当前 API（generateRaw，不落楼层、不串预设），或走用户自己填的 OpenAI 兼容接口。
 *
 * v0.5.0 起这一层多了两件事，都由设置页的总开关控制：
 *   - 破限（lib/guard.js）：出站前清洗越狱腔措辞 + 给敏感词打码，出站后把码删干净。
 *   - 结构化输出（lib/schema.js）：把 JSON 当硬约束而不是口头约定。
 * 两个都能单独关；关掉后行为与没加过这两个模块完全一致。
 */

import { guardOutgoing, unguardOutput, unguardValue } from './guard.js';
import { WORLD_SCHEMA, worldJsonSchema } from './schema.js';

function getContext() {
    return globalThis.SillyTavern?.getContext?.() || null;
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
    if (status === 413) {
        return `这次要发的内容太大了（413），对方拒收。` +
            `最常见的原因是世界书全量注入 + 读的正文轮数太多，把请求撑到了上限。` +
            `可以把「读最近几轮正文」调小、或在世界书那边少挂几本再试。原始返回：${snippet}`;
    }
    if (status >= 500) return `模型服务出错（${status}）：不是我们的问题，稍后重试。原始返回：${snippet}`;
    return `接口返回 ${status}。原始返回：${snippet}`;
}

/**
 * 判断这次失败是不是"上游不认结构化输出"造成的。
 * 之所以要专门判：jsonSchema 是我们主动加的约束，它不被支持时应该
 * 悄悄退回纯文本模式，不能因此让整次推进失败。
 */
function looksLikeSchemaReject(message) {
    const s = String(message || '').toLowerCase();
    if (!s) return false;
    const hasSchema = /response_format|json_schema|responseSchema|responsemimetype|structured|schema/.test(s);
    const hasReject = /400|不支持|unsupported|not support|invalid|unrecognized|unknown|额外的键|extra/.test(s);
    return hasSchema && hasReject;
}

/**
 * 连接被对方直接掐断（浏览器只会说 Failed to fetch）。
 *
 * v0.5.2 实测出来的情况：有些中转看到 response_format 就直接断 socket，
 * 既不回 400 也不回错误体。这种"沉默拒绝"从错误字面上完全看不出跟 schema 有关，
 * 所以只要这次带着 schema，就值得脱掉再试一次 —— 代价是一次请求，收益是整轮不失败。
 */
function looksLikeConnDrop(message) {
    const s = String(message || '').toLowerCase();
    // 浏览器：Failed to fetch / NetworkError / Load failed
    // Node undici：fetch failed（词序相反！）/ ECONNRESET / socket hang up / terminated
    // 两边都要认，少一个就会漏掉整条路径。
    return /failed to fetch|fetch failed|networkerror|load failed|econnreset|socket hang up|terminated|other side closed/.test(s);
}

function emptyHint(cfg, reason) {
    const base = '模型返回了空内容。';
    const tail = reason === 'length'
        ? '原因是输出预算被截断（finish_reason=length）：推理模型的思考会吃掉预算，把设置里的「输出预算」调大再试。'
        : '可能是模型的思考占满了预算，或上游偶发空回；重试一次，仍空则把「输出预算」调大。';
    return base + tail;
}

function reasoningOnlyHint(reasoningLen, reason) {
    return `模型把内容全写进了思考过程，正文一个字没留（思考 ${reasoningLen} 字）。`
        + (reason === 'length'
            ? '这次是撞上了输出预算上限（finish_reason=length）：思考把预算吃光了。'
            : '通常是「最大 token」给得太小，或者这个模型默认先思考很久。')
        + '把设置页的「最大 token」调到 2000 以上（推理模型给 4000 更稳），再试一次。';
}

async function viaCustomApi(cfg, systemPrompt, prompt, signal, { jsonSchema = null } = {}) {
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
    if (jsonSchema) {
        body.response_format = {
            type: 'json_schema',
            json_schema: { name: 'parallel_world', strict: false, schema: WORLD_SCHEMA },
        };
    }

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
        // 浏览器把「连接被对方直接掐断」一律报成 Failed to fetch，看不出原因。
        // 常见就三种：地址/服务/CORS，以及——请求体太大被中转直接断连。
        // 最后这种最容易误判成 CORS，所以顺手把这次实际发了多大写出来。
        const kb = Math.round(JSON.stringify(body).length / 1024);
        throw new Error(
            `连不上自定义接口：${e?.message || e}。常见原因：地址写错、服务没开、` +
            `对方不允许浏览器跨域（需要对方返回 Access-Control-Allow-Origin）、` +
            `或者这次发的请求太大被对方直接断开（本次约 ${kb} KB）。`
        );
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
    // 推理模型（DeepSeek-R 系 / Gemini thinking / GLM 等）有时把内容全写进
    // reasoning_content，正文留空。这种情况和"上游空回"不是一回事，要分开报。
    const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning
        ?? choice?.message?.reasoningContent;
    const reasoningLen = typeof reasoning === 'string' ? reasoning.trim().length : 0;
    if (Array.isArray(text)) {
        const joined = text.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
        if (joined.trim()) return { text: joined };
        if (reasoningLen) throw new Error(reasoningOnlyHint(reasoningLen, reason));
        throw new Error(emptyHint(cfg, reason));
    }
    if (typeof text === 'string' && text.trim()) return { text };
    if (reasoningLen) throw new Error(reasoningOnlyHint(reasoningLen, reason));
    throw new Error(emptyHint(cfg, reason));
}

async function viaCurrentApi(cfg, systemPrompt, prompt, { jsonSchema = null } = {}) {
    const ctx = getContext();
    if (!ctx) throw new Error('拿不到酒馆上下文，无法调用当前 API。');

    const responseLength = Number(cfg.responseLength) > 0 ? Number(cfg.responseLength) : undefined;

    if (typeof ctx.generateRaw === 'function') {
        const payload = {
            prompt,
            systemPrompt,
            responseLength,
            trimNames: false,
        };
        if (jsonSchema) payload.jsonSchema = jsonSchema;
        const out = await ctx.generateRaw(payload);
        // 传了 jsonSchema 时酒馆返回的已经是抽好的对象（script.js:4127），
        // 也可能因为校验失败把原文透传回来（returnInvalid:true）。
        if (out && typeof out === 'object') {
            if (Object.keys(out).length) return { value: out };
            throw new Error('结构化输出校验失败，模型返回的内容不符合格式要求。');
        }
        const text = String(out ?? '');
        if (text.trim()) return { text };
        throw new Error(emptyHint(cfg, null));
    }

    if (typeof ctx.generateQuietPrompt === 'function') {
        const payload = {
            quietPrompt: `${systemPrompt}\n\n${prompt}`,
            quietToLoud: false,
            responseLength,
            removeReasoning: true,
        };
        if (jsonSchema) payload.jsonSchema = jsonSchema;
        const out = await ctx.generateQuietPrompt(payload);
        if (out && typeof out === 'object') {
            if (Object.keys(out).length) return { value: out };
            throw new Error('结构化输出校验失败，模型返回的内容不符合格式要求。');
        }
        const text = String(out ?? '');
        if (text.trim()) return { text };
        throw new Error(emptyHint(cfg, null));
    }

    throw new Error('这个版本的酒馆没有 generateRaw / generateQuietPrompt，无法用「跟随当前」模式。请在设置里改成自定义接口。');
}

/**
 * 生成一次。
 *
 * @returns {{text: string, value: object|null, elapsedMs: number, via: string,
 *            structured: boolean, guard: {cleaned:number, masked:number}, schemaFallback: boolean}}
 *   text   还原过破限打码的纯文本（结构化成功时也可能是 JSON 字符串）
 *   value  结构化输出成功时的对象，否则 null
 *   抛出的错误已经是人话，可以直接显示在面板上。
 */
export async function generateWorld(cfg, { systemPrompt, prompt, signal }) {
    const started = Date.now();
    const via = cfg.apiType === 'custom' ? 'custom' : 'current';

    // 1) 出站前破限
    const guarded = guardOutgoing({ systemPrompt, prompt }, cfg);
    const sys = guarded.systemPrompt;
    const usr = guarded.prompt;

    // 2) 出站（结构化输出失败时自动退回纯文本，只退一次）
    const wantSchema = cfg.jsonSchema !== false;
    let schemaFallback = false;
    let out;
    const call = (useSchema) => (via === 'custom'
        ? viaCustomApi(cfg, sys, usr, signal, useSchema ? { jsonSchema: worldJsonSchema() } : {})
        : viaCurrentApi(cfg, sys, usr, useSchema ? { jsonSchema: worldJsonSchema() } : {}));

    try {
        out = await call(wantSchema);
    } catch (e) {
        // 两种都退回纯文本重试一次：
        //   ① 上游明说了不认 response_format（400 / Unsupported …）
        //   ② 上游一声不响直接掐断连接（Failed to fetch）—— 字面上看不出跟 schema 有关，
        //      但只要这次带着 schema，就值得脱掉再试。用户实测就撞在②上。
        const msg = e?.message;
        if (wantSchema && (looksLikeSchemaReject(msg) || looksLikeConnDrop(msg))) {
            schemaFallback = true;
            out = await call(false);
        } else {
            throw e;
        }
    }

    const elapsedMs = Date.now() - started;
    const guardInfo = { cleaned: guarded.cleaned, masked: guarded.masked };

    if (out && typeof out === 'object' && 'value' in out) {
        // 结构化成功：把打码从对象里删干净（所有字符串字段递归处理）
        return {
            text: unguardOutput(JSON.stringify(out.value)),
            value: unguardValue(out.value),
            elapsedMs,
            via,
            structured: true,
            guard: guardInfo,
            schemaFallback,
        };
    }

    const raw = unguardOutput(String(out?.text ?? ''));
    return {
        text: raw,
        value: null,
        elapsedMs,
        via,
        structured: false,
        guard: guardInfo,
        schemaFallback,
    };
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
    const res = await viaCustomApi(
        cfg,
        '只回复两个字：通了',
        '现在几点了？不要解释，只回复两个字。',
        undefined,
    );
    return { text: String(unguardOutput(res?.text ?? '')).slice(0, 200), elapsedMs: Date.now() - started };
}
