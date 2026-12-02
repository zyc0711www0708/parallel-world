/**
 * 配置层：全部存在 extension_settings 里，按扩展文件夹名为唯一 key。
 * 只有"怎么运行"的策略放这里；"这个世界发生了什么"属于聊天数据，见 store.js。
 */

export const EXT_NAME = 'parallel-world';

export const DEFAULT_THINK_MODULES = [
    {
        id: 'anti_omniscience',
        name: '🛡️ 防全知（认知边界）',
        enabled: true,
        content: `【角色感知边界】
动笔前，为每个在场角色划清"知道什么、不可能知道什么"。
1. 感知范围：位置、视线可达、听觉可达、其他感官。
2. 合法来源：亲眼所见、亲耳所听、亲身经历、他人告知、合理推测（推测必须写成"似乎/也许/听说"）。
3. 不可知：他人内心与秘密、视线之外的事、远处与墙后的事、尚未发生的事、自己没有学过的事。
4. 落笔要求：角色不能表现出它本不该知道的信息。需要"猜到"时只允许模糊措辞。
只列边界，不要预演正文。`,
    },
    {
        id: 'anti_despair',
        name: '🛡️ 防过度绝望',
        enabled: true,
        content: `【情绪合理性】
1. 找出本轮处于挫折、压力、情绪波动中的角色，标注其承受力：脆弱 / 一般 / 坚韧。
2. 先写一句"如果过度渲染会被写成什么样"，再推翻它。
3. 写出符合该角色经历与承受力的合理反应，并说明依据。
4. 禁用词：绝望、深渊、吞噬、毁灭、万劫不复、彻底崩溃。
5. 原则：允许悲伤但不允许无助，允许愤怒但不允许自毁；用具体动作代替情绪形容词。`,
    },
    {
        id: 'anti_malice',
        name: '👿 防恶意/防嫉妒解读',
        enabled: false,
        content: `【中立叙事】
1. 列出本轮可能被曲解的言行：最朴素的理解是什么？有没有被解读成试探、支配、暧昧、阴谋或嫉妒的空间？
2. 只写可观察的外部事实：动作、表情、语气、姿态、环境。
3. 角色没说的意图不要替他补。禁止写"他心里涌起一阵嫉妒"这类未证实的内部情绪。
4. 禁用"意味深长、话里有话、暗藏玄机、酸溜溜、眼神一暗、笑容勉强"。
5. 中性行为就按中性写：平静的注视不写成"盯着"，沉默不写成"闷闷不乐"。`,
    },
    {
        id: 'plot_boost',
        name: '📖 情节加强',
        enabled: false,
        content: `【情节推演】
1. 本段叙事目标、核心冲突（人与人 / 人与环境 / 人与自身）、紧迫程度。
2. 列出至少两条可行走向并对比，选出更自然的一条，指出逻辑漏洞如何修补。
3. 反套路：最容易预测的写法是什么？从起因、过程、结果或人物反应中挑一处打破预期。
4. 节奏：拆成短句事件序列，标明每个事件的叙述视角与过渡方式。
5. 一致性：是否与已建立的设定和伏笔冲突；本段结束后谁的状态、关系、认知发生了变化。`,
    },
    {
        id: 'causality',
        name: '🔗 因果与后果',
        enabled: true,
        content: `【因果链】
1. 每个后台事件必须写明它由什么触发（角色目标、既有关系、环境变化、前序后果）。
2. 写明即时后果：谁的状态、关系、地点、组织或事件进程被改变了。
3. 影响等级必须由因果链推出，不许为了让剧情热闹而拔高。因果上够不到主角的事件，impact_level 只能是 none。
4. 如果本轮事件只是重复上轮信息、没有实质推进，就换一个。`,
    },
];

