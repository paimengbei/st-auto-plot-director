/**
 * Full Context & Lore Radar (v0.4.0)
 * Pulls the SAME lore/summary context that SillyTavern's Prompt Viewer (提示词查看器) sees:
 *  1. Captures CHAT_COMPLETION_PROMPT_READY snapshots (extracting World Info / lore / summary blocks)
 *  2. Reads ctx.extensionPrompts (Memory/Summary extensions, Author's Note, World Info injections, DB tables)
 *  3. Reads full Character Card (description + personality + scenario + first_mes hint) & User Persona
 *  4. Reads live MVU stat_data snapshot so the sub-API knows exact affection/location/inventory/status
 *  5. Reads recent N chat floors cleanly
 */

import { getSTContext } from './storage.js';
import { readLiveSillyTavernMainPreset } from './presetParser.js';
import { detectMvuRuntime } from './mvuGuard.js';

let cachedPromptViewerBlocks = [];
let cachedPromptViewerAt = 0;
let cachedChatSignature = '';
let promptCaptureHooked = false;

function getChatSignature(ctx) {
    try {
        return `${ctx?.characterId ?? 'none'}::${ctx?.chatId ?? ''}`;
    } catch {
        return '';
    }
}

/**
 * Hook SillyTavern's CHAT_COMPLETION_PROMPT_READY event so we automatically capture
 * World Info & injected summary blocks from the exact prompt shown in Prompt Viewer (提示词查看器).
 */
export function initPromptViewerCapture() {
    if (promptCaptureHooked) return;
    const ctx = getSTContext();
    const eventSource = ctx?.eventSource;
    const eventTypes = ctx?.event_types;
    if (!eventSource?.on || !eventTypes?.CHAT_COMPLETION_PROMPT_READY) return;

    promptCaptureHooked = true;
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, (eventData) => {
        try {
            const messages = Array.isArray(eventData?.chat) ? eventData.chat : [];
            if (!messages.length) return;
            const liveCtx = getSTContext();
            const extracted = extractLoreBlocksFromPromptMessages(messages, liveCtx);
            cachedPromptViewerBlocks = extracted;
            cachedPromptViewerAt = Date.now();
            cachedChatSignature = getChatSignature(liveCtx);
        } catch (err) {
            console.warn('[APD] Failed to capture CHAT_COMPLETION_PROMPT_READY:', err);
        }
    });
}

/**
 * Filter out duplicated base preset texts and raw chat history turns from Prompt Viewer messages,
 * keeping World Info (世界书), Memory/Summaries (总结/数据库), and Story Context injections.
 */
