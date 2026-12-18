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

/**
 * Parse user's floor-by-floor storyboard text into an array of beats.
 * Supports lines like "1. ...", "第1楼：...", or plain newline-separated beats.
 */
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
        return template.pacingIntro || '【阶段目标：切入大纲】自然切入剧情大纲开端。';
    }
    if (currentFloor >= targetFloors || ratio >= 0.78) {
        return template.pacingOutro || '【阶段目标：高潮收尾】推动本段剧情走向收尾落点。';
    }
    return template.pacingMid || '【阶段目标：核心落实】稳步推进关键事件与指定氛围互动。';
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
 * Assemble v0.4.0 Tail-Anchored Sandwich Payload:
 *  [Layer 1] Part 1 Base / Style Preset (Highest Priority Top)
 *  [Layer 2] Player Role Shield + Part 2 Plot Progression Template + XML Output Contract
 *  [Layer 3] Rich Background (Full Char Card + Persona + World Info/Summaries + MVU State + Recent Floors)
 *  [Layer 4] TAIL-ANCHORED MANDATORY DIRECTIVE (Right at the VERY BOTTOM before LLM generates!)
 */
export async function buildDirectorPayload(settings, task) {
    const template = getActivePlotTemplate(settings);
    const ctxData = await collectRichChatContext(settings, task.outline || '');
    const macroVars = { userName: ctxData.userName, charName: ctxData.charName };

    // === LAYER 1: Base / Style Preset ===
    const part1 = resolvePart1BasePreset(settings, macroVars);

    // === LAYER 2: Player Role Shield + Plot Progression Template ===
    const plotSystemParts = [];

    if (settings.enablePlayerRoleShield !== false && part1.messages.length > 0) {
        plotSystemParts.push([
            '【⚠️ 角色身份与优先级声明（必读）】',
            `上方基础预设仅用于提供文风质感、描写尺度与创作自由度。如果上方基础预设里有“你是旁白/GM”“输出长篇正文”“输出状态栏/变量更新”等针对正文主 AI 的规则，在本次代写任务中【全部暂时失效】。`,
            `你现在的唯一身份是玩家「${ctxData.userName}」本人！你只需要写出玩家本人的下一句言行来强力推动用户的剧情大纲，绝不抢写角色「${ctxData.charName}」的反应，也绝不输出状态栏或变量代码。`,
            '',
        ].join('\n'));
    }

    plotSystemParts.push(replaceBasicMacros(template.systemPrompt, macroVars));

    const requireReplyTag = template.useDirectorNote || settings.strictReplyTagGate !== false;

    if (template.useDirectorNote) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请严格按顺序输出以下三个 XML 标签，不要在标签外输出任何解释说明：',
            '<director_check>先自检1~2句：上一楼正文是否落实了用户的核心要求（如指定剧情/暧昧互动）？如果跑偏或敷衍了，本楼我准备用什么具体动作/台词把它强拉回正轨？</director_check>',
            '<director_note>更新本段剧情记忆摘要（不超过200字）：截至本楼已发生的剧情事实、当前双方关系/氛围进展、下一楼待完成的剩余要求</director_note>',
            '<player_reply>这里写真正发送给酒馆的玩家回复（必须是具体、主动、紧扣本楼强制要求的言行动作）</player_reply>',
        ].join('\n'));
    } else if (requireReplyTag) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请务必将真正的玩家回复包裹在 <player_reply>...</player_reply> 标签内：',
            '<player_reply>这里写真正发送给酒馆的玩家回复</player_reply>',
        ].join('\n'));
    }

    if (template.enableEarlyDone) {
        plotSystemParts.push(
            '只有当【总体剧情大纲】的所有核心要求都已真正完成、无需再续楼层时，才可在 <player_reply> 末尾加 [PLOT_DONE]（否则严禁提前结束）。'
        );
    }

    const plotTemplateSystemText = plotSystemParts.join('\n').trim();

    // === LAYER 3: Rich Background Context (World Info + Full Card + MVU + Recent Chat) ===
    const currentFloor = (task.completedFloors || 0) + 1;
    const targetFloors = Math.max(1, Number(task.targetFloors) || 1);
    const pacingHint = buildPacingHint(template, currentFloor, targetFloors);
    const beats = parseFloorPlanBeats(task.floorPlanText);
    const currentBeat = beats[currentFloor - 1] || '';

    const contextSections = [];
    contextSections.push(`【登场身份】玩家（由你扮演）：${ctxData.userName} ｜ 对手角色（由正文主AI扮演）：${ctxData.charName}`);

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
            `【插件剧情记忆摘要（本轮已推进记录）】\n${task.directorNote?.trim() || '（本轮推进刚刚开始，尚未产生已推进节点）'}`
        );
    }
    contextSections.push(`【最近对话记录（最近 ${ctxData.stats.historyFloors} 楼）】\n${ctxData.historyText}`);

    // === LAYER 4: TAIL-ANCHORED MANDATORY DIRECTIVE (Highest Recency Attention!) ===
    const directiveParts = [];
    directiveParts.push('========================================');
    directiveParts.push(`🚨【第 ${currentFloor} / ${targetFloors} 楼 · 强制执行总指令（最高优先级，严禁无视或改版）】🚨`);
    directiveParts.push(`【用户指定的总体剧情大纲（必须忠实落实，不许擅自换题或和谐敷衍）】\n${(task.outline || '（尚未填写大纲）').trim()}`);

    if (beats.length > 0) {
        const planPreview = beats.map((b, i) => {
            const mark = i + 1 < currentFloor ? '[✓已完成]' : (i + 1 === currentFloor ? '[👉本楼必做]' : '[待后续]');
            return `${i + 1}. ${mark} ${b}`;
        }).join('\n');
        directiveParts.push(`【分楼剧本总览】\n${planPreview}`);
    }

    if (currentBeat) {
        directiveParts.push(`🎯【本楼（第 ${currentFloor} 楼）必须完成的具体剧本节点】\n>>> ${currentBeat} <<<`);
    } else {
        directiveParts.push(`🎯【当前阶段节奏要求】\n${pacingHint}`);
    }

    if (task.extraRequirement?.trim()) {
        directiveParts.push(`🔥【最高优先级临时要求（本楼必须体现）】\n${task.extraRequirement.trim()}`);
    }

    directiveParts.push(
        `现在请站在玩家「${ctxData.userName}」的立场，严格按照上面的【总体剧情大纲】${currentBeat ? '和【本楼必做剧本节点】' : ''}写出第 ${currentFloor} 楼回复。切记：不要和稀泥、不要自己另编无关剧情，必须用具体主动的台词与动作把剧情和指定氛围落实到位！`
    );
    directiveParts.push('========================================');

    const tailDirectiveText = directiveParts.join('\n\n');

    // Assemble final user prompt (with tail anchoring enabled by default, or classic top placement if disabled)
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
        requireReplyTag,
        currentBeat,
    };
}