export const DEFAULT_CONFIG = {
    cfgVersion: 8,               // 配置结构版本，用来做一次性迁移
    enabled: false,
    autoMode: 'manual',          // manual | auto | interval
    autoInterval: 5,
    moduleCount: 6,              // 每轮后台镜头数（同时存在的事件上限）
    advanceCount: 0,             // 每次最多推进几条已有事件；0 = 不限（全部推进）
    eventWordMin: 100,
    eventWordMax: 600,
    eventGuide: '',              // 只对"事件"生效的额外写法要求
    npcUpdateCount: 6,           // 每次最多更新几个角色档案
    // 角色档案字段的字数下限／上限。
    // 只有"写得出来内容"的字段才受下限约束（内心、短期、长期、状态、健康、疲劳、
    // 立场、承诺、人情、秘密），态度词/情绪词/地名/两个 0-100 数值不受下限约束 ——
    // 它们是结构件，硬凑 60 字会把「态度：亲近（78）」这个形状写散。
    npcFieldMin: 60,
    npcFieldMax: 200,
    npcGuide: '',                // 只对"角色"生效的额外写法要求
    impactMode: 'strong',        // off | normal | strong
    oocGuard: true,              // 防 OOC：角色态度必须从角色卡/正文/上一轮档案推出来
    consistency: true,           // 角色一致性：口吻像这个人 / 内心第一人称 / 想法对得上态度 / 想法挂钩刚发生的事
    conflictBias: 'balanced',    // balanced（生活为主，冲突自然发生）| dramatic（允许更多冲突）| peaceful（本轮不制造新冲突）
    // v13：推演节奏记账（详见 lib/pacing.js）。0 = 不限。
    paceGuard: true,             // 关掉就完全不记账、不降级，回到 0.9.3 的行为
    paceHighPerDay: 3,           // 同一个世界日里最多几起「高影响」事件（极高也算在里面）
    paceFallbackTurns: 10,      // 抽不出日期时（轻小说/同人常见）每几轮清一次账，0=不清
    paceCriticalPerDay: 1,       // 同一个世界日里最多几起「极高影响」事件
    worldbook: true,             // 读角色卡绑定的世界书 + 全局选中的世界书，本轮命中的全部用上
    maxInjectModules: 8,
    maxUrgentEvents: 3,
    injectPosition: 0,           // 0=IN_PROMPT(末尾) 2=BEFORE_PROMPT(开头)
    injectDepth: 0,
    chatHistoryTurns: 10,        // 推进时读最近几「轮」正文（1 轮 = 你一句 + 角色一句）；0 = 全部
    // ---- 正文读多少字（v0.5.6 加，v0.5.7 简化）----
    // 只有这一个数字：单条消息最多读多少字。0 = 有多少读多少。
    // 总量不用再单独设 —— 「读几轮」× 每条上限 本身就是有界的。
    // （v0.5.6 曾经多一个「每轮按多少字预留」来卡总量，用户原话「单条上限就是
    //   单条上限，设置个数值，超过就超过，少了就这样，配合读几轮，为什么要弄得那么复杂」，
    //   所以把它删了。）
    chatMessageMax: 3000,
    apiType: 'current',          // current | custom
    responseLength: 1200,        // 用当前 API 时的输出 token 预算；0 = 跟随预设
    customApi: {
        baseUrl: '',
        apiKey: '',
        model: '',
        temperature: '',
        maxTokens: '',
    },
    dice: {
        enabled: true,
        intervalMin: 4,
        intervalMax: 10,
        difficulty: 'normal',    // relaxed | normal | hard | extreme
        log: [],
    },
    think: {
        enabled: false,
        modules: DEFAULT_THINK_MODULES,
    },
    graph: {
        enabled: true,
    },
    userGuide: '',
    // ---- 破限（v0.5.0 起；v0.6.0 拆成一堆独立开关）----
    // 只管「我们把话发出去」这一刻：清洗越狱腔措辞 + 给敏感词打码 + 可选转义/填充，
    // 出站后再把码删干净。总开关关掉 = 完全恢复原样，一个字符都不改。
    breach: true,
    // 措辞清洗（"破甲"）：把容易触发审核的元语言改写成中性说法。
    //   basic = 9 条（v0.5.0 那版原样）
    //   pro   = 约 40 条，补上"模式声明/审查声明/越狱指令/无限制声明"整类
    //   aggressive = 约 90 条，再加身份置换、禁止拒答、免责声明这类长句
    // 默认 pro：只匹配元语言，不碰剧情描写，正常叙述几乎不会命中。
    breachCleanLevel: 'pro',
    breachCleanJailbreak: true,  // 越狱腔那一类（basic/pro/aggressive 都算在它里面）
    breachCleanRoute: true,      // 防路由那类：零宽字符、残留注入块、"输出思维链"改写
    breachCustomRules: '',       // 自定义清洗，一行一条「原词 → 改成」
    // 敏感词打码
    breachMask: true,
    // 打码风格（v0.7.0 新增 zhuyin）：
    //   plain    在词中间插隔离符 ¦，几乎不涨 token，模型按字形仍读得出
    //   codepoint 整词换成 ⟦U:XXXX⟧，最狠，但每个字多花 3 倍 token
    //   zhuyin   整词换成注音（ㄨㄟˋ ㄔㄥˊ …），分词器同样认不出，token 只涨一点点
    // 老配置只有 breachMaskCodepoint 布尔：它仍被读（true 等价于选 codepoint），
    // 但一旦用户在破限页选过风格，就以 breachMaskStyle 为准。
    breachMaskStyle: 'plain',
    breachMaskCodepoint: false,  // 兼容老配置用；等价于 breachMaskStyle='codepoint'
    breachWords: '',             // 自定义词表，一行一个（或逗号分隔）；和内置词表合并
    // 输入编码方式：一个四选一，决定"发出去的字长什么样"。
    //   off      什么都不编码（打码退回插隔离符 ¦）
    //   literal  整包转义 \uXXXX     ≈ 3 token/字
    //   compact  码点转义 ⟦U:XXXX⟧   ≈ 4 token/字  ← v0.6.0 曾把它当默认，撑到 126 万 token 被 400
    //   zhuyin   注音：只把命中敏感词的词换成注音（不是整段转义），≈ 2 token/字 ← v0.7.0
    //
    // 用户拍板（m09573）：照双马尾的插件页来，「注音就是注音」，不要既有注音打码又有注音转义。
    // 所以这个开关是**唯一入口**：选注音 = 敏感词换注音、其余原样；选整包/码点 = 整段转义、
    // 敏感词也一并换码点。breachEscape / breachMaskStyle 由它派生，不再单独暴露给用户。
    breachInputMode: 'off',
    // 输入转义：把世界书段/聊天正文段整段转码。默认关。（由 breachInputMode 派生）
    //   literal  \uXXXX     ≈ 3 token/字
    //   compact  ⟦U:XXXX⟧   ≈ 4 token/字  ← v0.6.0 默认这个，曾把请求撑到 126 万 token 被 400
    //   zhuyin   ㄓㄨㄥ      ≈ 2 token/字  ← 同样藏住，最省，推荐
    breachEscape: 'off',         // 'off' | 'literal' | 'compact' | 'zhuyin'
    breachEscapeWorldbook: true,
    breachEscapeHistory: true,
    // 中性填充：正文前面塞一段与剧情无关的文字当噪音。token 直接涨这么多，默认关。
    breachPadding: false,
    breachPaddingChars: 6000,
    breachPaddingText: '',
    // 输出侧小修：有的上游会吞掉开头的 <think> 只回 </think>，导致 JSON 前面多一段。
    breachThinkRepair: true,
    // ---- 思考控制（v0.7.0）----
    // 只对「自定义接口」这条路径生效（酒馆自己的 generateRaw 不给我们改这些的入口）。
    // thinkLevel：这一轮允许上游花多少思考预算。
    //   'off' 关掉思考、'low'/'medium'/'high' 三档、'auto' 什么都不发（听上游默认）。
    //   落地成请求体的 reasoning_effort，以及 Gemini 形状的 generationConfig.thinkingConfig。
    // 默认 low：照双马尾插件页的默认值（用户 m09573 明确要求对齐）。
    thinkLevel: 'low',
    // nativeThinking：要不要带原生思考字段。
    //   'follow' = 什么都不改；'allow' = 局部关掉但保留字段；'forbid' = 彻底不发。
    //   forbid 时会删掉 thinking / thinking_budget / thinkingConfig 等字段，
    //   并追加一句「不要花思考预算」的英文头（与双马尾插件同一套做法）。
    // 默认 forbid：同样照双马尾插件页（它 2.2 原生思考默认就是「禁止」）。
    nativeThinking: 'forbid',
    // ---- 跟随当前预设（v0.9.0，用户 m10203 拍板）----
    // 旧的破限开关全部作废：用户的原话是「我之前的全部的破限和页面的单独开关就去了吧，
    // 用这个替代」。原因是那些开关只改「发出去的字长什么样」，不解决「模型肯不肯写」；
    // 而真正让酒馆那边不拒答的，是他预设里的几段文本 + 把正文塞进函数工具。
    //
    // followPreset：总开关。开 = 从当前预设里读那几段拼进我们自己的请求。
    followPreset: false,
    // presetPersona：带上预设里的身份/免责段（A）。
    presetPersona: true,
    // presetTurns：把预设里的「上下文构造」示范对话拆成真消息放进 messages（B）。
    presetTurns: true,
    // useToolOutput：强制模型把结果塞进 submit_world 函数工具的参数里（C，核心）。
    // 上游不认 tools 时自动脱掉重试一次，并把结果如实标成「工具没用上」。
    useToolOutput: true,
    // outputEncode：让模型把这轮里可能被拦的词写成 \uXXXX（D，旧「防截断」1.0 那套）。
    // 收到后无条件还原，所以正文里不会出现 \u 字样。
    outputEncode: false,
    // ---- 结构化输出（v0.5.0）----
    // 让酒馆把 JSON 形状当硬约束传下去（generateRaw 原生支持 jsonSchema）。
    // 上游不认时自动退回纯文本，只退一次。
    //
    // v0.5.5 起默认**关**：用户的中转（谷歌 PG 反代）连非流式的 response_format 都不认，
    // 每次都得走回退、白花一次请求；而且它跟 stream 同时出现时更容易被直接掐断。
    // 要用的人自己开。
    jsonSchema: false,
    // ---- 流式输出（v0.5.5）----
    // 谷歌 PG 反代对非流式有约 120 秒硬超时：全程没有一个字节流过连接，
    // 两分钟一到就断（用户实测稳定 122 秒失败）。流式每吐一个字都在喂空闲计时器。
    // 默认开；关掉后回到"一次拿到整段"的老行为。
    stream: true,
    // ---- 「本轮看到了什么」的快照（v0.5.4 有，v0.5.5 起默认关）----
    // 关着的时候连存都不存（不是存了不显示），保证一点开销都没有。
    inputPeek: false,
    exclusionTags: [
        { start: '<fox_tip>', end: '</fox_tip>' },
        { start: '<fox_selc>', end: '</fox_selc>' },
    ],
};

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

