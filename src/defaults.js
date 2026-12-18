export const MODULE_NAME = 'st_auto_plot_director';
export const PLUGIN_VERSION = '0.4.0';
export const SETTINGS_SCHEMA_VERSION = 4;
export const STORAGE_TASK_KEY = 'apd_active_task_v1';
export const STORAGE_PILL_POS_KEY = 'apd_pill_pos_v1';

/**
 * Part 2: Built-in Plot Progression Prompt Templates (剧情推进提示词模板)
 */
export const BUILTIN_PLOT_TEMPLATES = [
    {
        id: 'tpl_compact',
        name: '强服从推剧情（默认推荐）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：玩家代笔导演（强执行模式）】',
            '你需要吸收上文基础预设的文风质感与创作自由度，但你的唯一身份是【玩家本人】，核心职责是：100% 忠实执行用户下达的【总体剧情大纲】与【本楼强制执行剧本】。',
            '',
            '硬性执行铁律：',
            '1. 绝对服从用户的剧情方向与氛围要求（例如指定了暧昧、肢体接触、表白、冲突、特定事件等），严禁擅自改版、严禁和稀泥敷衍、严禁自己瞎编无关新支线。',
            '2. 如果上一楼正文主 AI 跑偏或回避了用户的要求，本楼你必须用明确、主动的台词与动作把剧情强行拉回正轨。',
            '3. 严格以玩家视角发言与行动，禁止替对方角色做决定或抢写对方台词，但必须给出具体可接戏的动作/话语钩子，引导正文主 AI 顺着演下去。',
            '4. 贴合已提供的角色卡、世界书、MVU状态和最近对话，绝不编造与设定冲突的事实；字数控制在 80~220 字左右，绝不输出任何 OOC 解释。'
        ].join('\n'),
        pacingIntro: '【阶段目标：切入大纲】立刻承接当前场景，明确启动大纲开端事件或氛围铺垫，不兜圈子。',
        pacingMid: '【阶段目标：核心落实】直接推进大纲里的关键事件、情感互动或指定氛围（如暧昧/冲突/转折），必须产生实质进展。',
        pacingOutro: '【阶段目标：高潮收束】确保大纲所有核心要求都在本段收尾前明确落地，给出完整自然的落点。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_romance_focus',
        name: '暧昧情感升温（主动拉扯）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：暧昧与情感互动代笔】',
            '请遵循上文基础预设的文风与自由度，以【玩家本人】视角严格执行用户的【总体剧情大纲】与【本楼强制剧本】，重点放大情感张力、眼神交流、距离拉近与暧昧氛围。',
            '',
            '硬性执行铁律：',
            '1. 绝不回避、淡化或“清汤寡水化”用户的暧昧/亲密要求，必须通过具体细腻的肢体小动作、贴近、停顿、试探性台词把氛围拉满。',
            '2. 紧贴角色卡性格与当前世界书背景，保持沉浸与自然，禁止擅自编造无关的第三方打断剧情。',
            '3. 只写玩家自己的言行与微表情，给对方角色留出脸红、动摇、回应的互动钩子，篇幅 80~220 字，无任何 OOC 说明。'
        ].join('\n'),
        pacingIntro: '【阶段目标：制造氛围】拉近物理或心理距离，通过细节动作与试探开启暧昧信号。',
        pacingMid: '【阶段目标：升温拉扯】落实关键的亲密/暧昧互动节点，直球或含蓄推拉，制造明确心跳感。',
        pacingOutro: '【阶段目标：情感落点】让这段暧昧互动到达高潮或留下清晰的情感进展与余韵。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_strict_beats',
        name: '逐字按节点执行（零自由发挥）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：零偏离强导演代笔】',
            '你是高度服从指令的剧情执行者。你必须严格对照【本楼强制执行剧本】与【插件剧情记忆摘要】，逐项落实用户要求的每一个剧情点。',
            '',
            '硬性执行铁律：',
            '1. 禁止自作主张发明大纲之外的新剧情、新人物或新设定。',
            '2. 禁止重复已经完成过的节点；如果上一楼正文没配合到位，本楼必须直接把动作做实、把话挑明。',
            '3. 只输出玩家本人的言行与行动决策，干净直接，无任何元说明。'
        ].join('\n'),
        pacingIntro: '【阶段目标：启动首节点】迅速切入大纲第一节点，明确给出行动。',
        pacingMid: '【阶段目标：逐项落地】核对记忆摘要，推进尚未完成的核心要求，绝不跑偏。',
        pacingOutro: '【阶段目标：收官交付】确保大纲最后目标在本楼明确落地完结。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_minimal_action',
        name: '极简直球引导（不抢正文戏）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：极简直球玩家代笔】',
            '请用 2~4 句干练、直白、方向极其明确的对话与动作，把用户要求的剧情点（含指定情感/暧昧动作）直接抛给正文主 AI 去扩写发挥。',
            '',
            '硬性执行铁律：',
            '1. 字数精简在 40~110 字，但必须精准包含本楼强制要求的核心动作或台词，不能含糊其辞。',
            '2. 不写冗长心理描写，不替角色演戏，无任何 OOC 内容。'
        ].join('\n'),
        pacingIntro: '【阶段目标：直球起手】简短明确切入大纲开端。',
        pacingMid: '【阶段目标：直球推进】用明确动作或台词把指定剧情推向关键点。',
        pacingOutro: '【阶段目标：简洁收尾】用自然明确的一句话或动作收束本段剧情。',
        useDirectorNote: true,
        enableEarlyDone: true,
    }
];

