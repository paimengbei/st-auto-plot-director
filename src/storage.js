import {
    MODULE_NAME,
    STORAGE_TASK_KEY,
    STORAGE_PILL_POS_KEY,
    BUILTIN_PRESETS,
    createDefaultSettings,
    createEmptyTask,
} from './defaults.js';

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
    if (!Array.isArray(merged.customPresets)) {
        merged.customPresets = [];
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
    } catch {
        // ignore storage quota issues
    }
}

export function getAllPresets(settings) {
    return [...BUILTIN_PRESETS, ...(settings.customPresets || [])];
}

export function getActivePreset(settings) {
    const all = getAllPresets(settings);
    return all.find(p => p.id === settings.activePresetId) || BUILTIN_PRESETS[0];
}

export function saveCustomPreset(settings, presetData) {
    const list = Array.isArray(settings.customPresets) ? [...settings.customPresets] : [];
    const clean = {
        id: presetData.id && !presetData.builtin ? presetData.id : 'custom_' + Date.now(),
        name: (presetData.name || '未命名预设').trim(),
        builtin: false,
        systemPrompt: String(presetData.systemPrompt || ''),
        pacingIntro: String(presetData.pacingIntro || ''),
        pacingMid: String(presetData.pacingMid || ''),
        pacingOutro: String(presetData.pacingOutro || ''),
        useDirectorNote: presetData.useDirectorNote !== false,
        enableEarlyDone: presetData.enableEarlyDone !== false,
    };

    const idx = list.findIndex(p => p.id === clean.id);
    if (idx >= 0) {
        list[idx] = clean;
    } else {
        list.push(clean);
    }
    settings.customPresets = list;
    settings.activePresetId = clean.id;
    saveSettings(settings);
    return clean;
}

export function deleteCustomPreset(settings, presetId) {
    settings.customPresets = (settings.customPresets || []).filter(p => p.id !== presetId);
    if (settings.activePresetId === presetId) {
        settings.activePresetId = BUILTIN_PRESETS[0].id;
    }
    saveSettings(settings);
}

export function exportPresetsPayload(settings, onlyActive = false) {
    if (onlyActive) {
        const active = getActivePreset(settings);
        return {
            format: 'st-auto-plot-director-preset',
            version: '0.1.0',
            exportedAt: new Date().toISOString(),
            presets: [{ ...active, builtin: false }],
        };
    }
    return {
        format: 'st-auto-plot-director-preset-pack',
        version: '0.1.0',
        exportedAt: new Date().toISOString(),
        presets: (settings.customPresets || []).map(p => ({ ...p, builtin: false })),
    };
}

export function importPresetsPayload(settings, jsonText) {
    const parsed = JSON.parse(jsonText);
    let incoming = [];

    if (Array.isArray(parsed)) {
        incoming = parsed;
    } else if (Array.isArray(parsed?.presets)) {
        incoming = parsed.presets;
    } else if (parsed && typeof parsed === 'object' && typeof parsed.systemPrompt === 'string') {
        incoming = [parsed];
    } else {
        throw new Error('JSON 格式不符合本插件预设规范（缺少 presets 数组或 systemPrompt 字段）');
    }

    let importedCount = 0;
    let lastId = settings.activePresetId;
    for (const item of incoming) {
        if (!item || typeof item.systemPrompt !== 'string') continue;
        const saved = saveCustomPreset(settings, {
            ...item,
            id: 'custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            builtin: false,
            name: item.name || '导入的预设',
        });
        lastId = saved.id;
        importedCount++;
    }

    if (importedCount === 0) {
        throw new Error('未在文件中找到有效预设');
    }

    settings.activePresetId = lastId;
    saveSettings(settings);
    return importedCount;
}

export function loadTaskState() {
    const empty = createEmptyTask();
    try {
        const raw = localStorage.getItem(STORAGE_TASK_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw);
        return { ...empty, ...parsed };
    } catch {
        return empty;
    }
}

export function saveTaskState(task) {
    try {
        localStorage.setItem(STORAGE_TASK_KEY, JSON.stringify({
            ...task,
            updatedAt: Date.now(),
        }));
    } catch {
        // ignore
    }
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
    } catch {
        // ignore
    }
}
