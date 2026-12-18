/**
 * Part 1 Preset Parser & Live SillyTavern Main Preset Reader.
 * Supports:
 * 1. Standard SillyTavern Chat Completion (OpenAI) Preset JSON (prompts + prompt_order + params)
 * 2. Custom / Text Completion style presets (system_prompt / content / plain .txt / .md)
 * 3. Live extraction of the currently active SillyTavern Main Preset from runtime context
 */

const ST_DYNAMIC_MARKERS = new Set([
    'chatHistory',
    'dialogueExamples',
    'charDescription',
    'charPersonality',
    'scenario',
    'personaDescription',
    'worldInfoBefore',
    'worldInfoAfter',
    'worldInfo',
]);

/**
 * Lightweight macro replacement for imported/ST presets so {{char}} / {{user}} resolve cleanly.
 */
export function replaceBasicMacros(text, { userName = '玩家', charName = '角色' } = {}) {
    let out = String(text ?? '');
    // Strip ST comment macros {{// ... }}
    out = out.replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
    // Replace {{user}} and {{char}} (case-insensitive)
    out = out.replace(/\{\{user\}\}/gi, userName);
    out = out.replace(/\{\{char\}\}/gi, charName);
    // Strip {{trim}}
    out = out.replace(/\{\{trim\}\}/gi, '');
    return out.trim();
}

/**
 * Extract ordered prompt entries and sampling params from a SillyTavern Chat Completion preset object.
 */
export function parseSillyTavernPresetObject(rawObj, fallbackName = '导入的酒馆预设') {
    if (!rawObj || typeof rawObj !== 'object') {
        throw new Error('预设内容为空或不是有效对象');
    }

    const name = String(rawObj.name || rawObj.preset_name || fallbackName).trim() || fallbackName;
    const params = extractSamplingParams(rawObj);

    // Case 1: Already in our normalized v0.2 style preset format
    if (rawObj.format === 'st-auto-plot-director-style-preset' && Array.isArray(rawObj.entries)) {
        return {
            name,
            sourceType: rawObj.sourceType || 'st_chat_completion',
            entries: rawObj.entries.map((e, idx) => ({
                identifier: String(e.identifier || `entry_${idx}`),
                name: String(e.name || `条目 ${idx + 1}`),
                role: normalizeRole(e.role),
                content: String(e.content || ''),
                enabled: e.enabled !== false,
            })),
            params,
        };
    }

    // Case 2: Standard SillyTavern Chat Completion Preset (has `prompts` array)
    if (Array.isArray(rawObj.prompts)) {
        const promptMap = new Map();
        for (const p of rawObj.prompts) {
            if (!p || typeof p !== 'object') continue;
            const id = p.identifier || p.name || `p_${promptMap.size}`;
            promptMap.set(id, p);
        }

        // Resolve prompt_order: prefer character_id === 100001 (ST global default), else last non-empty order
        let orderList = null;
        if (Array.isArray(rawObj.prompt_order) && rawObj.prompt_order.length > 0) {
            const globalOrder = rawObj.prompt_order.find(o => Number(o?.character_id) === 100001 && Array.isArray(o?.order));
            const fallbackOrder = [...rawObj.prompt_order].reverse().find(o => Array.isArray(o?.order) && o.order.length > 0);
            orderList = (globalOrder || fallbackOrder)?.order || null;
        }

        const entries = [];
        const seen = new Set();

        const pushPrompt = (p, enabledOverride = null) => {
            if (!p) return;
            const id = String(p.identifier || p.name || `entry_${entries.length}`);
            if (seen.has(id)) return;
            seen.add(id);

            // Skip dynamic ST markers (chatHistory, charDescription, worldInfoBefore, etc.)
            if (p.marker === true || ST_DYNAMIC_MARKERS.has(id)) return;

            const content = String(p.content ?? '').trim();
            if (!content) return;

            const enabled = enabledOverride !== null
                ? Boolean(enabledOverride)
                : (p.enabled !== false);

            entries.push({
                identifier: id,
                name: String(p.name || id),
                role: normalizeRole(p.role),
                content,
                enabled,
            });
        };

        if (orderList) {
            for (const item of orderList) {
                if (!item?.identifier) continue;
                const p = promptMap.get(item.identifier);
                if (p) {
                    pushPrompt(p, item.enabled);
                }
            }
            // Append any remaining non-marker prompts not listed in prompt_order (disabled by default)
            for (const p of rawObj.prompts) {
                const id = String(p?.identifier || '');
                if (id && !seen.has(id)) {
                    pushPrompt(p, false);
                }
            }
        } else {
            for (const p of rawObj.prompts) {
                pushPrompt(p, null);
            }
        }

        if (entries.length === 0) {
            throw new Error('该酒馆预设 JSON 中未找到任何包含正文内容的提示词条目');
        }

        return {
            name,
            sourceType: 'st_chat_completion',
            entries,
            params,
        };
    }

    // Case 3: SillyTavern System Prompt / Text Completion JSON (e.g. { content: "..." } or { system_prompt: "..." })
    const singleText = rawObj.system_prompt || rawObj.systemPrompt || rawObj.content || rawObj.main_prompt;
    if (typeof singleText === 'string' && singleText.trim()) {
        const entries = [{
            identifier: 'main',
            name: '主系统预设',
            role: 'system',
            content: singleText.trim(),
            enabled: true,
        }];
        if (typeof rawObj.jailbreak_prompt === 'string' && rawObj.jailbreak_prompt.trim()) {
            entries.push({
                identifier: 'jailbreak',
                name: '破限/补充指令',
                role: 'system',
                content: rawObj.jailbreak_prompt.trim(),
                enabled: true,
            });
        }
        return {
            name,
            sourceType: 'simple_json',
            entries,
            params,
        };
    }

    throw new Error('无法识别该预设文件格式：请导入 SillyTavern 导出的对话补全预设 JSON（含 prompts 字段）或纯文本 .txt/.md 文件');
}

