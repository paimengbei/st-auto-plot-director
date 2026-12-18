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

export function collectChatContext(settings) {
    const ctx = getSTContext();
    if (!ctx) {
        return {
            userName: '玩家',
            charName: '角色',
            historyText: '（当前未打开角色聊天，仅预览结构）',
            charSummary: '',
            personaSummary: '',
            hasLiveChat: false,
        };
    }

    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const visibleChat = chat.filter(m => m && !m.is_system);
    const limit = Math.max(1, Math.min(20, Number(settings.recentFloors) || 4));
    const recent = visibleChat.slice(-limit);

    const userName = ctx.name1 || '玩家';
    const charName = ctx.name2 || '角色';

    const historyLines = recent.map((m, i) => {
        const speaker = m.is_user ? `${userName}(玩家)` : `${m.name || charName}(角色)`;
        let content = String(m.mes || '').trim();
        content = content
            .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '[变量已更新]')
            .replace(/<details[\s\S]*?<\/details>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .trim();
        if (content.length > 1600) {
            content = content.slice(0, 1600) + '...(过长已省略)';
        }
        return `[最近第${i + 1}条 | ${speaker}]\n${content}`;
    });

    let charSummary = '';
    if (settings.includeCharCard && ctx.characters && ctx.characterId !== undefined && ctx.characters[ctx.characterId]) {
        const ch = ctx.characters[ctx.characterId];
        const desc = (ch.description || ch.data?.description || '').slice(0, 600);
        const scenario = (ch.scenario || ch.data?.scenario || '').slice(0, 400);
        const parts = [];
        if (ch.name) parts.push(`角色名：${ch.name}`);
        if (desc) parts.push(`简介：${desc}`);
        if (scenario) parts.push(`背景：${scenario}`);
        charSummary = parts.join('\n');
    }

    let personaSummary = '';
    if (settings.includeUserPersona) {
        try {
            const pDesc = ctx.powerUserSettings?.persona_description || '';
            if (pDesc) personaSummary = `玩家(${userName})设定：${pDesc.slice(0, 400)}`;
        } catch { /* ignore */ }
    }

    return {
        userName,
        charName,
        historyText: historyLines.join('\n\n') || '（暂无对话记录，这是剧情开始）',
        charSummary,
        personaSummary,
        hasLiveChat: true,
    };
}

export function buildPacingHint(template, currentFloor, targetFloors) {
    const ratio = targetFloors <= 1 ? 1 : currentFloor / targetFloors;
    if (currentFloor === 1 || ratio <= 0.34) {
        return template.pacingIntro || '【阶段目标：铺垫引入】自然切入剧情大纲开端。';
    }
    if (currentFloor >= targetFloors || ratio >= 0.78) {
        return template.pacingOutro || '【阶段目标：高潮收尾】推动本段剧情走向收尾落点。';
    }
    return template.pacingMid || '【阶段目标：核心推进】稳步推进关键事件与冲突互动。';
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

export function buildDirectorPayload(settings, task) {
    const template = getActivePlotTemplate(settings);
    const ctxData = collectChatContext(settings);
    const macroVars = { userName: ctxData.userName, charName: ctxData.charName };

    // === LAYER 1: Base / Style Preset (Highest Priority, First in messages[]) ===
    const part1 = resolvePart1BasePreset(settings, macroVars);

    // === LAYER 2: Plot Progression Prompt Template ===
    const plotSystemParts = [replaceBasicMacros(template.systemPrompt, macroVars)];
    const requireReplyTag = template.useDirectorNote || settings.strictReplyTagGate !== false;

    if (template.useDirectorNote) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请严格使用以下两个 XML 标签输出，不要输出标签外的多余说明：',
            '<director_note>用1~2句极简笔记更新：截至本楼已完成的剧情节点、当前局面、下一楼待推进目标（不超过80字）</director_note>',
            '<player_reply>这里写真正发送给角色扮演正文的玩家回复内容</player_reply>',
        ].join('\n'));
    } else if (requireReplyTag) {
        plotSystemParts.push([
            '',
            '【输出格式契约（系统自动解析，务必严格遵守）】',
            '请务必将真正的玩家回复包裹在 <player_reply>...</player_reply> 标签内，不要在标签外输出解释说明：',
            '<player_reply>这里写真正发送给角色扮演正文的玩家回复内容</player_reply>',
        ].join('\n'));
    }

    if (template.enableEarlyDone) {
        plotSystemParts.push(
            '如果本楼已经足以让【总体剧情大纲】自然圆满结束、无需再凑剩余楼层，请在 <player_reply> 内容最末尾加上标记 [PLOT_DONE]（系统发送前会自动隐藏该标记并提前结束自动推进）。'
        );
    }

    const plotTemplateSystemText = plotSystemParts.join('\n').trim();

    // === LAYER 3: Dynamic Task, Pacing, Director Note, Recent Chat ===
    const currentFloor = (task.completedFloors || 0) + 1;
    const targetFloors = Math.max(1, Number(task.targetFloors) || 1);
    const pacingHint = buildPacingHint(template, currentFloor, targetFloors);

    const userSections = [];
    userSections.push(`【角色与玩家】玩家：${ctxData.userName} ｜ 当前对手角色：${ctxData.charName}`);

    if (ctxData.charSummary) userSections.push(`【角色卡摘要】\n${ctxData.charSummary}`);
    if (ctxData.personaSummary) userSections.push(`【玩家人设】\n${ctxData.personaSummary}`);

    userSections.push(`【总体剧情大纲】\n${(task.outline || '（尚未填写大纲）').trim()}`);

    if (task.extraRequirement?.trim()) {
        userSections.push(`【最高优先级临时要求（本次任务务必优先遵守）】\n${task.extraRequirement.trim()}`);
    }

    userSections.push(`【当前楼层进度】第 ${currentFloor} / ${targetFloors} 楼\n${pacingHint}`);

    if (template.useDirectorNote) {
        userSections.push(
            `【上一楼导演进度笔记（防止短上下文失忆）】\n${task.directorNote?.trim() || '（本段剧情刚刚启动，尚无已完成节点）'}`
        );
    }

    userSections.push(`【最近对话记录（最近 ${settings.recentFloors} 楼）】\n${ctxData.historyText}`);
    userSections.push(`现在请严格遵循最顶部基础预设的文风与规约，按格式契约为玩家「${ctxData.userName}」写出第 ${currentFloor} 楼的回复：`);

    const taskUserPrompt = userSections.join('\n\n');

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
        part1,
        template,
        ctxData,
        requireReplyTag,
    };
}

