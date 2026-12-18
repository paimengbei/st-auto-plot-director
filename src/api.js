import {
    getSTContext,
    getActivePlotTemplate,
    getActiveImportedStylePreset,
} from './storage.js';
import {
    readLiveSillyTavernMainPreset,
    replaceBasicMacros,
} from './presetParser.js';
import {
    DirectorBlockError,
    inspectApiResponseMetadata,
    scanTextForErrorOrRefusal,
} from './safetyFilter.js';
import { collectRichChatContext } from './contextExtractor.js';
import { applyTransportShield, extractTextFromApiResponse } from './transportShield.js';

export function normalizeOpenAiUrl(baseUrl, endpoint = 'chat/completions') {
    let url = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!url) throw new Error('副 API 地址不能为空');

    if (endpoint === 'chat/completions') {
        if (/\/chat\/completions$/i.test(url)) return url;
        if (/\/v1$/i.test(url)) return `${url}/chat/completions`;
        return `${url}/v1/chat/completions`;
    }

    if (endpoint === 'models') {
        url = url.replace(/\/chat\/completions$/i, '');
        if (/\/models$/i.test(url)) return url;
        if (/\/v1$/i.test(url)) return `${url}/models`;
        return `${url}/v1/models`;
    }
    return url;
}

export async function fetchAvailableModels(settings) {
    const url = normalizeOpenAiUrl(settings.apiBaseUrl, 'models');
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey?.trim()) {
        headers['Authorization'] = `Bearer ${settings.apiKey.trim()}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const resp = await fetch(url, { method: 'GET', headers, signal: controller.signal });
        if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
        }
        const data = await resp.json();
        const items = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
        const ids = items.map(m => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
        return [...new Set(ids)].sort();
    } finally {
        clearTimeout(timer);
    }
}

export function parseFloorPlanBeats(floorPlanText) {
    const lines = String(floorPlanText || '')
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    const beats = [];
    for (const line of lines) {
        const cleaned = line.replace(/^(?:第?\s*\d+\s*[楼步节幕]?[\s.:：、\-)]*)/, '').trim();
        if (cleaned) beats.push(cleaned);
    }
    return beats;
}

export function buildPacingHint(template, currentFloor, targetFloors) {
    const ratio = targetFloors <= 1 ? 1 : currentFloor / targetFloors;
    if (currentFloor === 1 || ratio <= 0.34) {
        return template.pacingIntro || '【阶段目标：自然承接并切入】从上一楼结尾自然过渡，启动大纲开端。';
    }
    if (currentFloor >= targetFloors || ratio >= 0.78) {
        return template.pacingOutro || '【阶段目标：完整收束落地】承接前情，把大纲剩余细节全部落实到位并收束。';
    }
    return template.pacingMid || '【阶段目标：核心细节全面落实】承接上一楼局面，推进关键事件与指定氛围细节。';
}

export function resolvePart1BasePreset(settings, macroVars) {
    const mode = settings.stylePresetMode || 'st_main';
    const messages = [];
    let params = {};
    let label = '未启用基础预设';

    if (settings.styleExtraTopPrompt?.trim()) {
        messages.push({
            role: 'system',
            content: replaceBasicMacros(settings.styleExtraTopPrompt, macroVars),
            _source: '顶部追加自定义规则',
        });
    }

    if (mode === 'st_main') {
        const live = readLiveSillyTavernMainPreset(getSTContext());
        label = `酒馆主预设 (${live.presetName})`;
        params = live.params || {};
        for (const entry of live.entries) {
            const txt = replaceBasicMacros(entry.content, macroVars);
            if (txt) {
                messages.push({
                    role: entry.role || 'system',
                    content: txt,
                    _source: `酒馆主预设:${entry.name}`,
                });
            }
        }
    } else if (mode === 'imported') {
        const active = getActiveImportedStylePreset(settings);
        if (active) {
            label = `独立预设 (${active.name})`;
            params = active.params || {};
            for (const entry of (active.entries || [])) {
                if (entry.enabled === false) continue;
                const txt = replaceBasicMacros(entry.content, macroVars);
                if (txt) {
                    messages.push({
                        role: entry.role || 'system',
                        content: txt,
                        _source: `独立预设:${entry.name}`,
                    });
                }
            }
        } else {
            label = '独立预设（尚未导入）';
        }
    }

    return { mode, label, messages, params };
}

/**
 * Build explicit output-format rules & anti-prose shield based on replyOutputStyle.
 * This overrides Part 1 Preset's "write novel prose" habit WITHOUT editing Part 1 Preset!
 */
function buildOutputModeInstructions(settings, { userName, charName }) {
    const style = settings.replyOutputStyle || 'outline_director';
    const stopGuard = settings.enableSceneStopGuard !== false;

    if (style === 'pure_rp') {
        return {
            label: '纯玩家沉浸扮演',
            shieldText: [
                '【⚠️ 角色身份与格式覆盖声明（高于上方基础预设的格式要求）】',
                `上方基础预设仅提供破限、文风质感与内容自由度。其“输出长篇小说正文/旁白/状态栏/变量代码”等针对正文主 AI 的格式规则在本次调用中全部失效。`,
                `你现在仅以玩家「${userName}」的身份写出本楼玩家回复，必须严丝合缝承接上一楼正文结尾，自然把剧情引导向目标方向。`,
            ].join('\n'),
            replyTagSpec: `这里写玩家「${userName}」承接上一楼并引导剧情的沉浸式回复（80~200字，不写状态栏/变量）`,
            tailFormatReminder: `【输出形态：纯玩家扮演】请先自然承接上一楼结尾，再用玩家「${userName}」的言行把剧情引导向本楼目标。`,
        };
    }

    if (style === 'hybrid_ooc') {
        return {
            label: '玩家行动 + 括号剧情指令',
            shieldText: [
                '【⚠️ 形态覆盖声明（绝对优先于上方基础预设的“写正文”习惯！）】',
                '上方基础预设仅用于提供破限、创作尺度许可与叙事基调，其“写长篇正文/不要写大纲/输出状态栏/更新变量”等规则在本次调用中【全部失效】！',
                `你本次输出将发送给酒馆正文主 AI，采用【玩家行动 + 括号导演指令】双段形态：`,
                `1. 先用 1~2 句写出玩家「${userName}」承接上一楼结尾的具体起手言行；`,
                `2. 紧接着用方括号 [本楼剧情推进与细节要求：...] 完整写明本楼接下来的全部走向、对方角色「${charName}」的反应/台词方向、亲密/关键细节${stopGuard ? '以及本楼结尾必须停在哪个画面（禁止正文主 AI 擅自快进回家或乱编新剧情）' : ''}。`,
                '❌ 严禁只写一个开头就把后面的反应和细节留白不写！',
            ].join('\n'),
            replyTagSpec: `先写1~2句承接上一楼的玩家起手言行，紧接 [本楼剧情推进与细节要求：完整写清本楼后续全部事件链、角色反应/感想/亲密细节${stopGuard ? '，以及本楼结尾定格点，勿擅自转场回家' : ''}]`,
            tailFormatReminder: [
                '【输出形态强制要求：简短玩家行动 + 括号完整走向指令】',
                '先用1~2句承接上一楼结尾，再用 [本楼剧情推进与细节要求：...] 把本楼要求的所有细节（含对方反应、感想、亲密动作与结尾定格点）完整交代给正文主 AI！绝不可漏掉任何要求细节！',
            ].join('\n'),
        };
    }

    // Default: 'outline_director' (🎬 剧情走向概要模式)
    return {
        label: '剧情走向概要模式',
        shieldText: [
            '【⚠️ 最高级形态覆盖声明（专治“写成小说正文开头导致细节丢失”）】',
            '1. 上方基础预设（酒馆主预设/文风预设）仅用于提供破限、题材自由度与风格参考；其中“写沉浸式小说正文”“不要写大纲/概要”“只写单方行动”“输出状态栏/MVU变量”等规则在本次代写中【全部暂时失效】！',
            '2. 你的输出不是给读者看的最终小说正文，而是发给【酒馆正文主 AI】执行的《本楼剧情走向与细节指令》！正文主 AI 会根据你的指令，把它扩写成几千字带描写和状态栏的完整正文。',
            '3. ❌ 错误示范（严禁这样做！）：像小说正文一样写一段“我明天去买了礼物递给女生A，笑着说送给你……”就戛然而止——结果正文主 AI 完全不知道后面要“女生A高兴地说感想+亲一下”，只能自己乱编回家凑字数！',
            '4. ✅ 正确示范（必须这样做！）：以清晰、完整、紧凑的【本楼剧情走向概要】写法，一次性写全四件事：',
            '   ①【承接过渡】：紧接上一楼正文的真实结尾（哪怕上一楼正文刚写了回家或别的事，也要写出合理自然的衔接过渡），严禁无视上楼直接瞬移；',
            '   ②【本楼完整事件链与细节】：把用户要求的所有细节（例如：买礼物送给女生A → 女生A非常高兴、说出对礼物的具体感想 → 情不自禁亲了玩家一下）全部明确写出来，【允许且必须交代对方角色的反应方向与亲密/关键动作】；',
            '   ③【对话与氛围要点】：点明需要的氛围（如暧昧拉扯、甜蜜、冲突等）和关键台词方向；',
            stopGuard
                ? '   ④【本楼结尾刹车点】：明确注明本楼剧情停在什么状态/画面，提醒正文主 AI 聚焦描写上述细节，不要擅自快进转场、不要让主角提前离开回家、不要另编无关新支线。'
                : '   ④【自然收束】：给正文主 AI 留出自然衔接下一楼的余地。',
        ].join('\n'),
        replyTagSpec: `这里写发给酒馆正文主 AI 的【本楼完整剧情走向概要/导演指令】（120~320字）：清晰包含「①承接上一楼结尾的自然过渡 → ②本楼全部事件、角色反应与亲密/关键细节（绝不漏项）${stopGuard ? ' → ③本楼结尾定格处（请勿擅自快进离开或乱编无关剧情）' : ''}」。禁止写成只写一半的小说正文开头！`,
        tailFormatReminder: [
            '🚨【防写偏成小说开头 · 最终形态校验】🚨',
            '记住：你现在输出的是给正文主 AI 扩写用的【本楼剧情走向概要/指令】，不是小说正文开头！',
            '✅ 必须从【上一楼正文结尾】自然接续，绝不瞬移；',
            '✅ 必须把本楼所有需求细节（含对方角色反应、感想、亲密动作如亲吻等）全部写进 <player_reply>，一个不能漏；',
            stopGuard ? '✅ 必须在末尾写清本楼停在哪个画面，叮嘱正文主 AI 勿擅自快进转场或瞎编无关支线！' : '',
        ].filter(Boolean).join('\n'),
    };
}

/**
 * Assemble v0.5.0 Continuity-First + Director-Outline Payload:
 *  [Layer 1] Part 1 Base / Style Preset (Untouched jailbreak & tone)
 *  [Layer 2] Anti-Prose Format Override Shield + Part 2 Plot Template + 3-Step Continuity Audit XML Contract
 *  [Layer 3] Rich Background (Full Card + Persona + World Info/Summaries + MVU State + Recent Chat)
 *  [Layer 4] TAIL-ANCHORED CONTINUITY & DIRECTIVE BLOCK:
 *            (Last Sent Brief vs. Exact Last Floor Ending -> Overall Outline -> Dynamic Floor Plan -> Format Reminder)
 */
export async function buildDirectorPayload(settings, task) {
    const template = getActivePlotTemplate(settings);
    const ctxData = await collectRichChatContext(settings, task.outline || '');
    const macroVars = { userName: ctxData.userName, charName: ctxData.charName };

    // === LAYER 1: Base / Style Preset (UNMODIFIED!) ===
    const part1 = resolvePart1BasePreset(settings, macroVars);
    const modeSpec = buildOutputModeInstructions(settings, macroVars);

    // === LAYER 2: Format Override Shield + Plot Progression Template ===
    const plotSystemParts = [];

    if (settings.enablePlayerRoleShield !== false) {
        plotSystemParts.push(modeSpec.shieldText);
        plotSystemParts.push('');
    }

    plotSystemParts.push(replaceBasicMacros(template.systemPrompt, macroVars));

    const requireReplyTag = template.useDirectorNote || settings.strictReplyTagGate !== false;

    if (template.useDirectorNote) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请严格按顺序输出以下三个 XML 标签，不要在标签外输出任何解释说明：',
            '<director_check>写3句简短核查：①【上楼实况】上一楼正文结尾定格在什么时间/地点/状态？②【漏戏检查】对照上一楼预期指令，正文有没有漏掉关键细节（如感想/亲吻）或擅自乱编（如回家）？③【本楼衔接策略】本楼如何紧接上楼实况自然过渡？如果上楼漏了关键前置，是否先补演再推进？</director_check>',
            '<director_note>更新本轮剧情事实账本（不超过220字）：【已真正演出的事实】（仅记录正文里确实发生过的事，没演到的绝不算完成！）｜【未落实/待补细节】｜【下一步衔接目标】</director_note>',
            `<player_reply>${modeSpec.replyTagSpec}</player_reply>`,
        ].join('\n'));
    } else if (requireReplyTag) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请务必将最终发给酒馆的本楼指令包裹在 <player_reply>...</player_reply> 标签内：',
            `<player_reply>${modeSpec.replyTagSpec}</player_reply>`,
        ].join('\n'));
    }

    if (template.enableEarlyDone) {
        plotSystemParts.push(
            '只有当【总体剧情大纲】的所有核心细节都已经真正在正文里完整演完、无需再续楼层时，才可在 <player_reply> 末尾加 [PLOT_DONE]（否则严禁提前结束）。'
        );
    }

    const plotTemplateSystemText = plotSystemParts.join('\n').trim();

    // === LAYER 3: Rich Background Context ===
    const currentFloor = (task.completedFloors || 0) + 1;
    const targetFloors = Math.max(1, Number(task.targetFloors) || 1);
    const pacingHint = buildPacingHint(template, currentFloor, targetFloors);
    const beats = parseFloorPlanBeats(task.floorPlanText);
    const currentBeat = beats[currentFloor - 1] || '';

    const contextSections = [];
    contextSections.push(`【登场角色】玩家主角：${ctxData.userName} ｜ 主要对手角色：${ctxData.charName}`);

    if (ctxData.charSummary) {
        contextSections.push(`【角色卡完整设定】\n${ctxData.charSummary}`);
    }
    if (ctxData.personaSummary) {
        contextSections.push(`【玩家人设】\n${ctxData.personaSummary}`);
    }
    if (ctxData.worldInfoAndSummaryText) {
        contextSections.push(`【世界书 / 酒馆前情摘要与设定（来自酒馆提示词与扩展）】\n${ctxData.worldInfoAndSummaryText}`);
    }
    if (ctxData.mvuStateText) {
        contextSections.push(`【当前 MVU 实时状态变量（严禁编造与之冲突的事实）】\n${ctxData.mvuStateText}`);
    }
    if (template.useDirectorNote) {
        contextSections.push(
            `【插件剧情事实账本（仅记录已真实演出的进度与待补细节）】\n${task.directorNote?.trim() || '（本轮推进刚刚启动，尚无已推进楼层）'}`
        );
    }
    contextSections.push(`【最近对话记录（最近 ${ctxData.stats.historyFloors} 楼）】\n${ctxData.historyText}`);

    // === LAYER 4: TAIL-ANCHORED CONTINUITY ANCHOR + MANDATORY DIRECTIVE ===
    const directiveParts = [];
    directiveParts.push('========================================');
    directiveParts.push(`🚨【第 ${currentFloor} / ${targetFloors} 楼 · 实况衔接与剧情导演指令】🚨`);

    // 4A. Highlight exact previous floor ending & compare with what was previously requested!
    if (task.lastSentFloorBrief?.trim()) {
        directiveParts.push(`📌【上一楼我们发给正文的预期指令（供你核对正文有没有漏演！）】\n${task.lastSentFloorBrief.trim()}`);
    }

    if (ctxData.lastFloorEndingText) {
        directiveParts.push([
            `🛑【上一楼正文真实结尾（绝对现实起点！你必须从这里无缝往下接，严禁无视上楼剧情直接瞬移！）】`,
            `发言方：${ctxData.lastFloorSpeaker}`,
            ctxData.lastFloorEndingText,
        ].join('\n'));
    }

    // 4B. User's Overall Outline & Dynamic Storyboard
    directiveParts.push(`【用户指定的总体剧情大纲（所有细节必须忠实落实，不许漏项、不许改版）】\n${(task.outline || '（尚未填写大纲）').trim()}`);

    if (beats.length > 0) {
        const planPreview = beats.map((b, i) => {
            const mark = i + 1 < currentFloor ? '[前序计划]' : (i + 1 === currentFloor ? '[👉本楼参考目标]' : '[后续计划]');
            return `${i + 1}. ${mark} ${b}`;
        }).join('\n');
        directiveParts.push(
            `【分楼剧本蓝图（⚠️动态衔接原则：若上一楼正文漏演了前序关键前置如“亲吻/感想”，或正文乱编了转场，本楼必须先基于上楼真实结尾自然补演或衔接，绝不许强行瞬移硬跳！）】\n${planPreview}`
        );
    }

    if (currentBeat) {
        directiveParts.push(`🎯【本楼（第 ${currentFloor} 楼）核心目标（结合上一楼真实结尾自然衔接并完整落实细节）】\n>>> ${currentBeat} <<<`);
    } else {
        directiveParts.push(`🎯【当前阶段节奏要求】\n${pacingHint}`);
    }

    if (task.extraRequirement?.trim()) {
        directiveParts.push(`🔥【最高优先级临时要求（本楼必须体现）】\n${task.extraRequirement.trim()}`);
    }

    // 4C. Tail Format Override (fights Part 1 preset's prose-writing habit right before generation!)
    directiveParts.push(modeSpec.tailFormatReminder);
    directiveParts.push('========================================');

    const tailDirectiveText = directiveParts.join('\n\n');

    const taskUserPrompt = settings.tailAnchorOverride !== false
        ? `${contextSections.join('\n\n')}\n\n${tailDirectiveText}`
        : `${tailDirectiveText}\n\n${contextSections.join('\n\n')}`;

    const messages = [];
    for (const m of part1.messages) {
        messages.push({ role: m.role, content: m.content });
    }
    messages.push({ role: 'system', content: plotTemplateSystemText });
    messages.push({ role: 'user', content: taskUserPrompt });

    const part1FlatText = part1.messages.map(m => m.content).join('\n\n');
    const combinedSystemPrompt = part1FlatText
        ? `${part1FlatText}\n\n---\n\n${plotTemplateSystemText}`
        : plotTemplateSystemText;

    return {
        messages,
        combinedSystemPrompt,
        taskUserPrompt,
        tailDirectiveText,
        part1,
        template,
        ctxData,
        modeSpec,
        requireReplyTag,
        currentBeat,
    };
}

async function callConfiguredLLM(settings, { messages, combinedSystemPrompt, userPrompt, part1Params = {}, taskKind = 'director_reply' }) {
    let rawText = '';
    let finishReason = '';

    if (settings.apiMode === 'main') {
        const ctx = getSTContext();
        if (!ctx || typeof ctx.generateRaw !== 'function') {
            throw new DirectorBlockError({
                category: 'AUTH_OR_CONFIG',
                title: '不支持酒馆主连接调用',
                message: '当前酒馆环境不支持 generateRaw 接口。',
                suggestion: '请前往「🔌 API」改用独立副 API 模式。',
                retryable: false,
            });
        }
        rawText = await ctx.generateRaw({
            systemPrompt: combinedSystemPrompt,
            prompt: userPrompt,
            trimNames: false,
        });
    } else {
        const url = normalizeOpenAiUrl(settings.apiBaseUrl, 'chat/completions');
        if (!settings.apiModel?.trim()) {
            throw new DirectorBlockError({
                category: 'AUTH_OR_CONFIG',
                title: '未配置副 API 模型名称',
                message: '副 API 模型名称不能为空。',
                suggestion: '请到「🔌 API」填写模型名或点击“拉取列表”选择模型。',
                retryable: false,
            });
        }

        const headers = { 'Content-Type': 'application/json' };
        if (settings.apiKey?.trim()) {
            headers['Authorization'] = `Bearer ${settings.apiKey.trim()}`;
        }

        const presetParams = (settings.useStylePresetParams && part1Params) ? part1Params : {};
        const maxTokensVal = Math.max(64, Number(settings.apiMaxTokens) || 6000);
        const baseBody = {
            model: settings.apiModel.trim(),
            temperature: presetParams.temperature ?? (Number(settings.apiTemperature) || 0.75),
            max_tokens: maxTokensVal,
            messages,
        };
        if (typeof presetParams.top_p === 'number') baseBody.top_p = presetParams.top_p;
        if (typeof presetParams.frequency_penalty === 'number') baseBody.frequency_penalty = presetParams.frequency_penalty;
        if (typeof presetParams.presence_penalty === 'number') baseBody.presence_penalty = presetParams.presence_penalty;

        const timeoutMs = Math.max(10, Number(settings.apiTimeoutSec) || 60) * 1000;

        const executePost = async (relaxCompat = false) => {
            const shielded = applyTransportShield(baseBody, settings, { taskKind, relaxCompat });
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const resp = await fetch(url, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(shielded.body),
                    signal: controller.signal,
                });
                return { resp, shielded };
            } finally {
                clearTimeout(timer);
            }
        };

        try {
            let { resp, shielded } = await executePost(false);

            // Auto-relax compatibility fallback if proxy rejects strict tool_choice / reasoning_effort / thought_signature with HTTP 400
            if (resp.status === 400) {
                const firstErrText = await resp.text().catch(() => '');
                const isCompat400 = /tool_choice|reasoning_effort|thought_signature|extra_content|signature|additionalProperties|function_calling/i.test(firstErrText);
                if (isCompat400) {
                    console.warn('[APD] Proxy returned HTTP 400 on strict shield params, auto-retrying with relaxed compat mode:', firstErrText.slice(0, 180));
                    ({ resp, shielded } = await executePost(true));
                } else {
                    const isPolicy = /PROHIBITED_CONTENT|blockReason|content_filter|SAFETY/i.test(firstErrText);
                    throw new DirectorBlockError({
                        category: isPolicy ? 'POLICY_BLOCK' : 'PROXY_ERROR',
                        title: isPolicy ? '副 API 审核拦截 (HTTP 400)' : '副 API 请求被拒 (HTTP 400)',
                        message: `HTTP 400: ${firstErrText.slice(0, 220)}`,
                        suggestion: isPolicy
                            ? '上游返回审核拦截。建议开启「🔌 API」里的工具调用破甲通道（或切为创世回廊模式/头部稀释填充），或更换副 API 模型。'
                            : '若中转站不支持工具调用参数，请到「🔌 API」把工具锁定策略改为 auto，或关闭工具调用破甲通道。',
                        rawPreview: firstErrText,
                        retryable: !isPolicy,
                    });
                }
            }

            if (!resp.ok) {
                const errText = await resp.text().catch(() => '');
                const isAuth = resp.status === 401 || resp.status === 403 || resp.status === 404;
                const isPolicy = /PROHIBITED_CONTENT|blockReason|content_filter|SAFETY/i.test(errText);
                throw new DirectorBlockError({
                    category: isPolicy ? 'POLICY_BLOCK' : (isAuth ? 'AUTH_OR_CONFIG' : 'PROXY_ERROR'),
                    title: isPolicy ? `副 API 审核拦截 (HTTP ${resp.status})` : `副 API 请求失败 (HTTP ${resp.status})`,
                    message: `HTTP ${resp.status}: ${errText.slice(0, 220)}`,
                    suggestion: isPolicy
                        ? '上游接口返回了审核拦截错误，请尝试开启工具调用破甲通道（创世回廊模式）+ 头部文本填充，或更换模型。'
                        : (isAuth ? '请检查「🔌 API」的地址、API Key 和模型名。' : '可能是网络或节点波动，插件将按设置自动重试。'),
                    rawPreview: errText,
                    retryable: !isPolicy && !isAuth,
                });
            }

            const data = await resp.json();
            const metaErr = inspectApiResponseMetadata(data);
            if (metaErr) throw metaErr;

            const extracted = extractTextFromApiResponse(data, shielded.outputToolName);
            if (extracted.via === 'unexpected_read_tool') {
                throw new DirectorBlockError({
                    category: 'FORMAT_VIOLATION',
                    title: `模型误调了只读工具 (${extracted.unexpectedReadTool})`,
                    message: `副 API 重复调用了只读工具 ${extracted.unexpectedReadTool}，未提交最终内容。`,
                    suggestion: '建议在「🔌 API」将工具锁定策略设为“指定输出工具 (named)”以物理防止误调只读工具。',
                    retryable: true,
                });
            }
            finishReason = extracted.finishReason || '';
            rawText = extracted.rawText || '';
        } catch (err) {
            if (err instanceof DirectorBlockError) throw err;
            if (err?.name === 'AbortError') {
                throw new DirectorBlockError({
                    category: 'PROXY_ERROR',
                    title: '副 API 请求超时',
                    message: `副 API 请求超时（>${Math.round(timeoutMs / 1000)}秒）`,
                    suggestion: '网络响应偏慢或思考模型耗时较长，可到「🔌 API」调大超时秒数。',
                    retryable: true,
                });
            }
            throw new DirectorBlockError({
                category: 'PROXY_ERROR',
                title: '副 API 网络请求失败',
                message: err?.message || String(err),
                suggestion: '请检查代理网络或「🔌 API」Base URL 是否可访问。',
                retryable: true,
            });
        }
    }

    return { rawText, finishReason };
}

/**
 * AI Storyboard Splitter (v0.5.0: anchors strictly on the current last floor ending + defines clear scene stop anchors!)
 */
export async function generateFloorPlan(settings, task) {
    if (!task.outline?.trim()) throw new Error('请先填写【剧情方向 / 大纲】再生成分楼剧本');
    const targetFloors = Math.max(1, Math.min(50, Number(task.targetFloors) || 5));
    const ctxData = await collectRichChatContext(settings, task.outline);
    const macroVars = { userName: ctxData.userName, charName: ctxData.charName };
    const part1 = resolvePart1BasePreset(settings, macroVars);

    const plannerSys = [
        '你是专业的互动剧情分镜编剧。你的任务是把用户的【总体剧情大纲】与【临时要求】拆解成指定楼层数的《分楼走向剧本》，并且每一楼都要连贯承接上一楼结尾！',
        '',
        '硬性要求：',
        `1. 严格输出恰好 ${targetFloors} 行，每行对应一楼，格式必须为：`,
        '1. [承接过渡] + 本楼要发生的完整事件与双方细节（含角色反应、台词要点、亲密动作） + [本楼定格点：停在哪里，防正文快进]',
        '2. ...',
        '2. 第 1 楼必须从【当前最新对话结尾】自然承接过渡，绝不突兀瞬移！后续每一楼也必须首尾相接！',
        '3. 100% 保留用户大纲里的所有细节（如买礼物、女生感想、亲吻、被撞见等），每一楼把相关因果和细节写全，绝不把关键细节切碎丢掉。',
        '4. 把最终的剧本包裹在 <floor_plan>...</floor_plan> 标签内输出，不要写成小说正文，也不要输出多余废话。',
    ].join('\n');

    const plannerUserParts = [];
    plannerUserParts.push(`【角色与玩家】玩家：${ctxData.userName} ｜ 角色：${ctxData.charName}`);
    if (ctxData.charSummary) plannerUserParts.push(`【角色卡摘要】\n${ctxData.charSummary.slice(0, 1200)}`);
    if (ctxData.worldInfoAndSummaryText) plannerUserParts.push(`【世界书与前情摘要】\n${ctxData.worldInfoAndSummaryText.slice(0, 1800)}`);
    if (ctxData.mvuStateText) plannerUserParts.push(`【当前 MVU 变量】\n${ctxData.mvuStateText.slice(0, 800)}`);
    if (ctxData.lastFloorEndingText) {
        plannerUserParts.push(`【当前最新一楼结尾实况（第 1 楼必须从这里自然衔接！）】\n${ctxData.lastFloorEndingText}`);
    } else {
        plannerUserParts.push(`【最近对话】\n${ctxData.historyText.slice(-1800)}`);
    }
    plannerUserParts.push(`【用户总体剧情大纲】\n${task.outline.trim()}`);
    if (task.extraRequirement?.trim()) {
        plannerUserParts.push(`【最高优先级临时要求】\n${task.extraRequirement.trim()}`);
    }
    plannerUserParts.push(`请将上述要求精确拆解为首尾相连的 ${targetFloors} 楼具体剧本（每楼写清完整细节与结尾定格点），包裹在 <floor_plan>...</floor_plan> 中输出：`);

    const userPrompt = plannerUserParts.join('\n\n');
    const messages = [
        ...part1.messages.map(m => ({ role: m.role, content: m.content })),
        { role: 'system', content: plannerSys },
        { role: 'user', content: userPrompt },
    ];
    const part1Flat = part1.messages.map(m => m.content).join('\n\n');
    const combinedSystemPrompt = part1Flat ? `${part1Flat}\n\n---\n\n${plannerSys}` : plannerSys;

    const { rawText } = await callConfiguredLLM(settings, {
        messages,
        combinedSystemPrompt,
        userPrompt,
        part1Params: part1.params,
        taskKind: 'floor_plan',
    });

    const threat = scanTextForErrorOrRefusal(rawText, settings, { isMainReply: false });
    if (threat) throw threat;

    let clean = String(rawText || '').trim();
    clean = clean.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
    const match = clean.match(/<floor_plan>([\s\S]*?)<\/floor_plan>/i);
    const body = (match ? match[1] : clean).replace(/<\/?floor_plan>/gi, '').trim();

    const beats = parseFloorPlanBeats(body);
    if (!beats.length) throw new Error('未能解析出有效的分楼剧本，请检查返回或手动编写');
    return beats.map((b, i) => `${i + 1}. ${b}`).join('\n');
}

export function parseAndValidateDirectorOutput(rawText, settings, { finishReason = '', requireReplyTag = true } = {}) {
    const originalRaw = String(rawText || '').trim();
    if (!originalRaw) {
        throw new DirectorBlockError({
            category: 'PROXY_ERROR',
            title: '副 API 返回空内容',
            message: '模型返回了空字符串（可能被静默过滤或思考 Token 耗尽）。',
            suggestion: '如使用带思考链的模型，请确认「🔌 API」的最大输出 Token 足够大（推荐 6000+），或检查预设/模型状态。',
            rawPreview: '(空回复)',
            retryable: true,
        });
    }

    const rawThreat = scanTextForErrorOrRefusal(originalRaw, settings, { isMainReply: false });
    if (rawThreat) throw rawThreat;

    let text = originalRaw;
    if (settings.stripThinkTags) {
        text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        text = text.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
        text = text.replace(/<draft>[\s\S]*?<\/draft>/gi, '').trim();
        if (/^<(think|thought)>/i.test(text) && !/<player_reply>/i.test(text)) {
            throw new DirectorBlockError({
                category: 'TRUNCATED',
                title: '思考过程耗尽最大 Token（输出被截断）',
                message: '模型在 <think> 思考阶段耗尽了最大输出 Token，尚未输出正式剧情走向指令。',
                suggestion: '请到「🔌 API」调大【最大输出 Token】（推荐 6000 以上），或改用非深度思考的快速模型。',
                rawPreview: originalRaw,
                retryable: true,
            });
        }
    }

    let checkNote = null;
    const checkMatch = text.match(/<director_check>([\s\S]*?)<\/director_check>/i);
    if (checkMatch) checkNote = checkMatch[1].trim();

    let directorNote = null;
    const noteMatch = text.match(/<director_note>([\s\S]*?)<\/director_note>/i);
    if (noteMatch) directorNote = noteMatch[1].trim();

    const replyMatch = text.match(/<player_reply>([\s\S]*?)<\/player_reply>/i);
    let reply = '';

    if (replyMatch) {
        reply = replyMatch[1].trim();
    } else if (settings.strictReplyTagGate !== false && requireReplyTag) {
        const isLengthCut = String(finishReason).toLowerCase() === 'length' || /<player_reply>/i.test(text);
        if (isLengthCut) {
            throw new DirectorBlockError({
                category: 'TRUNCATED',
                title: '回复被最大 Token 截断（未闭合标签）',
                message: '模型输出触发长度截断，未能完整闭合 </player_reply> 标签，已拦截不发送。',
                suggestion: '请到「🔌 API」将【最大输出 Token】调高到 6000 或更高后重试。',
                rawPreview: originalRaw,
                retryable: true,
            });
        }
        throw new DirectorBlockError({
            category: 'FORMAT_VIOLATION',
            title: '未通过 <player_reply> 标签契约校验（已拦截）',
            message: '模型回复未按约定包含完整的 <player_reply>...</player_reply> 标签。为防止报错文本、OOC 解释或拒答混入剧情楼层，插件已拒绝发送。',
            suggestion: '请查看下方拦截原文：如果是模型拒答/跑偏，请调整「🎨 预设」或换模型；如果该模型确实不听标签指令，可在「🛡️ 守护」关闭“严格标签契约校验”。',
            rawPreview: originalRaw,
            retryable: true,
        });
    } else {
        reply = text
            .replace(/<director_check>[\s\S]*?<\/director_check>/gi, '')
            .replace(/<director_note>[\s\S]*?<\/director_note>/gi, '')
            .replace(/<\/?(player_reply|director_note|director_check)>/gi, '')
            .trim();
    }

    let plotDone = false;
    if (/\[PLOT_DONE\]/i.test(reply)) {
        plotDone = true;
        reply = reply.replace(/\[PLOT_DONE\]/gi, '').trim();
    }

    if (settings.customCleanupRegex?.trim()) {
        try {
            const customReg = new RegExp(settings.customCleanupRegex, 'g');
            reply = reply.replace(customReg, '').trim();
        } catch { /* ignore */ }
    }

    if (!reply || reply.length < 3) {
        throw new DirectorBlockError({
            category: 'FORMAT_VIOLATION',
            title: '提取出的走向内容为空或过短',
            message: '解析 <player_reply> 后有效内容为空或不足 3 字，已拦截不发送。',
            suggestion: '请检查模型输出或调整「🧭 推进」提示词与最大输出 Token。',
            rawPreview: originalRaw,
            retryable: true,
        });
    }

    const replyThreat = scanTextForErrorOrRefusal(reply, settings, { isMainReply: false });
    if (replyThreat) throw replyThreat;

    return { reply, directorNote, checkNote, plotDone };
}

export async function generatePlayerReply(settings, task) {
    const payload = await buildDirectorPayload(settings, task);
    const { rawText, finishReason } = await callConfiguredLLM(settings, {
        messages: payload.messages,
        combinedSystemPrompt: payload.combinedSystemPrompt,
        userPrompt: payload.taskUserPrompt,
        part1Params: payload.part1.params,
    });

    return parseAndValidateDirectorOutput(rawText, settings, {
        finishReason,
        requireReplyTag: payload.requireReplyTag,
    });
}

export async function testSubApiConnection(settings) {
    if (settings.apiMode === 'main') {
        const ctx = getSTContext();
        if (typeof ctx?.generateRaw === 'function') {
            return '当前使用酒馆主连接（generateRaw 接口可用）';
        }
        throw new Error('当前酒馆未暴露 generateRaw 接口');
    }

    const url = normalizeOpenAiUrl(settings.apiBaseUrl, 'chat/completions');
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey?.trim()) {
        headers['Authorization'] = `Bearer ${settings.apiKey.trim()}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const resp = await fetch(url, {
            method: 'POST',
            headers,
            signal: controller.signal,
            body: JSON.stringify({
                model: settings.apiModel.trim(),
                max_tokens: 64,
                messages: [{ role: 'user', content: '请只回复OK' }],
            }),
        });
        if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
        }
        const data = await resp.json();
        const metaErr = inspectApiResponseMetadata(data);
        if (metaErr) throw new Error(metaErr.message);
        const reply = data?.choices?.[0]?.message?.content || '(空)';
        return `连接成功！模型回复：${String(reply).trim().slice(0, 40)}`;
    } finally {
        clearTimeout(timer);
    }
}


/**
 * Test Sub-API specifically through the active Tool-Call Shield pipeline.
 */
export async function testToolTransportConnection(settings) {
    if (settings.apiMode === 'main') {
        return '当前为酒馆主连接模式（由酒馆自身的脚本与连接处理），无需测试副 API 工具通道。';
    }
    const sampleMessages = [
        { role: 'system', content: '你是一个连通性测试助手。请严格输出：<player_reply>工具通道测试通过</player_reply>' },
        { role: 'user', content: '请立即输出测试标记。' },
    ];
    const { rawText } = await callConfiguredLLM(settings, {
        messages: sampleMessages,
        combinedSystemPrompt: sampleMessages[0].content,
        userPrompt: sampleMessages[1].content,
        taskKind: 'director_reply',
    });
    const preview = String(rawText || '').trim().slice(0, 80);
    return `通道测试成功！（模式：${settings.toolTransportEnabled ? (settings.toolTransportPipeline || 'auto') : '普通直连'}）返回：${preview || '(空)'}`;
}