/**
 * Parse uploaded file text (JSON or plain TXT/MD) into a Part 1 Style Preset object.
 */
export function parseStylePresetFile(fileText, fileName = '导入的预设') {
    const cleanName = String(fileName || '导入的预设').replace(/\.(json|txt|md)$/i, '');
    const trimmed = String(fileText || '').trim();
    if (!trimmed) throw new Error('导入的文件为空');

    // Try JSON first
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            // Array of {role, content} messages
            const entries = parsed
                .filter(m => m && typeof m.content === 'string' && m.content.trim())
                .map((m, idx) => ({
                    identifier: `msg_${idx}`,
                    name: m.name || `条目 ${idx + 1}`,
                    role: normalizeRole(m.role),
                    content: m.content.trim(),
                    enabled: m.enabled !== false,
                }));
            if (!entries.length) throw new Error('JSON 数组中未找到有效内容条目');
            return { name: cleanName, sourceType: 'message_array', entries, params: {} };
        }
        return parseSillyTavernPresetObject(parsed, cleanName);
    }

    // Fallback: Plain text / Markdown style preset
    return {
        name: cleanName,
        sourceType: 'plain_text',
        entries: [{
            identifier: 'plain_style',
            name: '文风/基础规则正文',
            role: 'system',
            content: trimmed,
            enabled: true,
        }],
        params: {},
    };
}

/**
 * Live-read the currently active SillyTavern Main Preset from runtime context.
 */
export function readLiveSillyTavernMainPreset(ctx) {
    if (!ctx) {
        return {
            ok: false,
            presetName: '未连接到酒馆上下文',
            entries: [],
            params: {},
            note: '未检测到 SillyTavern 上下文。',
        };
    }

    let presetName = '当前酒馆主预设';
    let rawPresetObj = null;

    // 1. Try Preset Manager for active preset name
    try {
        const pm = ctx.getPresetManager?.('openai');
        if (pm) {
            const selName = pm.getSelectedPresetName?.();
            if (selName) presetName = selName;
            // Fallback raw object from preset manager if chatCompletionSettings lacks prompts
            const byName = pm.getCompletionPresetByName?.(selName);
            if (byName && typeof byName === 'object') {
                rawPresetObj = byName;
            }
        }
    } catch { /* ignore */ }

    // 2. Prefer live chatCompletionSettings (reflects active toggles immediately)
    const liveCCS = ctx.chatCompletionSettings || window.oai_settings || null;
    const candidate = (liveCCS && Array.isArray(liveCCS.prompts) && liveCCS.prompts.length > 0)
        ? liveCCS
        : rawPresetObj;

    if (candidate && Array.isArray(candidate.prompts) && candidate.prompts.length > 0) {
        try {
            const parsed = parseSillyTavernPresetObject(candidate, presetName);
            const enabledEntries = parsed.entries.filter(e => e.enabled);
            return {
                ok: true,
                presetName,
                entries: enabledEntries,
                totalCount: parsed.entries.length,
                params: parsed.params,
                note: `已实时读取酒馆主预设「${presetName}」（启用 ${enabledEntries.length} 条有效提示词）。`,
            };
        } catch (err) {
            return {
                ok: false,
                presetName,
                entries: [],
                params: {},
                note: `解析酒馆主预设失败：${err?.message || err}`,
            };
        }
    }

    // 3. Fallback: check powerUserSettings / system_prompt (Text Completion mode)
    try {
        const sys = ctx.powerUserSettings?.sysprompt?.content || ctx.system_prompt || '';
        if (typeof sys === 'string' && sys.trim()) {
            return {
                ok: true,
                presetName: '酒馆系统提示词 (Text Completion)',
                entries: [{
                    identifier: 'st_sysprompt',
                    name: '酒馆系统提示词',
                    role: 'system',
                    content: sys.trim(),
                    enabled: true,
                }],
                totalCount: 1,
                params: {},
                note: '已读取当前文本补全模式的系统提示词。',
            };
        }
    } catch { /* ignore */ }

    return {
        ok: false,
        presetName,
        entries: [],
        params: {},
        note: '未能从当前酒馆主预设读取到对话补全 prompts 条目（请确认酒馆主连接处于 Chat Completion 模式，或改用“导入独立酒馆预设”）。',
    };
}

function normalizeRole(role) {
    const r = String(role || 'system').toLowerCase();
    if (r === 'user' || r === 'assistant' || r === 'system') return r;
    return 'system';
}

function extractSamplingParams(obj) {
    const params = {};
    const temp = obj.temperature ?? obj.temp_openai;
    const topP = obj.top_p ?? obj.top_p_openai;
    const freqP = obj.frequency_penalty ?? obj.freq_pen_openai;
    const presP = obj.presence_penalty ?? obj.pres_pen_openai;

    if (typeof temp === 'number' && !Number.isNaN(temp)) params.temperature = temp;
    if (typeof topP === 'number' && !Number.isNaN(topP)) params.top_p = topP;
    if (typeof freqP === 'number' && !Number.isNaN(freqP)) params.frequency_penalty = freqP;
    if (typeof presP === 'number' && !Number.isNaN(presP)) params.presence_penalty = presP;
    return params;
}
