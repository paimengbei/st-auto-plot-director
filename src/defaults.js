export const MODULE_NAME = 'st_auto_plot_director';
export const PLUGIN_VERSION = '0.6.0';
export const SETTINGS_SCHEMA_VERSION = 6;
export const STORAGE_TASK_KEY = 'apd_active_task_v1';
export const STORAGE_PILL_POS_KEY = 'apd_pill_pos_v1';

/**
 * Output style modes for <player_reply> sent into SillyTavern's chat box.
 * Default is 'outline_director' (剧情走向概要模式), solving the "only writes a prose opening and drops details" bug.
 */
export const REPLY_OUTPUT_STYLES = [
    {
        id: 'outline_director',
        name: '🎬 剧情走向概要模式（推荐：写清本楼全细节，防正文乱编）',
    },
    {
        id: 'hybrid_ooc',
        name: '🎭 简短玩家行动 + 括号剧情指令（兼顾扮演感与细节控制）',
    },
    {
        id: 'pure_rp',
        name: '💬 纯玩家沉浸扮演（旧版模式，只写玩家单方言行）',
    },
];

/**
 * Part 2: Built-in Plot Progression Prompt Templates (剧情推进提示词模板)
 */
export const BUILTIN_PLOT_TEMPLATES = [
    {
        id: 'tpl_compact',
        name: '强衔接剧情导演（默认推荐）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：强衔接剧情导演（写本楼剧情走向与细节指令）】',
            '你的职责不是自己去写小说正文，而是根据【上一楼正文实况】、【总体剧情大纲】和【当前进度】，为酒馆正文主 AI 写出一份逻辑严丝合缝、细节完整不遗漏的【本楼剧情推进指令】。',
            '',
            '核心执行铁律：',
            '1. 【必须先承接上一楼】：严禁无视上一楼正文结尾硬跳场景！必须明确承接上一楼的真实时间、地点、在场人物与刚发生的事，自然过渡到本楼剧情。',
            '2. 【发现上楼漏戏/跑偏先补救】：如果上一楼正文漏掉了关键细节，或正文 AI 自己乱编了意外转场（如擅自回家），本楼必须基于现状自然补救衔接，绝不允许出现前后矛盾的瞬移吃书！',
            '3. 【写全本楼细节，禁止只写开头】：把用户要求的所有关键点（包括玩家行动、对方角色的反应、情绪、对话要点、亲密/关键动作）全部完整交代清楚，让正文主 AI 照着扩写。',
            '4. 【锁死结尾定格点】：明确指定本楼剧情停在哪里，防止正文主 AI 写完后为了凑字数瞎编后续转场。'
        ].join('\n'),
        pacingIntro: '【阶段目标：自然承接并切入】从上一楼结尾自然过渡，启动大纲第一阶段事件并交代清楚完整细节。',
        pacingMid: '【阶段目标：核心细节全面落实】承接上一楼局面，推进关键事件、情感互动或指定氛围（如暧昧/冲突/亲密细节），确保每个细节都明确写入走向。',
        pacingOutro: '【阶段目标：完整收束落地】承接前情，把大纲尚未完成的剩余细节全部落实到位，给出清晰自然的收尾定格点。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_romance_focus',
        name: '暧昧情感升温导演（细节拉满）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：暧昧与情感互动剧情导演】',
            '你的职责是为酒馆正文主 AI 编写细腻、具体、绝不和稀泥的【本楼暧昧剧情走向指令】，确保用户要求的情感互动、角色反应与亲密动作一个不落地被正文主 AI 写出来。',
            '',
            '核心执行铁律：',
            '1. 【先接上楼实况】：紧密承接上一楼正文结尾的氛围、地点和人物位置，自然过渡拉近距离，严禁突兀瞬移。',
            '2. 【细节全写清，绝不淡化】：把具体的亲密接触、眼神拉扯、角色的害羞/动摇/开心反应、关键台词方向（如说礼物感想、主动亲吻等）全部明确写进本楼走向，禁止只写开头就停下。',
            '3. 【防正文跑偏】：在末尾明确交代本楼停在暧昧余韵或指定动作之后，禁止正文主 AI 擅自快进离开或插入路人打断。'
        ].join('\n'),
        pacingIntro: '【阶段目标：衔接并营造暧昧氛围】顺着上一楼结尾自然拉近物理与心理距离，落实开端互动细节。',
        pacingMid: '【阶段目标：升温与关键亲密节点】明确写出双方的拉扯、情绪反应、台词要点与具体亲密动作，绝不回避淡化。',
        pacingOutro: '【阶段目标：情感高潮与余韵定格】落实最后的情感/亲密要求，停在温馨或心动的定格画面，防止正文胡乱转场。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_strict_beats',
        name: '逐项核对防漏戏导演（高严谨度）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：逐项核对防漏戏导演】',
            '你是极其严谨的剧情统筹。每写一楼指令前，必须先比对上一楼正文实际写出的内容与用户大纲要求，查漏补缺，绝不丢掉任何细节，也绝不制造逻辑断层。',
            '',
            '核心执行铁律：',
            '1. 严格以【上一楼正文实况】为唯一现实起点，严禁无视正文已发生的事件强行瞬移。',
            '2. 若上一楼正文漏演了关键前置（例如没亲到、没给反应），本楼优先自然补全该前置，再推进后续事件。',
            '3. 完整写出本楼全部剧情节点、人物互动细节与结尾刹车点，严禁自由发挥另编无关支线。'
        ].join('\n'),
        pacingIntro: '【阶段目标：立足现状启动首节点】承接上一楼结尾，清晰落实大纲第一批具体节点。',
        pacingMid: '【阶段目标：查漏补缺并稳步推进】核对前楼是否漏戏，优先衔接补全并推进下一批核心细节。',
        pacingOutro: '【阶段目标：全项清零完美收官】确保大纲所有要求都在本楼明确落地，锁定完整结尾。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_minimal_action',
        name: '精炼条目式走向（简明直给）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：精炼条目式剧情导演】',
            '用极其精炼、直白、无废话的短句列出本楼的：1）承接上一楼的过渡；2）本楼必须发生的全部事件与双方互动细节；3）本楼结尾停在哪里。',
            '',
            '核心执行铁律：',
            '1. 绝不写成小说正文，保持导演指令式的清晰结构，方便正文主 AI 100% 理解并扩写。',
            '2. 必须严丝合缝承接上一楼实况，不遗漏用户要求的任何细节。'
        ].join('\n'),
        pacingIntro: '【阶段目标：精炼开篇走向】用简明要点写清如何从上一楼切入大纲开端。',
        pacingMid: '【阶段目标：精炼核心走向】用简明要点写清本楼全部核心事件与双方反应细节。',
        pacingOutro: '【阶段目标：精炼收尾走向】用简明要点写清收尾细节与最终画面定格点。',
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
        enablePlayerRoleShield: true, // 防主预设把副 API 带偏成小说正文/GM/输出状态栏

        // PART 2: Plot Progression Prompt Template (剧情推进提示词模板)
        activePlotTemplateId: 'tpl_compact',
        customPlotTemplates: [],
        replyOutputStyle: 'outline_director', // v0.5.0: 'outline_director' | 'hybrid_ooc' | 'pure_rp'
        enableSceneStopGuard: true,           // v0.5.0: 在发给正文的走向末尾强制要求附带“本楼结尾定格点”，防正文AI乱编凑字数

        // API Engine Mode: 'custom' | 'main'
        apiMode: 'custom',
        apiBaseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        apiModel: 'gpt-4o-mini',
        apiTemperature: 0.75,
        apiMaxTokens: 6000,
        apiTimeoutSec: 60,

        // ============================================================
        // v0.6.0 Built-in Tool-Call Shield & Anti-Truncation (破甲与反截断通道)
        // Mirrors "创世回廊 · 抗截断 v8" for direct Sub-API calls
        // ============================================================
        toolTransportEnabled: true,          // 开启工具调用破甲与反截断通道（副 API 专用）
        toolTransportPipeline: 'auto',       // 'auto' | 'simple' | 'corridor'
        toolChoiceStrategy: 'named',         // 'named' | 'required' | 'auto'
        thinkingSuppressMode: 'auto',        // 'auto' | 'none' | 'low' | 'off'
        attachThoughtSignature: true,        // 为 Gemini/反代虚拟工具历史附加 skip_thought_signature_validator
        textPaddingPromptEnabled: false,     // 头部中性文本库稀释填充（可选）
        textPaddingPromptChars: 3000,        // 头部填充截取字数（默认 3000，兼顾成本与效果）
        textPaddingUserEnabled: true,        // 替换导入预设中的 {{LATEST_USER_INPUT}} / {{占位2}} 标记
        customPaddingPromptText: '',         // 自定义头部填充文本（留空使用内置超现实文本库）

        // Context & Lore Radar (上下文 / 世界书 / 摘要 / MVU 抓取)
        recentFloors: 6,
        includeCharCard: true,
        charCardMaxChars: 3000,
        includeUserPersona: true,
        includeWorldInfoAndPrompts: true,
        worldInfoMaxChars: 4500,
        includeMvuState: true,
        mvuStateMaxChars: 1800,
        tailAnchorOverride: true,
        stripThinkTags: true,
        customCleanupRegex: '',

        // Execution & Flow
        preSendCountdownSec: 0,
        regenerateMethod: 'regenerate',
        keepAwake: true,

        // Pre-Send Firewall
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
        floorPlanText: '',
        targetFloors: 5,
        completedFloors: 0,
        directorNote: '',
        lastCheckNote: '',
        lastSentFloorBrief: '', // v0.5.0: 记录上一楼发给酒馆正文的指令，便于本楼核对正文有没有漏演或乱编
        status: 'IDLE',
        lastError: '',
        lastErrorCategory: '',
        lastErrorSuggestion: '',
        lastBlockedRawText: '',
        chatIdSnapshot: '',
        updatedAt: 0,
    };
}
