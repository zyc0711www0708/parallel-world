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
    cfgVersion: 3,               // 配置结构版本，用来做一次性迁移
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
    worldbook: true,             // 读角色卡绑定的世界书 + 全局选中的世界书，按当前上下文命中
    worldbookBudget: 3000,       // 世界书注入的字数上限（0 = 不读）
    worldbookUnlimited: false,   // 勾上就不按字数砍，酒馆给多少就全用（酒馆自己有预算，不会真无限）
    maxInjectModules: 8,
    maxUrgentEvents: 3,
    injectPosition: 0,           // 0=IN_PROMPT(末尾) 2=BEFORE_PROMPT(开头)
    injectDepth: 0,
    chatHistoryLimit: 10,        // 0 = 全部历史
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
    cfg.cfgVersion = 3;

    cfg.enabled = src.enabled === true;
    cfg.autoMode = ['manual', 'auto', 'interval'].includes(src.autoMode) ? src.autoMode : 'manual';
    cfg.autoInterval = clampInt(src.autoInterval, 1, 99, 5);
    cfg.moduleCount = clampInt(src.moduleCount, 1, 24, 6);
    cfg.advanceCount = clampInt(oldCfg ? 0 : src.advanceCount, 0, 24, 0);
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
    cfg.worldbookBudget = clampInt(src.worldbookBudget, 0, 20000, 3000);
    // v0.4.6：世界书不设上限的开关。勾上后 worldbookBudget 被忽略（但仍保留原值，
    // 取消勾选就回到原来的字数，不用重新填）。
    cfg.worldbookUnlimited = src.worldbookUnlimited === true;
    cfg.conflictBias = ['balanced', 'dramatic', 'peaceful'].includes(src.conflictBias) ? src.conflictBias : 'balanced';
    cfg.maxInjectModules = clampInt(src.maxInjectModules, 1, 50, 8);
    cfg.maxUrgentEvents = clampInt(src.maxUrgentEvents, 1, 10, 3);
    cfg.injectPosition = [0, 2].includes(src.injectPosition) ? src.injectPosition : 0;
    cfg.injectDepth = clampInt(src.injectDepth, 0, 99, 0);
    cfg.chatHistoryLimit = clampInt(src.chatHistoryLimit, 0, 999, 10);
    cfg.apiType = src.apiType === 'custom' ? 'custom' : 'current';
    cfg.responseLength = clampInt(src.responseLength, 0, 8000, 1200);
    cfg.customApi = { ...base.customApi, ...(src.customApi || {}) };
    for (const k of ['baseUrl', 'apiKey', 'model', 'temperature', 'maxTokens']) {
        cfg.customApi[k] = String(cfg.customApi[k] ?? '');
    }
    cfg.userGuide = String(src.userGuide ?? '');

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
