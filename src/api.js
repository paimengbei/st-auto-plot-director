import { getSTContext, getActivePreset } from './storage.js';

/**
 * Normalize user-supplied OpenAI-compatible Base URL to /chat/completions or /models.
 */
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

/**
 * Fetch available model IDs from the sub-API endpoint.
 */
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
 * Gather compact recent chat context + optional character/user summary.
 */
export function collectChatContext(settings) {
    const ctx = getSTContext();
    if (!ctx) throw new Error('无法读取 SillyTavern 上下文，请确认已打开角色聊天界面');

    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const visibleChat = chat.filter(m => m && !m.is_system);
    const limit = Math.max(1, Math.min(20, Number(settings.recentFloors) || 4));
    const recent = visibleChat.slice(-limit);

    const userName = ctx.name1 || '玩家';
    const charName = ctx.name2 || '角色';

    const historyLines = recent.map((m, i) => {
        const speaker = m.is_user ? `${userName}(玩家)` : `${m.name || charName}(角色)`;
        let content = String(m.mes || '').trim();
        // Trim excessively long status HTML / variable blocks to save sub-API tokens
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
    };
}

/**
 * Determine dynamic pacing instruction based on currentFloor / targetFloors.
 */
export function buildPacingHint(preset, currentFloor, targetFloors) {
    const ratio = targetFloors <= 1 ? 1 : currentFloor / targetFloors;
    if (currentFloor === 1 || ratio <= 0.34) {
        return preset.pacingIntro || '【阶段目标：铺垫引入】自然切入剧情大纲开端。';
    }
    if (currentFloor >= targetFloors || ratio >= 0.78) {
        return preset.pacingOutro || '【阶段目标：高潮收尾】推动本段剧情走向收尾落点。';
    }
    return preset.pacingMid || '【阶段目标：核心推进】稳步推进关键事件与冲突互动。';
}

/**
 * Build system & user prompts for the sub-API / main-preset call.
 */
export function buildDirectorMessages(settings, task) {
    const preset = getActivePreset(settings);
    const ctxData = collectChatContext(settings);
    const currentFloor = task.completedFloors + 1;
    const targetFloors = Math.max(1, Number(task.targetFloors) || 1);
    const pacingHint = buildPacingHint(preset, currentFloor, targetFloors);

    const systemParts = [preset.systemPrompt.trim()];

    if (preset.useDirectorNote) {
        systemParts.push([
            '',
            '【输出格式要求（务必遵守）】',
            '请严格使用以下两个 XML 标签输出，不要输出标签外的多余说明：',
            '<director_note>用1~2句极简笔记更新：截至本楼已完成的剧情节点、当前局面、下一楼待推进目标（不超过80字）</director_note>',
            '<player_reply>这里写真正发送给角色扮演正文的玩家回复内容</player_reply>',
        ].join('\n'));
    }

    if (preset.enableEarlyDone) {
        systemParts.push(
            '如果本楼已经足以让【总体剧情大纲】自然圆满结束、无需再凑剩余楼层，请在 <player_reply> 内容最末尾加上标记 [PLOT_DONE]（系统发送前会自动隐藏该标记并提前结束自动推进）。'
        );
    }

    const userSections = [];
    userSections.push(`【角色与玩家】玩家：${ctxData.userName} ｜ 当前对手角色：${ctxData.charName}`);

    if (ctxData.charSummary) {
        userSections.push(`【角色卡摘要】\n${ctxData.charSummary}`);
    }
    if (ctxData.personaSummary) {
        userSections.push(`【玩家人设】\n${ctxData.personaSummary}`);
    }

    userSections.push(`【总体剧情大纲】\n${task.outline.trim()}`);

    if (task.extraRequirement?.trim()) {
        userSections.push(`【最高优先级临时要求（务必优先遵守）】\n${task.extraRequirement.trim()}`);
    }

    userSections.push(
        `【当前楼层进度】第 ${currentFloor} / ${targetFloors} 楼\n${pacingHint}`
    );

    if (preset.useDirectorNote) {
        userSections.push(
            `【上一楼导演进度笔记（防止短上下文失忆）】\n${task.directorNote?.trim() || '（本段剧情刚刚启动，尚无已完成节点）'}`
        );
    }

    userSections.push(`【最近对话记录（最近 ${settings.recentFloors} 楼）】\n${ctxData.historyText}`);
    userSections.push(`现在请为玩家「${ctxData.userName}」写出第 ${currentFloor} 楼的回复：`);

    return {
        systemPrompt: systemParts.join('\n'),
        userPrompt: userSections.join('\n\n'),
        preset,
    };
}

/**
 * Parse sub-API raw output: extract <director_note>, <player_reply>, [PLOT_DONE], strip <think>.
 */
export function parseDirectorOutput(rawText, settings) {
    let text = String(rawText || '').trim();

    if (settings.stripThinkTags) {
        text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        text = text.replace(/<thought>[\s\S]*?<\/thought>/gi, '').trim();
    }

    let directorNote = null;
    const noteMatch = text.match(/<director_note>([\s\S]*?)<\/director_note>/i);
    if (noteMatch) {
        directorNote = noteMatch[1].trim();
    }

    let reply = text;
    const replyMatch = text.match(/<player_reply>([\s\S]*?)<\/player_reply>/i);
    if (replyMatch) {
        reply = replyMatch[1].trim();
    } else if (noteMatch) {
        // Model closed director_note but forgot player_reply tag
        reply = text.replace(/<director_note>[\s\S]*?<\/director_note>/gi, '').trim();
    }

    // Strip any dangling XML tags if model half-formatted
    reply = reply.replace(/<\/?(player_reply|director_note)>/gi, '').trim();

    let plotDone = false;
    if (/\[PLOT_DONE\]/i.test(reply)) {
        plotDone = true;
        reply = reply.replace(/\[PLOT_DONE\]/gi, '').trim();
    }

    if (settings.customCleanupRegex?.trim()) {
        try {
            const customReg = new RegExp(settings.customCleanupRegex, 'g');
            reply = reply.replace(customReg, '').trim();
        } catch {
            // ignore invalid custom cleanup regex
        }
    }

    return {
        reply,
        directorNote,
        plotDone,
    };
}

/**
 * Call either custom OpenAI-compatible Sub-API or SillyTavern Main Preset (generateRaw).
 */
export async function generatePlayerReply(settings, task) {
    const { systemPrompt, userPrompt } = buildDirectorMessages(settings, task);

    let rawText = '';
    if (settings.apiMode === 'main') {
        const ctx = getSTContext();
        if (!ctx || typeof ctx.generateRaw !== 'function') {
            throw new Error('当前酒馆环境不支持 generateRaw，请改用独立副 API 模式');
        }
        rawText = await ctx.generateRaw({
            systemPrompt,
            prompt: userPrompt,
            trimNames: false,
        });
    } else {
        const url = normalizeOpenAiUrl(settings.apiBaseUrl, 'chat/completions');
        if (!settings.apiModel?.trim()) {
            throw new Error('副 API 模型名称不能为空');
        }
        const headers = { 'Content-Type': 'application/json' };
        if (settings.apiKey?.trim()) {
            headers['Authorization'] = `Bearer ${settings.apiKey.trim()}`;
        }

        const body = {
            model: settings.apiModel.trim(),
            temperature: Number(settings.apiTemperature) || 0.75,
            max_tokens: Number(settings.apiMaxTokens) || 500,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
        };

        const timeoutMs = Math.max(10, Number(settings.apiTimeoutSec) || 45) * 1000;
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
                throw new Error(`副 API 返回 HTTP ${resp.status}: ${errText.slice(0, 220)}`);
            }
            const data = await resp.json();
            rawText = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? '';
        } catch (err) {
            if (err?.name === 'AbortError') {
                throw new Error(`副 API 请求超时（>${Math.round(timeoutMs / 1000)}秒）`);
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    const parsed = parseDirectorOutput(rawText, settings);
    if (!parsed.reply || parsed.reply.length < 3) {
        throw new Error('副 API 返回内容为空或过短');
    }
    return parsed;
}

/**
 * Simple connectivity test for Custom Sub-API.
 */
export async function testSubApiConnection(settings) {
    if (settings.apiMode === 'main') {
        const ctx = getSTContext();
        if (typeof ctx?.generateRaw === 'function') {
            return '当前使用酒馆主预设（generateRaw 接口可用）';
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
                max_tokens: 16,
                messages: [{ role: 'user', content: '请只回复OK' }],
            }),
        });
        if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
        }
        const data = await resp.json();
        const reply = data?.choices?.[0]?.message?.content || '(空)';
        return `连接成功！模型回复：${String(reply).trim().slice(0, 40)}`;
    } finally {
        clearTimeout(timer);
    }
}
