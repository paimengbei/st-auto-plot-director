export const MODULE_NAME = 'st_auto_plot_director';
export const PLUGIN_VERSION = '0.3.0';
export const SETTINGS_SCHEMA_VERSION = 3;
export const STORAGE_TASK_KEY = 'apd_active_task_v1';
export const STORAGE_PILL_POS_KEY = 'apd_pill_pos_v1';

/**
 * Part 2: Built-in Plot Progression Prompt Templates (剧情推进提示词模板)
 */
export const BUILTIN_PLOT_TEMPLATES = [
    {
        id: 'tpl_compact',
        name: '紧凑推剧情（默认推荐）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：玩家代笔导演】',
            '你需要严格遵循上文基础预设的文风、人称与规则，同时根据【总体剧情大纲】、【当前楼层进度】、【导演进度笔记】和【最近对话】，替玩家写出自然、连贯、直接推动剧情的下一条回复。',
            '',
            '推进要求：',
            '1. 严格以玩家视角发言，禁止替对方角色做决定或抢写对方台词。',
            '2. 紧扣当前进度阶段推进剧情，既不要原地踏步水字数，也不要一口气跳过所有过程直接大结局。',
            '3. 语言自然有动作神态与情绪互动，篇幅控制在 60~180 字左右，给正文主 AI 留出发挥空间。',
            '4. 绝不输出任何 OOC 解释、旁白说明或元评论。'
        ].join('\n'),
        pacingIntro: '【阶段目标：铺垫引入】自然承接当前场景，切入剧情大纲的开端，埋下行动引子。',
        pacingMid: '【阶段目标：核心推进】积极互动并推动关键事件/转折发生，让剧情有实质性进展。',
        pacingOutro: '【阶段目标：高潮收尾】推动本段剧情走向高潮或收束，给当前事件一个自然完整的落点。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_slice_of_life',
        name: '日常细腻互动（慢节奏）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：日常细腻代笔】',
            '请遵循上文基础预设的文风与规约，结合【总体剧情大纲】、【导演进度笔记】和【最近对话】，写出温柔、真实、富有生活气息的玩家回复。',
            '',
            '推进要求：',
            '1. 注重表情、小动作、对话细节和情绪反馈，给角色留出充分的互动空间。',
            '2. 温和自然地引导对话朝大纲方向靠拢，避免生硬转场。',
            '3. 绝不替对方角色发言，不输出 OOC 说明，篇幅保持在 60~150 字。'
        ].join('\n'),
        pacingIntro: '【阶段目标：自然过渡】顺着当前氛围自然开启话题或行动，不突兀。',
        pacingMid: '【阶段目标：升温互动】围绕大纲内容展开细节互动，加深双方交流。',
        pacingOutro: '【阶段目标：温馨收尾】自然收束当前小事件，留下余韵或为后续做好铺垫。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_strict_beats',
        name: '严格按节点执行（强导演）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：强执行剧情导演】',
            '请遵循上文基础预设的文风要求，将【总体剧情大纲】拆解为清晰节点，并严格对照【导演进度笔记】中已完成/未完成的情况推进。',
            '',
            '推进要求：',
            '1. 绝不重复已经完成过的剧情节点。',
            '2. 每一楼都要给出明确的行动、决策或关键问句，强力牵引正文走向下一个未完成节点。',
            '3. 保持沉浸感，只输出玩家本人的言行，不写元说明。'
        ].join('\n'),
        pacingIntro: '【阶段目标：启动首节点】迅速切入大纲第一阶段，明确行动目标。',
        pacingMid: '【阶段目标：逐项推进】核对导演笔记，推进尚未完成的关键节点，避免跑偏。',
        pacingOutro: '【阶段目标：收官完结】确保大纲最后目标在本楼或下一楼明确落地收尾。',
        useDirectorNote: true,
        enableEarlyDone: true,
    },
    {
        id: 'tpl_minimal_action',
        name: '极简动作台词（不抢正文戏）',
        builtin: true,
        systemPrompt: [
            '【当前任务模式：极简玩家代笔】',
            '请遵循上文基础预设的风格基调，仅用 1~3 句简短干练的对话与动作给出明确的方向指引，把绝大部分描写留给正文主 AI。',
            '',
            '推进要求：',
            '1. 字数精简在 25~80 字以内，干净利落。',
            '2. 紧跟大纲与进度推进，不写冗长心理描写，不替角色演戏，无任何 OOC 内容。'
        ].join('\n'),
        pacingIntro: '【阶段目标：起手引导】简短给出开场动作或一句话切入大纲。',
        pacingMid: '【阶段目标：轻推剧情】用简短反应或新动作把剧情往前推一步。',
        pacingOutro: '【阶段目标：简洁收尾】用一句自然收束的话或动作结束本段剧情。',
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

        // PART 2: Plot Progression Prompt Template (剧情推进提示词模板)
        activePlotTemplateId: 'tpl_compact',
        customPlotTemplates: [],

        // API Engine Mode: 'custom' | 'main'
        apiMode: 'custom',
        apiBaseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        apiModel: 'gpt-4o-mini',
        apiTemperature: 0.75,
        apiMaxTokens: 6000, // v0.3.0: default 6000 output tokens (safe for thinking models like Gemini 2.5 / R1)
        apiTimeoutSec: 60,

        // Context & Cleanup
        recentFloors: 4,
        includeCharCard: true,
        includeUserPersona: false,
        stripThinkTags: true,
        customCleanupRegex: '',

        // Execution & Flow
        preSendCountdownSec: 0,
        regenerateMethod: 'regenerate', // 'regenerate' | 'swipe'
        keepAwake: true,

        // ============================================================
        // v0.3.0 Pre-Send Firewall (防报错/拦截/AI拒答污染楼层)
        // ============================================================
        strictReplyTagGate: true,        // 严格校验 <player_reply> 标签契约，未闭合绝不发进聊天
        enableRefusalScanner: true,      // 启用内置报错与 AI 拒答特征扫描
        pauseImmediatelyOnRefusal: true, // 命中审核拦截/AI拒答时立即暂停报警，不浪费重试
        customBlockKeywords: '',         // 用户自定义拦截正则（可选）

        // Retry & Health Check
        maxSubRetries: 3,
        maxMainRetries: 3,
        mainWatchdogSec: 180,
        minMainReplyChars: 30,
        errorKeywords: 'blockReason|PROHIBITED_CONTENT|Generative AI Prohibited|failed to fetch|quota exceeded|rate limit|bad gateway|502|503|504',

        // MVU Guard
        mvuMode: 'auto', // 'auto' | 'force' | 'off'
        mvuWaitTimeoutSec: 20,
        mvuCheckTagEnabled: false,
        mvuTagRegex: '<UpdateVariable>|_\\.set\\(|_\\.add\\(|_\\.assign\\(',
        mvuFailurePolicy: 'retry', // 'retry' | 'pause' | 'skip'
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
        targetFloors: 6,
        completedFloors: 0,
        directorNote: '',
        status: 'IDLE', // IDLE | RUNNING | PAUSED | ERROR_PAUSED | DONE
        lastError: '',
        lastErrorCategory: '', // POLICY_BLOCK | AI_REFUSAL | PROXY_ERROR | FORMAT_VIOLATION | TRUNCATED | MAIN_ERROR
        lastErrorSuggestion: '',
        lastBlockedRawText: '',
        chatIdSnapshot: '',
        updatedAt: 0,
    };
}
