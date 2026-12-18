import {
    MODULE_NAME,
    PLUGIN_VERSION,
    SETTINGS_SCHEMA_VERSION,
    STORAGE_TASK_KEY,
    STORAGE_PILL_POS_KEY,
    BUILTIN_PLOT_TEMPLATES,
    createDefaultSettings,
    createEmptyTask,
} from './defaults.js';
import { parseStylePresetFile } from './presetParser.js';

export function getSTContext() {
    try {
        return window.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

export function loadSettings() {
    const defaults = createDefaultSettings();
    const ctx = getSTContext();
    let stored = null;

    if (ctx?.extensionSettings) {
        if (!ctx.extensionSettings[MODULE_NAME]) {
            ctx.extensionSettings[MODULE_NAME] = { ...defaults };
        }
        stored = ctx.extensionSettings[MODULE_NAME];
    } else {
        try {
            const raw = localStorage.getItem(MODULE_NAME + '_settings');
            stored = raw ? JSON.parse(raw) : {};
        } catch {
            stored = {};
        }
    }

    const merged = { ...defaults, ...stored };

    // Migration from v0.1.0 -> v0.2.0
    if (!Array.isArray(merged.customPlotTemplates)) {
        merged.customPlotTemplates = [];
    }
    if (Array.isArray(stored?.customPresets) && stored.customPresets.length > 0 && merged.customPlotTemplates.length === 0) {
        merged.customPlotTemplates = stored.customPresets;
    }
    if (stored?.activePresetId && !stored?.activePlotTemplateId) {
        const legacyMap = {
            builtin_compact: 'tpl_compact',
            builtin_slice_of_life: 'tpl_slice_of_life',
            builtin_strict_beats: 'tpl_strict_beats',
            builtin_minimal_action: 'tpl_minimal_action',
        };
        merged.activePlotTemplateId = legacyMap[stored.activePresetId] || stored.activePresetId;
    }

    // Smooth schema migrations (v0.1 -> v0.3 -> v0.4)
    const prevSchema = Number(stored?.settingsSchemaVersion || 0);
    if (prevSchema < 3) {
        if (Number(merged.apiMaxTokens) <= 500) merged.apiMaxTokens = 6000;
        if (merged.errorKeywords && !/blockReason/i.test(merged.errorKeywords)) {
            merged.errorKeywords = 'blockReason|PROHIBITED_CONTENT|Generative AI Prohibited|' + merged.errorKeywords;
        }
    }
    if (prevSchema < SETTINGS_SCHEMA_VERSION) {
        // v0.4.0 defaults: enable World Info/Summary capture, MVU state reading, User Persona, and Tail Anchor
        if (stored?.includeWorldInfoAndPrompts === undefined) merged.includeWorldInfoAndPrompts = true;
        if (stored?.includeMvuState === undefined) merged.includeMvuState = true;
        if (stored?.includeUserPersona === undefined) merged.includeUserPersona = true;
        if (stored?.tailAnchorOverride === undefined) merged.tailAnchorOverride = true;
        if (stored?.enablePlayerRoleShield === undefined) merged.enablePlayerRoleShield = true;
    }
    if (prevSchema < 5) {
        if (!stored?.replyOutputStyle) merged.replyOutputStyle = 'outline_director';
        if (stored?.enableSceneStopGuard === undefined) merged.enableSceneStopGuard = true;
    }
    if (prevSchema < SETTINGS_SCHEMA_VERSION) {
        // v0.6.0: enable built-in Tool-Call Armor & Anti-Truncation for Sub-API by default
        if (stored?.toolTransportEnabled === undefined) merged.toolTransportEnabled = true;
        if (!stored?.toolTransportPipeline) merged.toolTransportPipeline = 'auto';
        if (!stored?.toolChoiceStrategy) merged.toolChoiceStrategy = 'named';
        if (!stored?.thinkingSuppressMode) merged.thinkingSuppressMode = 'auto';
        if (stored?.attachThoughtSignature === undefined) merged.attachThoughtSignature = true;
        if (stored?.textPaddingUserEnabled === undefined) merged.textPaddingUserEnabled = true;
        merged.settingsSchemaVersion = SETTINGS_SCHEMA_VERSION;
    }

    if (!Array.isArray(merged.importedStylePresets)) {
        merged.importedStylePresets = [];
    }

    if (ctx?.extensionSettings) {
        ctx.extensionSettings[MODULE_NAME] = merged;
    }
    return merged;
}

export function saveSettings(settings) {
    const ctx = getSTContext();
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[MODULE_NAME] = settings;
        try {
            ctx.saveSettingsDebounced?.();
        } catch (err) {
            console.warn('[APD] saveSettingsDebounced failed:', err);
        }
    }
    try {
        localStorage.setItem(MODULE_NAME + '_settings', JSON.stringify(settings));
    } catch { /* ignore */ }
}

// PART 1: Base / Style LLM Presets
export function getImportedStylePresets(settings) {
    return Array.isArray(settings.importedStylePresets) ? settings.importedStylePresets : [];
}

export function getActiveImportedStylePreset(settings) {
    const list = getImportedStylePresets(settings);
    if (!list.length) return null;
    return list.find(p => p.id === settings.activeStylePresetId) || list[0];
}

export function importStylePresetFromFile(settings, fileText, fileName) {
    const parsed = parseStylePresetFile(fileText, fileName);
    const preset = {
        id: 'style_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        name: parsed.name,
        sourceType: parsed.sourceType,
        importedAt: new Date().toISOString(),
        entries: parsed.entries,
        params: parsed.params || {},
    };
    settings.importedStylePresets = [...getImportedStylePresets(settings), preset];
    settings.activeStylePresetId = preset.id;
    settings.stylePresetMode = 'imported';
    saveSettings(settings);
    return preset;
}

export function createBlankStylePreset(settings, name = '新建自定义文风预设', content = '') {
    const preset = {
        id: 'style_' + Date.now(),
        name: name.trim() || '新建自定义文风预设',
        sourceType: 'manual',
        importedAt: new Date().toISOString(),
        entries: [{
            identifier: 'main_style',
            name: '主文风/规则指令',
            role: 'system',
            content: content || '请保持自然细腻的叙事文风，贴合角色性格与当前情境，避免生硬的机械腔。',
            enabled: true,
        }],
        params: {},
    };
    settings.importedStylePresets = [...getImportedStylePresets(settings), preset];
    settings.activeStylePresetId = preset.id;
    settings.stylePresetMode = 'imported';
    saveSettings(settings);
    return preset;
}

export function deleteImportedStylePreset(settings, presetId) {
    const list = getImportedStylePresets(settings).filter(p => p.id !== presetId);
    settings.importedStylePresets = list;
    if (settings.activeStylePresetId === presetId) {
        settings.activeStylePresetId = list[0]?.id || '';
    }
    saveSettings(settings);
}

export function exportActiveStylePresetPayload(settings) {
    const active = getActiveImportedStylePreset(settings);
    if (!active) throw new Error('当前没有可导出的独立基础预设');
    return {
        format: 'st-auto-plot-director-style-preset',
        version: PLUGIN_VERSION,
        exportedAt: new Date().toISOString(),
        name: active.name,
        sourceType: active.sourceType,
        entries: active.entries,
        params: active.params || {},
    };
}

// PART 2: Plot Progression Templates
export function getAllPlotTemplates(settings) {
    return [...BUILTIN_PLOT_TEMPLATES, ...(settings.customPlotTemplates || [])];
}

export function getActivePlotTemplate(settings) {
    const all = getAllPlotTemplates(settings);
    return all.find(p => p.id === settings.activePlotTemplateId) || BUILTIN_PLOT_TEMPLATES[0];
}

export function saveCustomPlotTemplate(settings, tplData) {
    const list = Array.isArray(settings.customPlotTemplates) ? [...settings.customPlotTemplates] : [];
    const clean = {
        id: tplData.id && !tplData.builtin ? tplData.id : 'tpl_custom_' + Date.now(),
        name: (tplData.name || '未命名推进模板').trim(),
        builtin: false,
        systemPrompt: String(tplData.systemPrompt || ''),
        pacingIntro: String(tplData.pacingIntro || ''),
        pacingMid: String(tplData.pacingMid || ''),
        pacingOutro: String(tplData.pacingOutro || ''),
        useDirectorNote: tplData.useDirectorNote !== false,
        enableEarlyDone: tplData.enableEarlyDone !== false,
    };

    const idx = list.findIndex(p => p.id === clean.id);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);

    settings.customPlotTemplates = list;
    settings.activePlotTemplateId = clean.id;
    saveSettings(settings);
    return clean;
}