/** 把外部读进来的配置规整成可信形状。任何不认识的值都退回默认。 */
export function normalizeConfig(raw) {
    const base = deepClone(DEFAULT_CONFIG);
    const src = (raw && typeof raw === 'object') ? raw : {};
    const cfg = { ...base, ...src };

    // v1 的 advanceCount 存在但从来没被用过（默认 2）。升到 v2 后它开始真的生效，
    // 若沿用旧值，老用户会突然变成"每次只推进 2 条"。所以老配置一律迁移成 0=不限。
    const oldCfg = Number(src.cfgVersion) < 2;
    // v3 把角色字段上限的默认值从 60 抬到 200。老配置里如果还是 60（或更小），
    // 说明它其实从没被手动调过 —— 直接跟着新默认走；手动调大过的保持原样。
    const oldCfgV3 = Number(src.cfgVersion) < 3;
    // v4：世界书不再有字数上限（用户要求"不想设置什么上限和字数了"），
    // 改为读本轮命中的全部；聊天历史从"几条"改成"几轮"。
    const oldCfgV4 = Number(src.cfgVersion) < 4;
    // v5：新增破限（breach）与结构化输出（jsonSchema）两个开关。老配置没有 → 走默认（都开）。
    // v6：新增流式输出（stream，默认开）与「查看本轮输入」（inputPeek，默认关）；
    //     同时把 jsonSchema 的默认值从开翻成关（用户的中转不认它，每次白花一次请求）。
    const oldCfgV6 = Number(src.cfgVersion) < 6;
    // v7：把「每条消息最多 320 字」这个写死值做成可调的 chatMessageMax。
    // v8：删掉 v7 临时加的 chatTurnBudget（用户要求「别弄得那么复杂」）。
    // v9：破限从「一个开关」拆成一组独立开关（清洗档位/防路由/打码风格/转义/填充/思考修补）。
    //     老配置没有这些键 → 全部走默认，行为与 v0.5.8 等价（pro 档 40 条是唯一变化，
    //     由 breachCleanLevel 的默认值带来；想退回原样把档位选 basic 即可）。
    // v10：打码加第三种风格 zhuyin（注音），转义也加 zhuyin 档（token 只有码点版的 1/3）；
    //      另加 thinkLevel / nativeThinking 两个思考控制开关（默认都不介入）。
    // v11：照双马尾插件页对齐 —— ① 输入编码收成一个四选一 breachInputMode
    //      （「注音就是注音」，不再同时暴露"注音打码"和"注音转义"两套）；
    //      ② 思考等级默认 low、原生思考默认 forbid（双马尾插件页 2.1/2.2 就是这个）。
    // v12：破限整页换成「跟随当前预设」（用户 m10203：旧的全部去掉，用这个替代）。
    //      新增 followPreset / presetPersona / presetTurns / useToolOutput / outputEncode。
    //      旧的 breach* 键保留读入（guard.js 还在用），但面板不再暴露任何一项。
    // v13：推演节奏记账。用户原话："一天能出三四个事儿，什么都和我对着来，你不觉得这种推进很无聊吗"。
    //      光靠提示词叮嘱没用（模型看不见上一轮数了几个），所以在引擎层真的记账、超预算降级。
    cfg.cfgVersion = 14;

    cfg.enabled = src.enabled === true;
    cfg.autoMode = ['manual', 'auto', 'interval'].includes(src.autoMode) ? src.autoMode : 'manual';
    cfg.autoInterval = clampInt(src.autoInterval, 1, 99, 5);
    cfg.moduleCount = clampInt(src.moduleCount, 1, 24, 6);
    cfg.advanceCount = clampInt(oldCfg ? 0 : src.advanceCount, 0, 24, 0);
    // v13：节奏记账。老配置没有这三个键 → 走默认（记账开、每天 3 起高影响 / 1 起极高）。
    cfg.paceGuard = src.paceGuard !== false;
    cfg.paceHighPerDay = clampInt(src.paceHighPerDay, 0, 12, 3);
    cfg.paceCriticalPerDay = clampInt(src.paceCriticalPerDay, 0, 6, 1);
    cfg.paceFallbackTurns = clampInt(src.paceFallbackTurns, 0, 200, 10);
    cfg.eventWordMin = clampInt(src.eventWordMin, 20, 3000, 100);
    cfg.eventWordMax = clampInt(src.eventWordMax, cfg.eventWordMin, 5000, 600);
    cfg.eventGuide = String(src.eventGuide ?? '');
    cfg.npcUpdateCount = clampInt(src.npcUpdateCount, 0, 24, 6);
    cfg.npcFieldMin = clampInt(src.npcFieldMin, 0, 500, 60);
    const rawNpcMax = oldCfgV3 && Number(src.npcFieldMax || 0) <= 60 ? 200 : src.npcFieldMax;
    cfg.npcFieldMax = clampInt(rawNpcMax, 10, 2000, 200);
    cfg.npcGuide = String(src.npcGuide ?? '');
    cfg.impactMode = ['off', 'normal', 'strong'].includes(src.impactMode) ? src.impactMode : 'strong';
    // 这两个是 v0.4.4 新增的。老配置里没有它们 → 走默认（防 OOC 默认开，冲突默认"生活为主"）。
    cfg.oocGuard = src.oocGuard !== false;
    // v0.4.5 新增：角色一致性、世界书。老配置没有 → 默认开。
    cfg.consistency = src.consistency !== false;
    cfg.worldbook = src.worldbook !== false;
    // v0.4.7：世界书的字数上限与「不限」开关都取消了 —— 用户明确说「我不想设置什么
    // 上限和字数了，他默认选择我开启的全局和角色卡的世界书，按照本轮的绿灯触发」。
    // 酒馆自己按上下文比例给世界书留的预算仍然生效，我们不再额外砍一刀。
    cfg.conflictBias = ['balanced', 'dramatic', 'peaceful'].includes(src.conflictBias) ? src.conflictBias : 'balanced';
    cfg.maxInjectModules = clampInt(src.maxInjectModules, 1, 50, 8);
    cfg.maxUrgentEvents = clampInt(src.maxUrgentEvents, 1, 10, 3);
    cfg.injectPosition = [0, 2].includes(src.injectPosition) ? src.injectPosition : 0;
    cfg.injectDepth = clampInt(src.injectDepth, 0, 99, 0);
    // v0.4.7：原来是 chatHistoryLimit（按「条」算，默认 10 条 = 5 轮，常常读不到几轮）。
    // 用户要的是「能自定义他读多少轮」，所以改成按「轮」算：1 轮 = 你一句 + 角色一句。
    // 老配置里的 chatHistoryLimit 按「条」迁过来，除以 2 折成轮数，至少 1 轮。
    if (oldCfgV4 && src.chatHistoryTurns === undefined && src.chatHistoryLimit !== undefined) {
        const oldLimit = Number(src.chatHistoryLimit);
        cfg.chatHistoryTurns = Number.isFinite(oldLimit) && oldLimit > 0
            ? Math.max(1, Math.round(oldLimit / 2))
            : 0;
    } else {
        cfg.chatHistoryTurns = clampInt(src.chatHistoryTurns, 0, 200, 10);
    }
    // v0.5.6：正文读多少字。0 = 不限制。
    // 单条上限设 3000 是"正常人一条正文写不到这么长，超过内多半是粘了一大段设定"，
    // 真不想限制就填 0。v0.5.7 起不再有「每轮预留总量」那个数字 —— 用户要求简单：
    // 单条上限只管单条，总量由「读几轮」和它相乘自然有界。
    cfg.chatMessageMax = clampInt(src.chatMessageMax, 0, 200000, 3000);
    // v0.5.7：chatTurnBudget（每轮预留总量）已删除。老配置里可能还留着这个键，
    // 拼 cfg 时它会被 {...base, ...src} 原样带进来 —— 必须显式删掉，
    // 否则界面上会以为它还在、测试也测得出「删干净了没有」。
    delete cfg.chatTurnBudget;
    cfg.apiType = src.apiType === 'custom' ? 'custom' : 'current';
    cfg.responseLength = clampInt(src.responseLength, 0, 8000, 1200);
    cfg.customApi = { ...base.customApi, ...(src.customApi || {}) };
    for (const k of ['baseUrl', 'apiKey', 'model', 'temperature', 'maxTokens']) {
        cfg.customApi[k] = String(cfg.customApi[k] ?? '');
    }
    cfg.userGuide = String(src.userGuide ?? '');
    // v0.5.0：破限。用 `!== false`（默认开），关掉必须显式 false。
    cfg.breach = src.breach !== false;
    cfg.breachWords = String(src.breachWords ?? '');
    // v0.6.0：破限拆成一组独立开关。每一条都"缺失走默认、关掉必须显式"。
    cfg.breachCleanLevel = ['basic', 'pro', 'aggressive'].includes(src.breachCleanLevel) ? src.breachCleanLevel : 'pro';
    cfg.breachCleanJailbreak = src.breachCleanJailbreak !== false;
    cfg.breachCleanRoute = src.breachCleanRoute !== false;
    cfg.breachCustomRules = String(src.breachCustomRules ?? '');
    cfg.breachMask = src.breachMask !== false;
    cfg.breachMaskStyle = ['plain', 'codepoint', 'zhuyin'].includes(src.breachMaskStyle)
        ? src.breachMaskStyle
        : (src.breachMaskCodepoint === true ? 'codepoint' : 'plain');
    cfg.breachMaskCodepoint = cfg.breachMaskStyle === 'codepoint';
    // v0.8.0：输入编码收成一个四选一（用户要求「注音就是注音」，不要两套）。
    // 老配置没有这个字段，就由已有的 breachEscape 反推，保持行为不变。
    const rawInputMode = ['off', 'literal', 'compact', 'zhuyin'].includes(src.breachInputMode)
        ? src.breachInputMode
        : (['off', 'literal', 'compact', 'zhuyin'].includes(src.breachEscape) ? src.breachEscape : 'off');
    cfg.breachInputMode = rawInputMode;
    // 转义与填充默认关：它们会显著增加 token（中转是按量计费的），必须自愿打开。
    // v0.8.1 更正：注音这一档**也是**整段转义，不只是词级替换。
    // v0.8.0 曾把它降级成「只把敏感词换注音、其余原样发出去」，结果破限明显变弱
    // （用户实测 m09795「这个破不了了」）。整段注音才藏得住整段正文，代价是 token 翻倍，
    // 但注音本身是三种转义里最省的（≈2 token/字，码点是 ≈4），所以它仍然是推荐档。
    cfg.breachEscape = ['literal', 'compact', 'zhuyin'].includes(rawInputMode) ? rawInputMode : 'off';
    // 顺带把词级打码也换成注音：整段已经转成注音了，命中词再插 ¦ 反而更花。
    if (rawInputMode === 'zhuyin') cfg.breachMaskStyle = 'zhuyin';
    cfg.breachEscapeWorldbook = src.breachEscapeWorldbook !== false;
    cfg.breachEscapeHistory = src.breachEscapeHistory !== false;
    cfg.breachPadding = src.breachPadding === true;
    cfg.breachPaddingChars = clampInt(src.breachPaddingChars, 200, 60000, 6000);
    cfg.breachPaddingText = String(src.breachPaddingText ?? '');
    cfg.breachThinkRepair = src.breachThinkRepair !== false;
    // v0.7.0：思考控制。v0.8.0 起默认对齐双马尾（low + 禁原生思考）。
    // 老配置里存着 'auto'/'follow' 的多半只是当年的默认值，不是用户选择，
    // 所以升到 v11 时统一改成新默认一次；之后用户自己改就会把 cfgVersion 提上去，不再被覆盖。
    const oldCfgV11 = Number(src.cfgVersion) < 11;
    cfg.thinkLevel = oldCfgV11
        ? 'low'
        : (['off', 'low', 'medium', 'high', 'auto'].includes(src.thinkLevel) ? src.thinkLevel : 'low');
    cfg.nativeThinking = oldCfgV11
        ? 'forbid'
        : (['follow', 'allow', 'forbid'].includes(src.nativeThinking) ? src.nativeThinking : 'forbid');
    // v0.9.0：跟随当前预设。上面几个旧破限开关不再出现在面板上，
    // 但 guard.js 仍会读它们 —— 用户要求「用这个替代」，所以把它们统一关掉，
    // 免得老配置里残留的 breachMask/breachEscape 继续偷偷改字，和预设那套叠在一起。
    cfg.breach = false;
    cfg.breachMask = false;
    cfg.breachEscape = 'off';
    cfg.breachPadding = false;
    cfg.breachCleanJailbreak = false;
    cfg.breachCleanRoute = false;
    // 新的五项。缺字段时走默认：总开关关、子项按「预设优先」预设成开，
    // 这样用户一打开总开关就有一套能用的组合，不用逐项点。
    cfg.followPreset = src.followPreset === true;
    cfg.presetPersona = src.presetPersona !== false;
    cfg.presetTurns = src.presetTurns !== false;
    cfg.useToolOutput = src.useToolOutput !== false;
    cfg.outputEncode = src.outputEncode === true;
    // v0.5.5：流式输出默认开、「查看本轮输入」默认关、结构化输出默认关。
    // 这三条都要求"字段缺失时走新默认"，所以不能用 `!== false` 蒙 —— 那样
    // 老配置（根本没这几个字段）会拿到相反的方向。
    cfg.stream = src.stream !== false;
    cfg.inputPeek = src.inputPeek === true;
    // 结构化输出：v0.5.0–0.5.4 的默认值是「开」，所以老配置里存着 true 多半只是
    // 当年的默认值，不是用户的选择。升到 v6 时统一按新默认关掉一次；用户要是
    // 真想要，再打开就会把 cfgVersion 提上去，以后不再被改。
    cfg.jsonSchema = oldCfgV6 ? false : src.jsonSchema === true;

    const dice = { ...base.dice, ...(src.dice || {}) };
    dice.enabled = dice.enabled !== false;
    dice.intervalMin = clampInt(dice.intervalMin, 1, 99, 4);
    dice.intervalMax = clampInt(dice.intervalMax, dice.intervalMin, 99, 10);
    dice.difficulty = ['relaxed', 'normal', 'hard', 'extreme'].includes(dice.difficulty) ? dice.difficulty : 'normal';
    dice.log = Array.isArray(dice.log) ? dice.log.slice(-30) : [];
    cfg.dice = dice;

    const think = { ...base.think, ...(src.think || {}) };
    think.enabled = think.enabled === true;
    think.modules = Array.isArray(think.modules) && think.modules.length
        ? think.modules.map((m, i) => ({
            id: String(m?.id || `mod_${i}`),
            name: String(m?.name || `模块 ${i + 1}`),
            enabled: m?.enabled !== false,
            content: String(m?.content || ''),
        }))
        : deepClone(DEFAULT_THINK_MODULES);
    cfg.think = think;

    cfg.graph = { enabled: (src.graph || {}).enabled !== false };

    cfg.exclusionTags = Array.isArray(src.exclusionTags)
        ? src.exclusionTags
            .filter(p => p && typeof p === 'object')
            .map(p => ({ start: String(p.start || ''), end: String(p.end || '') }))
            .filter(p => p.start || p.end)
        : deepClone(base.exclusionTags);

    return cfg;
}

