/**
 * 生成层：把提示词真的发给模型，并把错误讲成人话。
 * 两条路：走酒馆当前 API（generateRaw，不落楼层、不串预设），或走用户自己填的 OpenAI 兼容接口。
 *
 * v0.5.0 起这一层多了两件事，都由设置页的总开关控制：
 *   - 破限（lib/guard.js）：出站前清洗越狱腔措辞 + 给敏感词打码，出站后把码删干净。
 *   - 结构化输出（lib/schema.js）：把 JSON 当硬约束而不是口头约定。
 *   （v0.5.5 起结构化输出默认关；流式开着时也不会带它，两者互斥。）
 *
 * v0.5.5 起自定义接口默认走**流式**：谷歌 PG 反代对非流式有约 120 秒硬超时
 * （全程没数据流过连接，两分钟一到就掐），流式每吐一个字都在喂空闲计时器。
 * 关掉「流式输出」就回到一次拿整段的老行为。
 */

import { guardOutgoing, unguardOutput, unguardValue, repairUnclosedThink } from './guard.js';
import { WORLD_SCHEMA, worldJsonSchema } from './schema.js';
import { worldToolChoice, toolArgsFromChoice, normalizeArgs } from './tools.js';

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

/**
 * 判断这次失败是不是"上游不认 tools / tool_choice / function calling"造成的。
 *
 * v0.9.0：工具通道是新加的东西，而酒馆用户用的中转五花八门。常见拒绝形态：
 *   · 400 里带 tools / tool_choice / functions / function_call 字样
 *   · "does not support tools" / "tool calls are not supported"
 *   · 有的干脆 500 或者把 tool_choice 当未知字段丢掉（那种不回错，见下方 emptyHint 路径）
 * 命中就脱掉 tools 重跑一次纯文本，别让整轮白跑。
 */