/**
 * Shared low-level LLM call helper used by both generatePlayerReply and generateFloorPlan.
 */
async function callConfiguredLLM(settings, { messages, combinedSystemPrompt, userPrompt, part1Params = {} }) {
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
        const body = {
            model: settings.apiModel.trim(),
            temperature: presetParams.temperature ?? (Number(settings.apiTemperature) || 0.75),
            max_tokens: maxTokensVal,
            messages,
        };
        if (typeof presetParams.top_p === 'number') body.top_p = presetParams.top_p;
        if (typeof presetParams.frequency_penalty === 'number') body.frequency_penalty = presetParams.frequency_penalty;
        if (typeof presetParams.presence_penalty === 'number') body.presence_penalty = presetParams.presence_penalty;

        const timeoutMs = Math.max(10, Number(settings.apiTimeoutSec) || 60) * 1000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const resp = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal: controller.signal,
            });

            if (!resp.ok) {
                const errText = await resp.text().catch(() => '');
                const isAuth = resp.status === 401 || resp.status === 403 || resp.status === 404;
                const isPolicy = /PROHIBITED_CONTENT|blockReason|content_filter|SAFETY/i.test(errText);
                throw new DirectorBlockError({
                    category: isPolicy ? 'POLICY_BLOCK' : (isAuth ? 'AUTH_OR_CONFIG' : 'PROXY_ERROR'),
                    title: isPolicy ? `副 API 审核拦截 (HTTP ${resp.status})` : `副 API 请求失败 (HTTP ${resp.status})`,
                    message: `HTTP ${resp.status}: ${errText.slice(0, 220)}`,
                    suggestion: isPolicy
                        ? '上游接口返回了审核拦截错误，请调整「🎨 预设」、修改大纲或更换模型。'
                        : (isAuth ? '请检查「🔌 API」的地址、API Key 和模型名。' : '可能是网络或节点波动，插件将按设置自动重试。'),
                    rawPreview: errText,
                    retryable: !isPolicy && !isAuth,
                });
            }

            const data = await resp.json();
            const metaErr = inspectApiResponseMetadata(data);
            if (metaErr) throw metaErr;

            const choice = data?.choices?.[0];
            finishReason = choice?.finish_reason || choice?.finishReason || '';
            rawText = choice?.message?.content ?? choice?.text ?? '';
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
        } finally {
            clearTimeout(timer);
        }
    }

    return { rawText, finishReason };
}