function extractLoreBlocksFromPromptMessages(messages, ctx) {
    const presetFingerprints = new Set();
    try {
        const livePreset = readLiveSillyTavernMainPreset(ctx);
        for (const e of (livePreset.entries || [])) {
            const norm = normalizeFingerprint(e.content);
            if (norm.length >= 24) presetFingerprints.add(norm);
        }
    } catch { /* ignore */ }

    const chatFingerprints = new Set();
    try {
        const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
        for (const m of chat.slice(-30)) {
            const norm = normalizeFingerprint(m?.mes);
            if (norm.length >= 20) chatFingerprints.add(norm);
        }
    } catch { /* ignore */ }

    const charFingerprints = new Set();
    try {
        const ch = ctx?.characters?.[ctx?.characterId];
        if (ch) {
            for (const f of [ch.description, ch.personality, ch.scenario, ch.data?.description, ch.data?.personality, ch.data?.scenario]) {
                const norm = normalizeFingerprint(f);
                if (norm.length >= 20) charFingerprints.add(norm);
            }
        }
    } catch { /* ignore */ }

    const kept = [];
    const seen = new Set();

    for (const msg of messages) {
        if (!msg || typeof msg.content !== 'string') continue;
        // Prompt Viewer injects World Info / Memory / Author's Note primarily as system messages
        // (or messages explicitly tagged with identifier/name)
        const role = String(msg.role || '').toLowerCase();
        const raw = msg.content.trim();
        if (!raw || raw.length < 12) continue;

        const fp = normalizeFingerprint(raw);
        if (seen.has(fp)) continue;
        if (presetFingerprints.has(fp)) continue;
        if (chatFingerprints.has(fp)) continue;
        if (charFingerprints.has(fp)) continue;

        // Skip obvious pure dialogue turns from user/assistant unless they look like lore/summary/worldbook blocks
        if (role !== 'system') {
            const looksLikeLore = /\[(?:World Info|Lore|Summary|Memory|Author's Note|世界书|背景|设定|前情|摘要|总结|角色信息|状态)/i.test(raw)
                || /<(?:world_info|lorebook|summary|memory|status|setting|character_info)/i.test(raw);
            if (!looksLikeLore) continue;
        }

        // Skip huge style/jailbreak blocks that might have been slightly macro-modified from main preset
        if (/jailbreak|assistant\s+response\s+guidelines|writing\s+style\s+rules/i.test(raw.slice(0, 120))) {
            continue;
        }

        seen.add(fp);
        kept.push({
            source: '提示词查看器(世界书/注入)',
            content: cleanNoiseBlocks(raw),
        });
    }
    return kept.filter(k => k.content.length >= 10);
}

function normalizeFingerprint(str) {
    return String(str || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function cleanNoiseBlocks(text) {
    return String(text || '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .trim();
}

/**
 * Read active SillyTavern extensionPrompts (Summary/Memory, Author's Note, World Info, DB tables, etc.)
 */
function readExtensionPrompts(ctx) {
    const blocks = [];
    const ep = ctx?.extensionPrompts;
    if (!ep || typeof ep !== 'object') return blocks;

    for (const [key, item] of Object.entries(ep)) {
        if (!item) continue;
        const val = typeof item === 'string' ? item : item.value;
        if (typeof val !== 'string' || !val.trim()) continue;
        // Skip our own plugin if ever registered
        if (key.includes('auto_plot_director')) continue;

        const cleaned = cleanNoiseBlocks(val);
        if (cleaned.length < 8) continue;

        let friendly = key;
        if (/memory|summary|summarize/i.test(key)) friendly = `酒馆记忆摘要(${key})`;
        else if (/floating|note|author/i.test(key)) friendly = `作者注释(${key})`;
        else if (/world|lore|wi/i.test(key)) friendly = `世界书(${key})`;
        else if (/vector|rag/i.test(key)) friendly = `向量记忆(${key})`;

        blocks.push({ source: friendly, content: cleaned });
    }
    return blocks;
}

/**
 * Try reading active World Info entries directly via SillyTavern context APIs (fallback when Prompt Viewer hasn't fired yet).
 */
async function tryDirectWorldInfoLookup(ctx, recentTexts, outlineText) {
    const blocks = [];
    try {
        // Some ST builds expose getWorldInfoPrompt(chatArray, maxContext, isDryRun)
        if (typeof ctx?.getWorldInfoPrompt === 'function') {
            const probeLines = [...recentTexts];
            if (outlineText?.trim()) probeLines.push(outlineText.trim());
            const res = await ctx.getWorldInfoPrompt(probeLines, 16000, true);
            if (res) {
                const parts = [];
                if (typeof res === 'string' && res.trim()) parts.push(res.trim());
                else if (typeof res === 'object') {
                    for (const k of ['worldInfoBefore', 'worldInfoAfter', 'worldInfoString']) {
                        if (typeof res[k] === 'string' && res[k].trim()) parts.push(res[k].trim());
                    }
                    if (res.worldInfoDepth && typeof res.worldInfoDepth === 'object') {
                        for (const item of Object.values(res.worldInfoDepth)) {
                            const txt = typeof item === 'string' ? item : (item?.entries?.join?.('\n') || item?.content || '');
                            if (txt && txt.trim()) parts.push(txt.trim());
                        }
                    }
                }
                for (const p of parts) {
                    const cleaned = cleanNoiseBlocks(p);
                    if (cleaned.length >= 10) {
                        blocks.push({ source: '世界书(实时扫描)', content: cleaned });
                    }
                }
            }
        }
    } catch (err) {
        console.warn('[APD] Direct getWorldInfoPrompt fallback skipped:', err);
    }
    return blocks;
}

/**
 * Read current MVU stat_data (character affection, location, status, relationships, etc.)
 */
function readCurrentMvuState(ctx, maxChars = 1800) {
    try {
        const mvu = detectMvuRuntime();
        if (!mvu || typeof mvu.getMvuData !== 'function') return '';
        const chatLen = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
        const lastId = Math.max(0, chatLen - 1);
        const data = mvu.getMvuData({ type: 'message', message_id: lastId });
        const stat = data?.stat_data ?? data;
        if (!stat || typeof stat !== 'object') return '';

        // Strip bulky internal metadata keys like $meta / _meta
        const compact = JSON.stringify(stat, (k, v) => (k.startsWith('$') ? undefined : v), 2);
        if (!compact || compact === '{}') return '';
        return compact.length > maxChars ? compact.slice(0, maxChars) + '\n...(MVU变量过长已截断)' : compact;
    } catch {
        return '';
    }
}

/**
 * Collect ALL context sources cleanly & transparently for the Sub-API + Context Radar UI.
 */
export async function collectRichChatContext(settings, outlineText = '') {
    initPromptViewerCapture();
    const ctx = getSTContext();

    if (!ctx) {
        return {
            userName: '玩家',
            charName: '角色',
            historyText: '（当前未打开角色聊天，仅预览结构）',
            lastFloorSpeaker: '',
            lastFloorFullText: '',
            lastFloorEndingText: '',
            charSummary: '',
            personaSummary: '',
            worldInfoAndSummaryText: '',
            mvuStateText: '',
            hasLiveChat: false,
            stats: {
                charChars: 0,
                personaChars: 0,
                loreChars: 0,
                loreSources: [],
                mvuChars: 0,
                historyChars: 0,
                historyFloors: 0,
                promptViewerCaptured: false,
            },
        };
    }

    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const visibleChat = chat.filter(m => m && !m.is_system);
    const limit = Math.max(1, Math.min(20, Number(settings.recentFloors) || 6));
    const recent = visibleChat.slice(-limit);

    const userName = ctx.name1 || '玩家';
    const charName = ctx.name2 || '角色';

    const recentRawTexts = [];
    const historyLines = recent.map((m, i) => {
        const speaker = m.is_user ? `${userName}(玩家)` : `${m.name || charName}(角色)`;
        let content = String(m.mes || '').trim();
        recentRawTexts.push(content);
        content = content
            .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '[变量已更新]')
            .replace(/<details[\s\S]*?<\/details>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .trim();
        if (content.length > 2000) {
            content = content.slice(0, 2000) + '...(过长已省略)';
        }
        return `[最近第${i + 1}条 | ${speaker}]\n${content}`;
    });
    const historyText = historyLines.join('\n\n') || '（暂无对话记录，这是剧情开始）';

    // v0.5.0: Separately extract the EXACT most recent message (usually the last main AI story floor)
    // so the sub-API MUST anchor on how the previous floor actually ended without hallucinating or teleporting!
    let lastFloorSpeaker = '';
    let lastFloorFullText = '';
    let lastFloorEndingText = '';
    const lastVisibleMsg = visibleChat[visibleChat.length - 1];
    if (lastVisibleMsg && lastVisibleMsg.mes) {
        lastFloorSpeaker = lastVisibleMsg.is_user
            ? `${userName}(玩家)`
            : `${lastVisibleMsg.name || charName}(上一楼正文主AI)`;
        let cleanLast = String(lastVisibleMsg.mes || '')
            .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '')
            .replace(/<details[\s\S]*?<\/details>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<[^>]+>/g, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        // Keep up to the last 2200 chars of the previous floor (prioritizing the ending!)
        lastFloorFullText = cleanLast.length > 2200
            ? '...(前段略)...\n' + cleanLast.slice(-2200)
            : cleanLast;
        lastFloorEndingText = cleanLast.length > 650
            ? '...(上文略)...\n' + cleanLast.slice(-650)
            : cleanLast;
    }

    // 1. Full Character Card (no tiny 600-char chop!)
    let charSummary = '';
    if (settings.includeCharCard && ctx.characters && ctx.characterId !== undefined && ctx.characters[ctx.characterId]) {
        const ch = ctx.characters[ctx.characterId];
        const desc = String(ch.description || ch.data?.description || '').trim();
        const personality = String(ch.personality || ch.data?.personality || '').trim();
        const scenario = String(ch.scenario || ch.data?.scenario || '').trim();
        const parts = [];
        if (ch.name) parts.push(`角色名：${ch.name}`);
        if (desc) parts.push(`角色设定：\n${desc}`);
        if (personality) parts.push(`性格特征：\n${personality}`);
        if (scenario) parts.push(`背景场景：\n${scenario}`);
        const maxCharLen = Math.max(500, Number(settings.charCardMaxChars) || 3000);
        const joined = parts.join('\n\n');
        charSummary = joined.length > maxCharLen ? joined.slice(0, maxCharLen) + '\n...(角色卡超长已截断)' : joined;
    }

    // 2. User Persona
    let personaSummary = '';
    if (settings.includeUserPersona) {
        try {
            const pDesc = String(ctx.powerUserSettings?.persona_description || '').trim();
            if (pDesc) {
                personaSummary = `玩家(${userName})人设：\n${pDesc.slice(0, 1200)}`;
            }
        } catch { /* ignore */ }
    }

    // 3. World Info + Extension Summaries + Prompt Viewer Snapshot
    let worldInfoAndSummaryText = '';
    const loreSources = [];
    const currentSig = getChatSignature(ctx);
    const hasFreshViewerCache = cachedPromptViewerBlocks.length > 0 && cachedChatSignature === currentSig;

    if (settings.includeWorldInfoAndPrompts !== false) {
        const collectedBlocks = [];
        const dedupSet = new Set();

        const addBlock = (b) => {
            if (!b?.content) return;
            const fp = normalizeFingerprint(b.content);
            if (dedupSet.has(fp)) return;
            dedupSet.add(fp);
            collectedBlocks.push(b);
            if (!loreSources.includes(b.source)) loreSources.push(b.source);
        };

        // Source A: Extension Prompts (Summary/Memory, Author's Note, DB tables, WI injections)
        for (const b of readExtensionPrompts(ctx)) addBlock(b);

        // Source B: Live Prompt Viewer Snapshot (exact World Info & lore blocks sent to Main AI)
        if (hasFreshViewerCache) {
            for (const b of cachedPromptViewerBlocks) addBlock(b);
        } else {
            // Source C: Direct World Info lookup fallback before first main generation
            const directBlocks = await tryDirectWorldInfoLookup(ctx, recentRawTexts, outlineText);
            for (const b of directBlocks) addBlock(b);
        }

        if (collectedBlocks.length > 0) {
            const maxLoreLen = Math.max(800, Number(settings.worldInfoMaxChars) || 4500);
            const merged = collectedBlocks.map(b => `【来源：${b.source}】\n${b.content}`).join('\n\n');
            worldInfoAndSummaryText = merged.length > maxLoreLen
                ? merged.slice(0, maxLoreLen) + '\n...(世界书/摘要超长已截断)'
                : merged;
        }
    }

    // 4. Live MVU State (stat_data)
    let mvuStateText = '';
    if (settings.includeMvuState !== false) {
        const maxMvuLen = Math.max(400, Number(settings.mvuStateMaxChars) || 1800);
        mvuStateText = readCurrentMvuState(ctx, maxMvuLen);
    }

    return {
        userName,
        charName,
        historyText,
        lastFloorSpeaker,
        lastFloorFullText,
        lastFloorEndingText,
        charSummary,
        personaSummary,
        worldInfoAndSummaryText,
        mvuStateText,
        hasLiveChat: true,
        stats: {
            charChars: charSummary.length,
            personaChars: personaSummary.length,
            loreChars: worldInfoAndSummaryText.length,
            loreSources,
            mvuChars: mvuStateText.length,
            historyChars: historyText.length,
            historyFloors: recent.length,
            promptViewerCaptured: hasFreshViewerCache,
            promptViewerAt: cachedPromptViewerAt,
        },
    };
}