/**
 * Parse & validate Sub-API output through Layers 2 & 3 of the Pre-Send Firewall.
 * Throws DirectorBlockError if blocked/refused/malformed so garbage NEVER enters chat!
 */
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

    // Layer 3A: Scan RAW output first (catches blockReason / PROHIBITED_CONTENT / proxy errors / refusals immediately)
    const rawThreat = scanTextForErrorOrRefusal(originalRaw, settings, { isMainReply: false });
    if (rawThreat) {
        throw rawThreat;
    }

    // Strip thinking tags if enabled
    let text = originalRaw;
    if (settings.stripThinkTags) {
        text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        text = text.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
        // If unclosed <think> ate the entire output -> truncated!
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

    let directorNote = null;
    const noteMatch = text.match(/<director_note>([\s\S]*?)<\/director_note>/i);
    if (noteMatch) {
        directorNote = noteMatch[1].trim();
    }

    const replyMatch = text.match(/<player_reply>([\s\S]*?)<\/player_reply>/i);
    let reply = '';

    // Layer 2: Strict <player_reply> Structural Contract Gate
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
        // Non-strict fallback only when user explicitly disabled strictReplyTagGate
        reply = noteMatch
            ? text.replace(/<director_note>[\s\S]*?<\/director_note>/gi, '').trim()
            : text;
        reply = reply.replace(/<\/?(player_reply|director_note)>/gi, '').trim();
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

    // Layer 3B: Scan extracted clean reply again (catches refusals even if model wrapped refusal inside <player_reply>)
    const replyThreat = scanTextForErrorOrRefusal(reply, settings, { isMainReply: false });
    if (replyThreat) {
        throw replyThreat;
    }

    return { reply, directorNote, plotDone };
}

export async function generatePlayerReply(settings, task) {
    const payload = buildDirectorPayload(settings, task);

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
            systemPrompt: payload.combinedSystemPrompt,
            prompt: payload.taskUserPrompt,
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

        const presetParams = (settings.useStylePresetParams && payload.part1.params) ? payload.part1.params : {};
        const maxTokensVal = Math.max(64, Number(settings.apiMaxTokens) || 6000);
        const body = {
            model: settings.apiModel.trim(),
            temperature: presetParams.temperature ?? (Number(settings.apiTemperature) || 0.75),
            max_tokens: maxTokensVal,
            messages: payload.messages,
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

            // Layer 1: Metadata & HTTP-200 error inspection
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