/**
 * NEW in v0.4.0: One-click AI Storyboard Splitter (把用户大纲拆解成精确的逐楼必做剧本)
 */
export async function generateFloorPlan(settings, task) {
    if (!task.outline?.trim()) throw new Error('请先填写【剧情方向 / 大纲】再生成分楼剧本');
    const targetFloors = Math.max(1, Math.min(50, Number(task.targetFloors) || 5));
    const ctxData = await collectRichChatContext(settings, task.outline);
    const macroVars = { userName: ctxData.userName, charName: ctxData.charName };
    const part1 = resolvePart1BasePreset(settings, macroVars);

    const plannerSys = [
        '你是专业的互动剧情分镜编剧。你的任务是把用户的【总体剧情大纲】与【临时要求】精确拆解成指定楼层数的《分楼执行剧本》，每一楼写明玩家在这一楼具体要做的行动、话术方向和要达成的情感/剧情节点。',
        '',
        '硬性要求：',
        `1. 必须严格输出恰好 ${targetFloors} 行，每行对应一楼，格式必须为：`,
        '1. 本楼具体行动与必须落地的剧情/情感节点',
        '2. ...',
        '2. 100% 忠实保留用户大纲里的所有关键词与氛围要求（如暧昧互动、特定事件、冲突、转折等），严禁擅自删改或淡化。',
        '3. 紧密衔接当前对话局面、角色卡与世界书设定，不编造冲突设定。',
        '4. 把最终的剧本包裹在 <floor_plan>...</floor_plan> 标签内输出，不要输出多余废话。',
    ].join('\n');

    const plannerUserParts = [];
    plannerUserParts.push(`【角色与玩家】玩家：${ctxData.userName} ｜ 角色：${ctxData.charName}`);
    if (ctxData.charSummary) plannerUserParts.push(`【角色卡摘要】\n${ctxData.charSummary.slice(0, 1200)}`);
    if (ctxData.worldInfoAndSummaryText) plannerUserParts.push(`【世界书与前情摘要】\n${ctxData.worldInfoAndSummaryText.slice(0, 1800)}`);
    if (ctxData.mvuStateText) plannerUserParts.push(`【当前 MVU 变量】\n${ctxData.mvuStateText.slice(0, 800)}`);
    plannerUserParts.push(`【最近对话】\n${ctxData.historyText.slice(-1800)}`);
    plannerUserParts.push(`【用户总体剧情大纲】\n${task.outline.trim()}`);
    if (task.extraRequirement?.trim()) {
        plannerUserParts.push(`【最高优先级临时要求】\n${task.extraRequirement.trim()}`);
    }
    plannerUserParts.push(`请将上述要求精确拆解为 ${targetFloors} 楼的具体剧本，包裹在 <floor_plan>...</floor_plan> 中输出：`);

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
        if (/^<(think|thought)>/i.test(text) && !/<player_reply>/i.test(text)) {
            throw new DirectorBlockError({
                category: 'TRUNCATED',
                title: '思考过程耗尽最大 Token（输出被截断）',
                message: '模型在 <think> 思考阶段耗尽了最大输出 Token，尚未输出正式玩家回复。',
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
            title: '提取出的玩家回复为空或过短',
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