/**
 * 把「读最近几轮」换算成「取最近多少条聊天记录」。
 *
 * 酒馆的 ctx.chat 是一条条消息：用户一句 + 角色一句 = 2 条 = 1 轮。
 * 但真实聊天里角色可能连着说几句（一次回复被拆成多条），所以不能死按 ×2 算 ——
 * 那样用户设 10 轮、实际只能看到 5 次来回。这里改成「从末尾往前数切换次数」：
 * 数到第 N 次「发话人变了」就算满 N 轮，这样无论角色一次说几句都不会缩水。
 *
 * @param {object} ctx 酒馆上下文
 * @param {number} turns 轮数；0 或负数 = 全部
 * @returns {number} 要取的条数；返回 Infinity 表示全部
 */
export function turnsToMessages(ctx, turns) {
    const n = Math.max(0, Math.floor(Number(turns) || 0));
    if (n <= 0) return Infinity;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (!chat.length) return 0;
    // 一轮 = 用户说一句 + 角色回一段。所以从末尾往前数「用户发话」的条数，
    // 数到第 n 条用户消息，从它那儿开始切 —— 后面角色的回复自然全带上。
    // 这样即使角色一次连说好几句，也不会被算成多轮而缩水。
    let users = 0;
    let i = chat.length - 1;
    for (; i >= 0; i--) {
        if (chat[i]?.is_user) {
            users++;
            if (users >= n) break;
        }
    }
    // 整段聊天里用户发话不足 n 条（或一条都没有）：全给
    if (i < 0 || users < n) return chat.length;
    return chat.length - i;
}

let ctxRef = null;

export function bindContext(context) {
    ctxRef = context;
}

export function loadConfig() {
    const ctx = ctxRef || globalThis.SillyTavern?.getContext?.();
    if (!ctx) return deepClone(DEFAULT_CONFIG);
    if (!ctx.extensionSettings[EXT_NAME]) {
        ctx.extensionSettings[EXT_NAME] = deepClone(DEFAULT_CONFIG);
    }
    return normalizeConfig(ctx.extensionSettings[EXT_NAME]);
}

export function saveConfig(cfg) {
    const ctx = ctxRef || globalThis.SillyTavern?.getContext?.();
    if (!ctx) return;
    ctx.extensionSettings[EXT_NAME] = cfg;
    ctx.saveSettingsDebounced?.();
}