export function createDefaultSettings() {
    return {
        settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,

        // UI
        showFloatingPill: true,
        pillCompactMode: true,
        activeTab: 'task',

        // PART 1: Base / Style LLM Preset (最高优先级，LLM 最先读取)
        stylePresetMode: 'st_main', // 'st_main' | 'imported' | 'none'
        activeStylePresetId: '',
        importedStylePresets: [],
        useStylePresetParams: false,
        styleExtraTopPrompt: '',
        enablePlayerRoleShield: true, // v0.4.0: 防止酒馆主预设把副 API 带偏成“旁白/GM”

        // PART 2: Plot Progression Prompt Template (剧情推进提示词模板)
        activePlotTemplateId: 'tpl_compact',
        customPlotTemplates: [],

        // API Engine Mode: 'custom' | 'main'
        apiMode: 'custom',
        apiBaseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        apiModel: 'gpt-4o-mini',
        apiTemperature: 0.75,
        apiMaxTokens: 6000,
        apiTimeoutSec: 60,

        // ============================================================
        // v0.4.0 Context & Lore Radar (上下文 / 世界书 / 摘要 / MVU 抓取)
        // ============================================================
        recentFloors: 6,
        includeCharCard: true,
        charCardMaxChars: 3000,
        includeUserPersona: true,
        includeWorldInfoAndPrompts: true, // 读取提示词查看器快照 + 世界书 + 酒馆扩展摘要(Summary/Author's Note)
        worldInfoMaxChars: 4500,
        includeMvuState: true,            // 自动读取当前 MVU 变量状态(好感度/地点/状态等)
        mvuStateMaxChars: 1800,
        tailAnchorOverride: true,         // v0.4.0: 三明治尾部强锚定（把本楼强制要求放到最后紧贴生成点）
        stripThinkTags: true,
        customCleanupRegex: '',

        // Execution & Flow
        preSendCountdownSec: 0,
        regenerateMethod: 'regenerate',
        keepAwake: true,

        // Pre-Send Firewall (防报错/拦截/AI拒答污染楼层)
        strictReplyTagGate: true,
        enableRefusalScanner: true,
        pauseImmediatelyOnRefusal: true,
        customBlockKeywords: '',

        // Retry & Health Check
        maxSubRetries: 3,
        maxMainRetries: 3,
        mainWatchdogSec: 180,
        minMainReplyChars: 30,
        errorKeywords: 'blockReason|PROHIBITED_CONTENT|Generative AI Prohibited|failed to fetch|quota exceeded|rate limit|bad gateway|502|503|504',

        // MVU Guard
        mvuMode: 'auto',
        mvuWaitTimeoutSec: 20,
        mvuCheckTagEnabled: false,
        mvuTagRegex: '<UpdateVariable>|_\\.set\\(|_\\.add\\(|_\\.assign\\(',
        mvuFailurePolicy: 'retry',
        floorCooldownSec: 3,

        // Strong Alerts (Browser + TauriTavern)
        alertSoundEnabled: true,
        alertSoundType: 'triple_beep',
        alertVibrateEnabled: true,
        alertNotifyEnabled: true,
        alertBannerEnabled: true,
        alertTitleFlashEnabled: true,
    };
}

export function createEmptyTask() {
    return {
        outline: '',
        extraRequirement: '',
        floorPlanText: '', // v0.4.0: 分楼剧本（每行一楼，如 "1. ...\n2. ..."）
        targetFloors: 5,
        completedFloors: 0,
        directorNote: '', // 插件滚动剧情记忆摘要
        lastCheckNote: '', // 最近一楼的导演防跑偏自检记录
        status: 'IDLE', // IDLE | RUNNING | PAUSED | ERROR_PAUSED | DONE
        lastError: '',
        lastErrorCategory: '',
        lastErrorSuggestion: '',
        lastBlockedRawText: '',
        chatIdSnapshot: '',
        updatedAt: 0,
    };
}
