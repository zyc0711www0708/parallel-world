/**
 * 结构化输出：把「请按这个格式输出 JSON」这句口头约定，变成模型侧的硬约束。
 *
 * 为什么值得做：v0.4.x 之前我们全靠正则从自由文本里抠 JSON。模型一旦多说一句
 * 话、或者被上游拦了返回一段拒绝文本，抠不出来就报
 * 「返回内容里找不到可解析的 JSON 对象（长度 369）」—— 用户真实撞过这个。
 *
 * 酒馆原生支持这条路（已核源码）：
 *   script.js:4122  generateRaw({ ..., jsonSchema = null })
 *   openai.js:3122  if (jsonSchema) { generate_data.json_schema = jsonSchema; }
 *   openai.js:917   转成 OpenAI 的 response_format: { type:'json_schema', ... }
 *   chat-completions-server.js:499  转成 Gemini 的 generationConfig.responseSchema
 *   script.js:4127  传了 jsonSchema 时，返回值已经是从响应里抽好的 JSON 对象
 *
 * 风险（必须留后路）：
 *   1. strict:true 会让上游校验失败就报 400。DeepSeek / 火山 / 自建中转
 *      是否都吃这套没有实测，所以我们传 strict:false。
 *   2. 有些中转根本不认 response_format，直接 400 或忽略。忽略无所谓，
 *      400 要能退回纯文本模式 —— 见 generate.js 里的 fallback。
 *   3. 校验失败时酒馆默认返回空对象 {}，那样会静默丢数据。所以传
 *      returnInvalid:true，让原文回来，我们再用 extractJson 兜一次。
 */

const IMPACT = ['none', 'low', 'mid', 'high', 'critical'];
const MODULE_TYPE = ['npc', 'relationship', 'faction', 'location', 'event', 'rumor', 'danger', 'daily', 'other'];

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const strArray = (description) => ({ type: 'array', items: { type: 'string' }, description });

/**
 * 和 lib/prompt.js 的 JSON_SPEC 一一对应。
 * 注意：这里**不把 description 写全**（那些写作要求留在 JSON_SPEC 文本里，
 * 模型读到的是同一份信息），schema 只负责"形状"和"类型"。这样做的好处是
 * schema 体积小、不会因为描述文字太长而挤掉正文上下文。
 */
export const WORLD_SCHEMA = {
    type: 'object',
    properties: {
        world_clock: str('故事当前时刻，用这套世界观的历法写全'),
        global_state: {
            type: 'object',
            properties: {
                title: str('世界整体局面，一句话'),
                detail: str('两三句细节'),
            },
            additionalProperties: false,
        },
        modules: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    id: str('已有事件沿用原 id；新事件填 new-1、new-2'),
                    type: { type: 'string', enum: MODULE_TYPE },
                    title: str('事件标题，短'),
                    perspective: str('从谁的视角发生'),
                    occurred_at: str('发生时刻，和 world_clock 同一套历法'),
                    detail: str('事件内容：什么时候、在什么地方、谁参与、发生了什么以及为什么'),
                    independence: str('该事件与用户角色的关系'),
                    impact_level: { type: 'string', enum: IMPACT },
                    progress_enabled: bool('这件事是否有可推进的进度'),
                    progress: num('0-100'),
                    progress_note: str('进度说明'),
                    current_location: str('具体场所'),
                    current_state: str('当前局面'),
                    next_tendency: str('接下来会怎么发展'),
                    danger_level: { type: 'string', enum: IMPACT },
                    linked_npc_ids: strArray('关联角色'),
                    initiator_npc_ids: strArray('推动者'),
                    source_goal: str('推动这件事的角色目标'),
                    source_stake: str('他在乎什么，输了会失去什么'),
                    initiative_reason: str('为什么现在要动手'),
                    remaining_turns: num('还能持续几轮'),
                },
                // 只强制 title/type/title 之外的都不是必填 —— 模型漏一个字段
                // 不该让整轮直接 400，缺的字段 parse.js 会补默认值。
                required: ['id', 'type', 'title'],
                additionalProperties: false,
            },
        },
        npcs: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    name: str('名字'),
                    emotion: str('此刻的情绪'),
                    emotion_level: num('0-100'),
                    attitude: str('对用户角色的态度词，只写一个词'),
                    attitude_level: num('0-100'),
                    location: str('具体位置'),
                    status: str('此刻正在做什么、做到哪一步'),
                    current_thought: str('第一人称的心里话'),
                    short_term_goal: str('短期目标'),
                    long_term_goal: str('长期目标'),
                    commitments: strArray('手上的承诺'),
                    debts: strArray('人情债'),
                    secrets: strArray('谁知道/谁不知道'),
                    health: str('健康'),
                    fatigue: str('疲劳'),
                    standing: str('地位'),
                },
                required: ['name'],
                additionalProperties: false,
            },
        },
        npc_relations: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    from: str('A'),
                    to: str('B'),
                    valence: str('关系性质'),
                    level: num('-100 到 100'),
                    note: str('备注'),
                },
                required: ['from', 'to'],
                additionalProperties: false,
            },
        },
        faction_reputation: {
            type: 'object',
            additionalProperties: { type: 'number' },
        },
        inject_summary: {
            type: 'object',
            properties: {
                global_summary: str('给主模型看的整体后台摘要'),
                module_summaries: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            id: str('事件 id'),
                            summary: str('给主模型看的一两句话'),
                        },
                        required: ['id', 'summary'],
                        additionalProperties: false,
                    },
                },
            },
            additionalProperties: false,
        },
        reason: str('这一轮的总体判断'),
    },
    required: ['modules', 'npcs'],
    additionalProperties: false,
};

/**
 * 打包成酒馆要的 JsonSchema 对象（script.js:4259 的 typedef）：
 *   { value, description?, strict?, returnInvalid? }
 *
 * strict 固定 false：strict:true 要求"每个属性都在 required 里、且不接受
 * 任何额外字段"，我们的 spec 有二十多个字段，模型漏一个就 400，得不偿失。
 * returnInvalid 固定 true：校验失败时让原文回来，交给 extractJson 再试一次，
 * 比静默拿到 {} 然后"什么都没发生"要好。
 */
export function worldJsonSchema() {
    return {
        value: WORLD_SCHEMA,
        description: '平行世界推进结果。只输出这个 JSON 对象，不要任何解释。',
        strict: false,
        returnInvalid: true,
    };
}