export function deleteCustomPlotTemplate(settings, tplId) {
    settings.customPlotTemplates = (settings.customPlotTemplates || []).filter(p => p.id !== tplId);
    if (settings.activePlotTemplateId === tplId) {
        settings.activePlotTemplateId = BUILTIN_PLOT_TEMPLATES[0].id;
    }
    saveSettings(settings);
}

export function exportPlotTemplatesPayload(settings, onlyActive = true) {
    if (onlyActive) {
        const active = getActivePlotTemplate(settings);
        return {
            format: 'st-auto-plot-director-plot-template',
            version: PLUGIN_VERSION,
            exportedAt: new Date().toISOString(),
            templates: [{ ...active, builtin: false }],
        };
    }
    return {
        format: 'st-auto-plot-director-plot-template-pack',
        version: PLUGIN_VERSION,
        exportedAt: new Date().toISOString(),
        templates: (settings.customPlotTemplates || []).map(p => ({ ...p, builtin: false })),
    };
}

export function importPlotTemplatesPayload(settings, jsonText) {
    const parsed = JSON.parse(jsonText);
    let incoming = [];

    if (Array.isArray(parsed)) incoming = parsed;
    else if (Array.isArray(parsed?.templates)) incoming = parsed.templates;
    else if (Array.isArray(parsed?.presets)) incoming = parsed.presets;
    else if (parsed && typeof parsed === 'object' && typeof parsed.systemPrompt === 'string') incoming = [parsed];
    else throw new Error('JSON 格式不符合剧情推进模板规范（提示：如果要导入酒馆文风预设，请切到「🎨 预设」页导入）');

    let importedCount = 0;
    let lastId = settings.activePlotTemplateId;
    for (const item of incoming) {
        if (!item || typeof item.systemPrompt !== 'string') continue;
        const saved = saveCustomPlotTemplate(settings, {
            ...item,
            id: 'tpl_custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            builtin: false,
            name: item.name || '导入的推进模板',
        });
        lastId = saved.id;
        importedCount++;
    }

    if (importedCount === 0) throw new Error('未在文件中找到有效的剧情推进模板');
    settings.activePlotTemplateId = lastId;
    saveSettings(settings);
    return importedCount;
}

export function loadTaskState() {
    const empty = createEmptyTask();
    try {
        const raw = localStorage.getItem(STORAGE_TASK_KEY);
        if (!raw) return empty;
        return { ...empty, ...JSON.parse(raw) };
    } catch {
        return empty;
    }
}

export function saveTaskState(task) {
    try {
        localStorage.setItem(STORAGE_TASK_KEY, JSON.stringify({ ...task, updatedAt: Date.now() }));
    } catch { /* ignore */ }
}

export function loadPillPosition() {
    try {
        const raw = localStorage.getItem(STORAGE_PILL_POS_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function savePillPosition(pos) {
    try {
        localStorage.setItem(STORAGE_PILL_POS_KEY, JSON.stringify(pos));
    } catch { /* ignore */ }
}
