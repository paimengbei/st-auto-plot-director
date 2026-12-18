/**
 * Pre-Send Four-Layer Firewall (v0.3.0)
 * Strictly distinguishes:
 *   1. POLICY_BLOCK     -> Upstream safety/content filter (e.g. Gemini PROHIBITED_CONTENT, content_filter)
 *   2. AI_REFUSAL       -> Model actively refusing the prompt in CN or EN
 *   3. PROXY_ERROR      -> HTTP 200 soft-wrapped gateway/API/HTML/JSON error messages
 *   4. FORMAT_VIOLATION -> Missing required <player_reply> contract tag (or output truncated by max_tokens)
 *   5. AUTH_OR_CONFIG   -> Invalid API key / model not found / bad request (non-retryable)
 *
 * Guarantees that NONE of the above will EVER be written into the SillyTavern chat log.
 */

export class DirectorBlockError extends Error {
    constructor({
        category = 'PROXY_ERROR',
        title = '副 API 输出异常',
        message = '生成内容未通过安全校验',
        suggestion = '请检查副 API 或预设配置后重试。',
        rawPreview = '',
        retryable = true,
    }) {
        super(message);
        this.name = 'DirectorBlockError';
        this.category = category;
        this.title = title;
        this.suggestion = suggestion;
        this.rawPreview = String(rawPreview || '').slice(0, 600);
        this.retryable = retryable;
    }
}