function looksLikeToolReject(message) {
    const s = String(message || '').toLowerCase();
    if (!s) return false;
    const hasTool = /tools?\b|tool_choice|function_call|functions?\b|tool_calls/.test(s);
    const hasReject = /400|422|不支持|unsupported|not support|invalid|unrecognized|unknown|extra|forbidden|not allowed/.test(s);
    return hasTool && hasReject;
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

/**
 * 读一条 SSE 流，把正文和思考分别累积起来。
 *
 * 写法照着社区脚本「彼方」的做法（它在这个场景下跑得通）：
 *   - 按空行切事件，只认 `data:` 行
 *   - `[DONE]` 是结束标记，不是数据
 *   - 从 `choices[0].delta` 里取 `content` / `reasoning_content`
 *   - TextDecoder 用 `{stream:true}`，否则跨 chunk 的半个 UTF-8 字符会被切坏
 *
 * 三个健壮性处理（都是实测里容易翻车的地方）：
 *   1. 上游可能无视 stream:true，直接回一整段 JSON —— 那种时候 Content-Type
 *      不是 text/event-stream，要整段当 JSON 解析，不能按 SSE 拆。
 *   2. 中途断流时要把"收到了多少"带出去，否则用户只看到"找不到 JSON"，
 *      分不清是模型没给还是差一点。
 *   3. 流结束前缓冲区里可能还剩一段没被空行收尾，得补处理一次。
 *
 * @returns {Promise<{text: string, reasoning: string, reason: string|null, chunks: number,
 *                    partial: boolean, streamed: boolean, rawFallback: string}>}
 */
async function readSseStream(res, signal) {
    const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();
    // 上游没按约定走流式（很多中转会直接忽略 stream:true）：整段读出来当普通响应。
    if (!ctype.includes('event-stream')) {
        const whole = await res.text();
        return { text: '', reasoning: '', reason: null, chunks: 0, partial: false, streamed: false, rawFallback: whole };
    }
    if (!res.body || typeof res.body.getReader !== 'function') {
        throw new Error('接口声称是流式，但响应里没有可读的数据流（body 为空）。把设置页的「流式输出」关掉再试。');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let reason = null;
    let chunks = 0;
    let partial = false;   // 半路断了
    // v0.9.0：工具通道。开了 tools 时，正文不在 delta.content 里，而在
    // delta.tool_calls[i].function.arguments 的分片里 —— 必须按 index 拼起来，
    // 因为一次可能同时开好几个工具（第一个不一定是我们的）。
    const toolBuf = new Map();

    const eatEvent = (block) => {
        const text = block
            .split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, ''))
            .join('\n')
            .trim();
        if (!text || text === '[DONE]') return;
        let obj;
        try { obj = JSON.parse(text); } catch { return; }   // 心跳/注释行之类，忽略
        const choice = obj?.choices?.[0];
        if (choice?.finish_reason) reason = choice.finish_reason;
        const d = choice?.delta ?? {};
        if (typeof d.content === 'string' && d.content) { content += d.content; chunks++; }
        if (typeof d.reasoning_content === 'string' && d.reasoning_content) reasoning += d.reasoning_content;
        else if (typeof d.reasoning === 'string' && d.reasoning) reasoning += d.reasoning;
        // 工具参数是一片片下来的：{index, function:{name?, arguments?}}
        if (Array.isArray(d.tool_calls)) {
            for (const tc of d.tool_calls) {
                const idx = Number.isFinite(tc?.index) ? tc.index : 0;
                const entry = toolBuf.get(idx) || { name: '', args: '' };
                if (tc?.function?.name) entry.name = tc.function.name;
                const piece = tc?.function?.arguments;
                if (typeof piece === 'string' && piece) { entry.args += piece; chunks++; }
                else if (piece && typeof piece === 'object') { entry.args += JSON.stringify(piece); chunks++; }
                toolBuf.set(idx, entry);
            }
        }
    };

    try {
        for (;;) {
            if (signal?.aborted) {
                const err = new Error('已取消');
                err.name = 'AbortError';
                throw err;
            }
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            // 事件之间用空行分隔；一次可能收到好几个事件，也可能一个都不完整。
            let at;
            while ((at = buffer.search(/\r?\n\r?\n/)) >= 0) {
                const block = buffer.slice(0, at);
                buffer = buffer.slice(at).replace(/^\r?\n\r?\n/, '');
                eatEvent(block);
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) eatEvent(buffer);   // 最后一段没有空行收尾
    } catch (e) {
        if (e?.name === 'AbortError') throw e;
        partial = true;                        // 中途断了：把已收到的内容带回去
    } finally {
        try { reader.releaseLock?.(); } catch { /* 忽略 */ }
    }

    // 工具通道：正文在参数里。把「参数」当成 text 交回上层，让 extractJson 照常处理。
    // 只在 content 为空时才用 —— 有的模型会既回正文又调工具，那种情况正文才是结果。
    if (!content.trim() && toolBuf.size) {
        const picked = [...toolBuf.values()].find(e => e.args.trim()) || null;
        if (picked) {
            return {
                text: picked.args, reasoning, reason,
                chunks, partial, streamed: true, rawFallback: '', viaTool: true,
            };
        }
    }
    return { text: content, reasoning, reason, chunks, partial, streamed: true, rawFallback: '', viaTool: false };
}

/**
 * 把身份不明的响应体（可能是标准 OpenAI 非流式 JSON，也可能是别的什么）解析成文本。
 * 流式路径里专门处理"上游无视 stream:true 回了整段"这种情况。
 */
function textFromWholeJson(whole, cfg) {
    let json;
    try {
        json = JSON.parse(whole);
    } catch {
        throw new Error(`接口返回的不是 JSON：${String(whole).slice(0, 300)}`);
    }
    const choice = json?.choices?.[0];
    const text = choice?.message?.content ?? choice?.text;
    const reason = choice?.finish_reason;
    // v0.9.0：工具通道。整段响应里也可能只有 tool_calls，正文是空字符串。
    const toolText = toolArgsFromChoice(choice);
    if (Array.isArray(text)) {
        const joined = text.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
        if (joined.trim()) return { text: joined, reasoning: '', reason };
        if (toolText) return { text: toolText, reasoning: '', reason, viaTool: true };
    }
    if (typeof text === 'string' && text.trim()) return { text, reasoning: '', reason };
    if (toolText) return { text: toolText, reasoning: '', reason, viaTool: true };
    const r = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
    const reasoningLen = typeof r === 'string' ? r.trim().length : 0;
    if (reasoningLen) throw new Error(reasoningOnlyHint(reasoningLen, reason));
    throw new Error(emptyHint(cfg, reason));
}

/**
 * 思考控制：只对「自定义接口」这条路径生效。
 * 酒馆自己的 generateRaw 不给我们改 reasoning_effort / thinkingConfig 的入口，
 * 所以「跟随当前」模式下这两个开关不起作用（面板上有说明）。
 *
 * 三件事，各自独立：
 *   1. 档位（cfg.thinkLevel）：low / medium / high 直接写进 reasoning_effort；
 *      off 等于"不给思考预算"，与 forbid 同一套处理。
 *   2. 原生思考（cfg.nativeThinking）：forbid 时把 thinking / thinking_budget /
 *      thinkingConfig / include_reasoning 这类字段全删掉 —— 有的中转看到这些字段
 *      就会进"思考模式"，白白烧掉输出预算，正文一个字不剩（user 撞过很多次）。
 *   3. 禁止思考时补一句英文头（跟双马尾插件同一个做法）：光删字段不够，
 *      有些上游会在服务端默认开思考，得在提示里明确说"不要花思考预算"。
 *
 * 默认 thinkLevel='auto' + nativeThinking='follow' = 什么都不做，一个字节都不改。
 */
const THINK_FORBID_HEADER = 'SPECIAL INSTRUCTION: silently thinking token budget: NONE. SKIP silently thinking.';

export function applyThinkingControl(body, cfg) {
    const level = ['off', 'low', 'medium', 'high'].includes(cfg?.thinkLevel) ? cfg.thinkLevel : 'auto';
    const native = ['allow', 'forbid'].includes(cfg?.nativeThinking) ? cfg.nativeThinking : 'follow';
    const noThink = level === 'off' || native === 'forbid';
    if (!noThink && level === 'auto' && native === 'follow') return { header: '' };

    if (noThink) {
        // OpenAI 风格的几种写法 + 酒馆后端风格，一起删干净。
        delete body.thinking;
        delete body.thinking_budget;
        delete body.thinkingBudget;
        delete body.thinkingConfig;
        delete body.include_reasoning;
        delete body.request_thoughts;
        delete body.show_thoughts;
        if (body.generationConfig && typeof body.generationConfig === 'object') {
            delete body.generationConfig.thinkingConfig;
            if (!Object.keys(body.generationConfig).length) delete body.generationConfig;
        }
    }

    const modelName = String(body.model || '').toLowerCase();
    if (/gemini/.test(modelName)) {
        // Gemini 的形状：thinkingLevel 是等级名，includeThoughts 决定要不要把思考回给我们。
        body.generationConfig = body.generationConfig || {};
        const prev = body.generationConfig.thinkingConfig || {};
        if (noThink) {
            body.generationConfig.thinkingConfig = { ...prev, thinkingLevel: 'minimal', includeThoughts: false };
        } else if (level !== 'auto') {
            body.generationConfig.thinkingConfig = { ...prev, thinkingLevel: level, includeThoughts: true };
        }
    }

    // reasoning_effort：只在"明确要某个档位"时发。auto 不发（听上游默认）。
    // off 也不发 —— 有的中转不认 'none'，会直接 400，而删字段+提示头已经够用。
    if (!noThink && level !== 'auto') body.reasoning_effort = level;

    return { header: noThink ? THINK_FORBID_HEADER : '' };
}

async function viaCustomApi(cfg, systemPrompt, prompt, signal, { jsonSchema = null, fakeTurns = null, tools = null } = {}) {
    const endpoint = normalizeChatEndpoint(cfg.customApi.baseUrl);
    if (!endpoint) throw new Error('没有填自定义接口地址。要么填 Base URL，要么把模型来源改回「跟随当前」。');

    // 流式与结构化输出互斥：这两个参数同时出现时，很多中转会直接掐断连接或报 400。
    // 用户的中转（谷歌 PG 反代）连单独一个 response_format 都不认，两个一起更没戏。
    const wantStream = cfg.stream !== false;
    const useSchema = !!jsonSchema && !wantStream;

    // v0.9.0：中间可以插若干条伪造的会话轮（来自预设里的「上下文构造」示范对话）。
    // 这些是**真消息**，不是塞在文本里的引文 —— 模型看到的是"前面已经聊过并且照写了"。
    const messages = [{ role: 'system', content: systemPrompt }];
    if (Array.isArray(fakeTurns) && fakeTurns.length) {
        for (const t of fakeTurns) {
            if (!t || typeof t.content !== 'string' || !t.content.trim()) continue;
            messages.push({ role: t.role === 'user' ? 'user' : 'assistant', content: t.content });
        }
    }
    messages.push({ role: 'user', content: prompt });

    const body = {
        model: String(cfg.customApi.model || '').trim(),
        messages,
        stream: wantStream,
    };
    // v0.9.0 工具通道：把结果塞进函数工具的参数里。
    // 注意 stream 和 tools 不互斥（OpenAI 协议里本来就允许），但很多中转对
    // 两者一起用没有实现，所以上游报错时 generateWorld 会自动脱掉 tools 重试一次。
    const useTools = Array.isArray(tools) && tools.length > 0;
    if (useTools) {
        body.tools = tools;
        body.tool_choice = worldToolChoice();
    }
    const temp = Number(cfg.customApi.temperature);
    if (Number.isFinite(temp) && temp >= 0) body.temperature = temp;
    const maxTok = Number(cfg.customApi.maxTokens);
    if (Number.isFinite(maxTok) && maxTok > 0) body.max_tokens = Math.round(maxTok);
    if (!body.model) delete body.model;
    // 思考控制（默认什么都不做）。禁止思考时会在 system 尾部补一句英文头。
    const think = applyThinkingControl(body, cfg);
    if (think.header) {
        const sysMsg = body.messages[0];
        sysMsg.content = `${String(sysMsg.content || '')}\n\n${think.header}`;
    }
    if (useSchema) {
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
                ...(wantStream ? { Accept: 'text/event-stream' } : {}),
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

    if (!res.ok) {
        const raw = await res.text();
        throw new Error(friendlyHttpError(res.status, raw));
    }

    if (wantStream) {
        const sse = await readSseStream(res, signal);
        // 上游无视 stream:true，回了整段 JSON。
        if (!sse.streamed) return textFromWholeJson(sse.rawFallback, cfg);

        if (!sse.text.trim()) {
            if (sse.reasoning.trim()) throw new Error(reasoningOnlyHint(sse.reasoning.trim().length, sse.reason));
            if (sse.partial && sse.chunks === 0) {
                throw new Error(
                    '流式连接在中途断了，而且一个字都没收到。' +
                    '常见原因：对方网关的空闲超时比模型的生成速度还短，或者这个中转的流式是坏的。' +
                    '可以试着把「流式输出」关掉再跑一次，用来区分是流式的问题还是模型本身的问题。'
                );
            }
            throw new Error(emptyHint(cfg, sse.reason));
        }
        if (sse.partial) {
            // 收到了内容但没收到 [DONE]：JSON 多半是半截的。
            // 这里不直接报错，把文本交回去让上层去尝试解析；但要在错误信息里说清进度，
            // 否则用户看到的只有"找不到 JSON"，还以为是模型没给。
            const err = new Error(
                `流式连接中途断了，只收到 ${sse.text.length} 字（没收到结束标记）。` +
                `这段内容可能不完整，解析多半会失败。` +
                (sse.text.trim().endsWith('}') ? '' : '最后收的字符不是 }，确认是被截断了。')
            );
            err.partialText = sse.text;
            err.partialReasoning = sse.reasoning;
            throw err;
        }
        // viaTool 要一路带回去：上层据此知道「这轮是工具参数，不是正文」。
        return { text: sse.text, reasoning: sse.reasoning, viaTool: sse.viaTool === true };
    }

    const raw = await res.text();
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
    // v0.9.0：工具通道。开了 tools 时正文可能整块在 tool_calls 的参数里。
    const toolText = toolArgsFromChoice(choice);
    if (Array.isArray(text)) {
        const joined = text.map(p => (typeof p === 'string' ? p : p?.text || '')).join('');
        if (joined.trim()) return { text: joined };
        if (toolText) return { text: toolText, viaTool: true };
        if (reasoningLen) throw new Error(reasoningOnlyHint(reasoningLen, reason));
        throw new Error(emptyHint(cfg, reason));
    }
    if (typeof text === 'string' && text.trim()) return { text };
    if (toolText) return { text: toolText, viaTool: true };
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
 *            structured: boolean, guard: {cleaned:number, masked:number},
 *            schemaFallback: boolean, partial: boolean}}
 *   text   还原过破限打码的纯文本（结构化成功时也可能是 JSON 字符串）
 *   value  结构化输出成功时的对象，否则 null
 *   partial 流式半路断了、内容可能不完整（上层据此给不同措辞）
 *   抛出的错误已经是人话，可以直接显示在面板上。
 */
export async function generateWorld(cfg, { systemPrompt, prompt, signal, fakeTurns = null, tools = null }) {
    const started = Date.now();
    const via = cfg.apiType === 'custom' ? 'custom' : 'current';

    // 1) 出站前破限
    const guarded = guardOutgoing({ systemPrompt, prompt }, cfg);
    const sys = guarded.systemPrompt;
    const usr = guarded.prompt;
    // 注音是有歧义的（同音字共用一串音），必须把这次的「注音 → 原词」映射带回来，
    // 否则输出侧还原不回去。其它风格（插符/码点）不需要表，pairs 为空数组。
    const pairs = guarded.pairs || [];

    // 2) 出站（结构化输出失败时自动退回纯文本，只退一次）
    // v0.5.5 起默认关，而且流式开着时也不会带 schema（两者互斥，见 viaCustomApi）。
    const wantSchema = cfg.jsonSchema === true;
    let schemaFallback = false;
    // v0.9.0：工具通道。很多中转根本没实现 tools（直接 400），所以带工具失败时
    // 一律脱掉重试一次再报错 —— 宁可退成纯文本也别让整轮白跑。
    const wantTool = Array.isArray(tools) && tools.length > 0;
    let toolFallback = false;
    let out;
    const call = (useSchema, useTool) => (via === 'custom'
        ? viaCustomApi(cfg, sys, usr, signal, {
            ...(useSchema ? { jsonSchema: worldJsonSchema() } : {}),
            ...(useTool ? { tools, fakeTurns } : { fakeTurns }),
        })
        : viaCurrentApi(cfg, sys, usr, useSchema ? { jsonSchema: worldJsonSchema() } : {}));

    try {
        out = await call(wantSchema, wantTool);
    } catch (e) {
        const msg = e?.message;
        if (wantTool && (looksLikeToolReject(msg) || looksLikeConnDrop(msg))) {
            toolFallback = true;
            try {
                out = await call(wantSchema, false);
            } catch (e2) {
                throw e2;
            }
        } else if (wantSchema && (looksLikeSchemaReject(msg) || looksLikeConnDrop(msg))) {
            schemaFallback = true;
            out = await call(false, false);
        } else if (e?.partialText !== undefined) {
            // 流式半路断了，但收到了一部分内容。别直接判死：把它当纯文本交回去，
            // 让上层去尝试解析。偶尔 JSON 恰好在断点前就写完了，那样还能救回一轮。
            // 解析不了也不是白费 —— 报错里会带上"收到多少字"的进度。
            out = { text: e.partialText, partial: true };
        } else {
            throw e;
        }
    }

    const elapsedMs = Date.now() - started;
    const guardInfo = {
        cleaned: guarded.cleaned,
        masked: guarded.masked,
        escaped: guarded.escaped || 0,
        padded: guarded.padded || 0,
    };

    if (out && typeof out === 'object' && 'value' in out) {
        // 结构化成功：把打码从对象里删干净（所有字符串字段递归处理）
        return {
            text: unguardOutput(JSON.stringify(out.value), pairs),
            value: unguardValue(out.value, pairs),
            elapsedMs,
            via,
            structured: true,
            guard: guardInfo,
            schemaFallback,
        };
    }

    let raw = unguardOutput(String(out?.text ?? ''), pairs);
    // 有的上游会吞掉开头的 <think> 只回 </think>，于是正文前面多出一段"思考"。
    // 补一个开头标签把它关起来，JSON 提取就不会被那一段带偏。开关见 cfg.breachThinkRepair。
    let thinkRepaired = false;
    // 思考标签修补跟破限打码是两回事（后者 v0.9.0 起由预设负责），所以只看它自己的开关。
    if (cfg?.breachThinkRepair !== false) {
        const fixed = repairUnclosedThink(raw);
        if (fixed.repaired) {
            raw = fixed.text;
            thinkRepaired = true;
        }
    }
    return {
        text: raw,
        value: null,
        elapsedMs,
        via,
        structured: false,
        guard: guardInfo,
        schemaFallback,
        toolFallback,
        thinkRepaired,
        // 流式半路断了带回来的一部分内容。上层可以据此说清"收到了多少"，
        // 而不是笼统地报"找不到 JSON"。
        partial: out?.partial === true,
        viaTool: out?.viaTool === true,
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