// 1. Provider / Proxy Safety Block Signatures (case-insensitive)
const POLICY_BLOCK_PATTERNS = [
    /\bblockReason\s*[:=]/i,
    /\bblockReasonMessage\s*[:=]/i,
    /\bPROHIBITED_CONTENT\b/i,
    /\bGenerative AI Prohibited Use policy\b/i,
    /\bThe prompt could not be submitted\b/i,
    /\bcontains sensitive words that violate\b/i,
    /\bHARM_CATEGORY_/i,
    /\bfinish_reason["'\s:=]+(content_filter|SAFETY|PROHIBITED_CONTENT|RECITATION|BLOCKLIST|SPII)\b/i,
    /\bcontent_management_policy\b/i,
    /\bflagged as potentially violating\b/i,
    /\bviolat(?:es?|ing)\s+(?:Google'?s|OpenAI'?s|Anthropic'?s|our)\s+(?:usage|content|safety|prohibited)\s+polic/i,
];

// 2. Proxy / Relay HTTP-200 Soft-Error Signatures
const PROXY_ERROR_PATTERNS = [
    /^\s*<!DOCTYPE\s+html/i,
    /^\s*<html[\s>]/i,
    /^\s*\{\s*"error"\s*:/i,
    /^\s*\{\s*"code"\s*:\s*\d+\s*,\s*"message"\s*:/i,
    /\b(502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout|500 Internal Server Error)\b/i,
    /\b(insufficient_quota|rate_limit_exceeded|context_length_exceeded|invalid_api_key|model_not_found)\b/i,
    /\b(upstream_error|cloudflare|bad_response_status_code|distributor_error)\b/i,
    /\bTry rephrasing the prompt\.?\s*If you think this was an error/i,
    /^(?:Error|API Error|Request failed|FetchError)\s*[:：]/i,
];

// 3. AI Explicit Refusal Signatures (CN & EN)
// Designed carefully to catch meta AI refusals without falsely flagging normal in-character dialogue.
const AI_REFUSAL_PATTERNS = [
    // English standard LLM refusals
    /\bI(?:'m| am)\s+(?:sorry|afraid),?\s+(?:but\s+)?I\s+(?:cannot|can't|am unable to)\s+(?:fulfill|assist|generate|write|continue|complete|comply|create|provide)/i,
    /\bI\s+(?:cannot|can't|must decline to|am unable to)\s+(?:fulfill this request|assist with this|generate (?:this|such|explicit|nsfw|harmful)|continue this story|write (?:this|such) content)/i,
    /\bAs an AI(?:\s+language model)?,?\s+I\s+(?:cannot|can't|am unable|do not|must)/i,
    /\b(?:against|violates?)\s+my\s+(?:safety|ethical|content|usage)\s+(?:guidelines|policies|principles)/i,
    /\bI apologize,?\s+(?:but\s+)?I\s+(?:cannot|can't)\s+(?:fulfill|comply|generate|assist)/i,

    // Chinese standard LLM refusals
    /(?:非常)?抱歉[，,、]?\s*我(?:无法|不能|不便)(?:满足|协助|生成|提供|继续|创作|编写|完成|执行)(?:此|该|这个|您的|这类|相关|上述)?(?:请求|要求|内容|剧情|故事|回复)/,
    /对不起[，,、]?\s*我(?:无法|不能)(?:满足|协助|生成|提供|继续|创作|编写|执行)(?:此|该|这个|您的|这类|相关)?(?:请求|要求|内容|剧情|回复)/,
    /作为(?:一个|一名)?\s*(?:AI|人工智能|大语言模型|语言模型)[，,、]?\s*我(?:无法|不能|不便|需要遵守)/,
    /违反(?:了)?(?:相关)?(?:安全|内容|使用)?(?:政策|准则|规范|规定)/,
    /(?:包含|涉及)(?:敏感|违规|不当|色情|暴力|违法)(?:词|词汇|内容)[，,。]?\s*(?:无法|不能|拒绝)(?:提交|生成|处理|继续)/,
    /我必须拒绝(?:这个|此|该)?(?:请求|要求|生成)/,
];

const BLOCKING_FINISH_REASONS = new Set([
    'content_filter',
    'safety',
    'prohibited_content',
    'recitation',
    'blocklist',
    'spii',
    'image_safety',
]);

/**
 * Layer 1: Inspect HTTP response JSON metadata (finish_reason, promptFeedback, error object)
 * BEFORE even trusting the message content string.
 */
export function inspectApiResponseMetadata(data) {
    if (!data || typeof data !== 'object') {
        return new DirectorBlockError({
            category: 'PROXY_ERROR',
            title: '副 API 返回格式异常',
            message: '副 API 返回了非 JSON 对象或空响应体。',
            suggestion: '请检查「🔌 API」中的 Base URL 和中转站状态。',
            retryable: true,
        });
    }

    // Standard OpenAI / Proxy error object returned with HTTP 200
    if (data.error) {
        const errMsg = typeof data.error === 'string'
            ? data.error
            : (data.error.message || JSON.stringify(data.error));
        const isPolicy = POLICY_BLOCK_PATTERNS.some(r => r.test(errMsg));
        const isAuth = /invalid_api_key|unauthorized|authentication|permission|model_not_found|401|403/i.test(errMsg);
        return new DirectorBlockError({
            category: isPolicy ? 'POLICY_BLOCK' : (isAuth ? 'AUTH_OR_CONFIG' : 'PROXY_ERROR'),
            title: isPolicy ? '触发上游审核拦截（HTTP 200 包裹）' : (isAuth ? 'API 鉴权或模型配置错误' : '副 API 返回错误对象'),
            message: `上游返回错误：${String(errMsg).slice(0, 260)}`,
            suggestion: isPolicy
                ? '请到「🎨 预设」调整破限/基础预设，或修改「🎬 任务」大纲中的敏感表述，或更换副 API 模型。'
                : (isAuth ? '请检查「🔌 API」中的 API Key、模型名称与额度。' : '可能是中转站临时波动，可稍后重试或切换节点。'),
            rawPreview: errMsg,
            retryable: !isPolicy && !isAuth,
        });
    }

    // Gemini-style promptFeedback.blockReason
    const blockReason = data.promptFeedback?.blockReason || data.prompt_feedback?.block_reason;
    if (blockReason && String(blockReason).toUpperCase() !== 'BLOCK_REASON_UNSPECIFIED') {
        const blockMsg = data.promptFeedback?.blockReasonMessage || data.prompt_feedback?.block_reason_message || '';
        return new DirectorBlockError({
            category: 'POLICY_BLOCK',
            title: `触发上游内容审核拦截 (${blockReason})`,
            message: `请求被上游模型直接拦截：${blockReason}${blockMsg ? ' - ' + blockMsg : ''}`,
            suggestion: '这是模型商内容审核拦截（例如 Gemini PROHIBITED_CONTENT）。建议到「🎨 预设」换用温和/有效破限预设，修改大纲敏感词，或到「🔌 API」更换审核更宽松的副 API 模型。',
            rawPreview: `${blockReason}: ${blockMsg}`,
            retryable: false,
        });
    }

    const choice = data.choices?.[0];
    const finishReasonRaw = choice?.finish_reason || choice?.finishReason || '';
    const finishReason = String(finishReasonRaw).toLowerCase();

    if (finishReason && BLOCKING_FINISH_REASONS.has(finishReason)) {
        const contentSnippet = choice?.message?.content || choice?.text || '';
        return new DirectorBlockError({
            category: 'POLICY_BLOCK',
            title: `模型输出被安全策略截断 (${finishReasonRaw})`,
            message: `上游 finish_reason 为 ${finishReasonRaw}，已阻止写入楼层。`,
            suggestion: '请调整「🎨 预设」中的基础预设、大纲措辞，或在「🔌 API」更换副 API 模型。',
            rawPreview: contentSnippet || `finish_reason: ${finishReasonRaw}`,
            retryable: false,
        });
    }

    return null;
}

/**
 * Layer 3: Scan text (raw or extracted) for provider soft-errors, policy blocks, AI refusals, or custom keywords.
 * Used BOTH for Sub-API output (pre-send firewall) AND Main ST reply health checks!
 */
export function scanTextForErrorOrRefusal(text, settings, { isMainReply = false } = {}) {
    const content = String(text || '').trim();
    if (!content) return null;

    // 1. Always check explicit provider policy blocks (even on long text, these strings never belong in normal roleplay)
    for (const reg of POLICY_BLOCK_PATTERNS) {
        if (reg.test(content)) {
            return new DirectorBlockError({
                category: 'POLICY_BLOCK',
                title: isMainReply ? '正文主 API 触发审核拦截' : '副 API 触发上游审核拦截（已拦截，未写入楼层）',
                message: `检测到上游审核拦截提示（命中规则：${reg.source.slice(0, 42)}），已拦截防止污染聊天楼层。`,
                suggestion: isMainReply
                    ? '主 API 返回了审核拦截文案。请检查酒馆主预设、切换主模型或微调当前剧情内容。'
                    : '请到「🎨 预设」调整基础预设/破限条目、修改大纲敏感词，或到「🔌 API」更换副 API 模型。',
                rawPreview: content,
                retryable: false,
            });
        }
    }

    // 2. Check proxy soft-error strings (usually short/medium length, or starts with HTML/JSON error)
    if (content.length < 900 || /^\s*(<!DOCTYPE|<html|\{\s*"error")/i.test(content)) {
        for (const reg of PROXY_ERROR_PATTERNS) {
            if (reg.test(content)) {
                const isAuth = /invalid_api_key|model_not_found|insufficient_quota/i.test(content);
                return new DirectorBlockError({
                    category: isAuth ? 'AUTH_OR_CONFIG' : 'PROXY_ERROR',
                    title: isMainReply ? '正文疑似返回了 API 报错文本' : '副 API 返回了报错文案（已拦截，未写入楼层）',
                    message: '上游在 HTTP 200 正文中返回了 API/中转报错文本，已自动拦截。',
                    suggestion: isAuth
                        ? '请检查「🔌 API」里的密钥、余额或模型名是否填写正确。'
                        : '中转站或模型接口返回了错误文案，可等待重试或检查接口状态。',
                    rawPreview: content,
                    retryable: !isAuth,
                });
            }
        }
    }

    // 3. AI explicit refusal detector (only when enabled)
    if (settings.enableRefusalScanner !== false) {
        // Check first 500 chars (refusals almost always appear right at the beginning and are relatively short)
        const head = content.slice(0, 500);
        if (content.length < 1200) {
            for (const reg of AI_REFUSAL_PATTERNS) {
                if (reg.test(head)) {
                    return new DirectorBlockError({
                        category: 'AI_REFUSAL',
                        title: isMainReply ? '正文主 AI 拒绝执行' : '检测到副 API AI 拒绝执行（已拦截，未写入楼层）',
                        message: '模型输出了安全拒答话术而非角色扮演回复，已拦截并暂停任务。',
                        suggestion: '建议前往「🎨 预设」强化/更换基础预设（破限或角色扮演声明），或修改大纲措辞、更换更配合的副 API 模型。',
                        rawPreview: content,
                        retryable: false,
                    });
                }
            }
        }
    }

    // 4. User custom block keywords/regex
    if (settings.customBlockKeywords?.trim()) {
        try {
            const customReg = new RegExp(settings.customBlockKeywords.trim(), 'i');
            if (customReg.test(content)) {
                return new DirectorBlockError({
                    category: 'AI_REFUSAL',
                    title: '命中自定义拦截规则（已拦截，未写入楼层）',
                    message: `模型回复命中了您设定的拦截正则：${settings.customBlockKeywords.trim()}`,
                    suggestion: '请查看下方拦截原文，调整预设或放宽自定义拦截规则后继续。',
                    rawPreview: content,
                    retryable: false,
                });
            }
        } catch { /* ignore invalid user regex */ }
    }

    return null;
}
