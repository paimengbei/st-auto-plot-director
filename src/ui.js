import { PLUGIN_VERSION, REPLY_OUTPUT_STYLES } from './defaults.js';
import {
    getSTContext,
    saveSettings,
    getImportedStylePresets,
    getActiveImportedStylePreset,
    importStylePresetFromFile,
    createBlankStylePreset,
    deleteImportedStylePreset,
    exportActiveStylePresetPayload,
    getAllPlotTemplates,
    getActivePlotTemplate,
    saveCustomPlotTemplate,
    deleteCustomPlotTemplate,
    exportPlotTemplatesPayload,
    importPlotTemplatesPayload,
    loadPillPosition,
    savePillPosition,
} from './storage.js';
import { readLiveSillyTavernMainPreset } from './presetParser.js';
import { fetchAvailableModels, testSubApiConnection, testToolTransportConnection, buildDirectorPayload, generateFloorPlan } from './api.js';
import { collectRichChatContext } from './contextExtractor.js';
import { alertManager } from './alertManager.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export class DirectorUI {
    constructor(settings, engine) {
        this.settings = settings;
        this.engine = engine;
        this.panelOpen = false;
        this.bannerEl = null;
        this.pillEl = null;
        this.modalEl = null;
        this.latestState = null;
    }

    mount() {
        this._mountWandMenu();
        this._mountExtensionsDrawerCard();
        this._mountFloatingPill();
        this._mountModalPanel();
        this._mountAlertBanner();
        this.applyFloatingPillVisibility();
    }

    _mountWandMenu() {
        const attach = () => {
            const menu = document.getElementById('extensionsMenu');
            if (!menu) return false;
            if (document.getElementById('apd-wand-entry')) return true;

            const item = document.createElement('div');
            item.id = 'apd-wand-entry';
            item.className = 'list-group-item flex-container flexGap5 interactable';
            item.setAttribute('tabindex', '0');
            item.innerHTML = `
                <i class="fa-solid fa-clapperboard"></i>
                <span>自动剧情导演</span>
            `;
            item.addEventListener('click', () => {
                menu.style.display = 'none';
                this.openPanel();
            });
            menu.appendChild(item);
            return true;
        };

        if (!attach()) {
            const timer = setInterval(() => {
                if (attach()) clearInterval(timer);
            }, 1000);
            setTimeout(() => clearInterval(timer), 20000);
        }
    }

    _mountExtensionsDrawerCard() {
        const attach = () => {
            const container = document.getElementById('extensions_settings2');
            if (!container) return false;
            if (document.getElementById('apd-settings-drawer')) return true;

            const block = document.createElement('div');
            block.id = 'apd-settings-drawer';
            block.className = 'inline-drawer';
            block.innerHTML = `
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>🎬 自动剧情导演 (v${PLUGIN_VERSION})</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content" style="padding:8px 4px;">
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="menu_button" id="apd-drawer-open-btn">打开控制台面板</button>
                        <button type="button" class="menu_button" id="apd-drawer-pill-btn">显示/隐藏悬浮窗</button>
                    </div>
                </div>
            `;
            container.appendChild(block);

            block.querySelector('#apd-drawer-open-btn')?.addEventListener('click', () => this.openPanel());
            block.querySelector('#apd-drawer-pill-btn')?.addEventListener('click', () => {
                this.settings.showFloatingPill = !this.settings.showFloatingPill;
                saveSettings(this.settings);
                this.applyFloatingPillVisibility();
                this._syncSettingsInputs();
            });
            return true;
        };

        if (!attach()) {
            const timer = setInterval(() => {
                if (attach()) clearInterval(timer);
            }, 1500);
            setTimeout(() => clearInterval(timer), 20000);
        }
    }

    _mountFloatingPill() {
        if (document.getElementById('apd-floating-pill')) return;
        const pill = document.createElement('div');
        pill.id = 'apd-floating-pill';
        pill.className = 'apd-pill apd-pill-idle';
        pill.innerHTML = `
            <span class="apd-pill-dot"></span>
            <span class="apd-pill-text">导演 · 待机</span>
            <button type="button" class="apd-pill-action" title="开始/暂停">▶</button>
        `;
        document.body.appendChild(pill);
        this.pillEl = pill;

        const saved = loadPillPosition();
        if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
            this._setPillPosition(saved.x, saved.y);
        } else {
            this._setPillPosition(window.innerWidth - 138, Math.max(72, Math.floor(window.innerHeight * 0.22)));
        }

        let dragging = false;
        let moved = false;
        let startX = 0, startY = 0, origLeft = 0, origTop = 0;

        pill.addEventListener('pointerdown', (e) => {
            if (e.target.closest('.apd-pill-action')) return;
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            const rect = pill.getBoundingClientRect();
            origLeft = rect.left;
            origTop = rect.top;
            pill.setPointerCapture?.(e.pointerId);
        });

        pill.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) moved = true;
            if (moved) this._setPillPosition(origLeft + dx, origTop + dy);
        });

        const endDrag = (e) => {
            if (!dragging) return;
            dragging = false;
            try { pill.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
            if (moved) {
                const rect = pill.getBoundingClientRect();
                const snapLeft = (rect.left + rect.width / 2) < window.innerWidth / 2
                    ? 8
                    : Math.max(8, window.innerWidth - rect.width - 8);
                this._setPillPosition(snapLeft, rect.top);
                savePillPosition({ x: snapLeft, y: rect.top });
            } else {
                this.togglePanel();
            }
        };

        pill.addEventListener('pointerup', endDrag);
        pill.addEventListener('pointercancel', endDrag);

        pill.querySelector('.apd-pill-action').addEventListener('click', (e) => {
            e.stopPropagation();
            if (this.engine.isLoopActive) {
                this.engine.pause();
            } else if (!this.engine.task.outline?.trim()) {
                this.openPanel();
            } else {
                this.engine.startOrResume();
            }
        });

        window.addEventListener('resize', () => {
            const rect = pill.getBoundingClientRect();
            this._setPillPosition(rect.left, rect.top);
        });
    }

    _setPillPosition(x, y) {
        if (!this.pillEl) return;
        const w = this.pillEl.offsetWidth || 120;
        const h = this.pillEl.offsetHeight || 32;
        const clampedX = Math.max(6, Math.min(window.innerWidth - w - 6, x));
        const clampedY = Math.max(6, Math.min(window.innerHeight - h - 6, y));
        this.pillEl.style.left = `${clampedX}px`;
        this.pillEl.style.top = `${clampedY}px`;
        this.pillEl.style.right = 'auto';
        this.pillEl.style.bottom = 'auto';
    }

    applyFloatingPillVisibility() {
        if (this.pillEl) {
            this.pillEl.style.display = this.settings.showFloatingPill ? 'inline-flex' : 'none';
        }
    }

    _mountAlertBanner() {
        if (document.getElementById('apd-alert-banner')) return;
        const banner = document.createElement('div');
        banner.id = 'apd-alert-banner';
        banner.className = 'apd-banner apd-hidden';
        banner.innerHTML = `
            <div class="apd-banner-head">
                <strong id="apd-banner-title">⚠ 自动剧情导演异常暂停</strong>
                <button type="button" class="apd-icon-btn" id="apd-banner-close">✕</button>
            </div>
            <div id="apd-banner-msg" class="apd-banner-msg"></div>
            <div class="apd-banner-actions">
                <button type="button" class="apd-btn apd-btn-primary" id="apd-banner-retry">🔄 重试并继续</button>
                <button type="button" class="apd-btn" id="apd-banner-go-style">🎨 调预设</button>
                <button type="button" class="apd-btn" id="apd-banner-go-api">🔌 调API</button>
                <button type="button" class="apd-btn apd-btn-warn" id="apd-banner-skip">⏭ 跳过本楼</button>
            </div>
        `;
        document.body.appendChild(banner);
        this.bannerEl = banner;

        banner.querySelector('#apd-banner-close').addEventListener('click', () => this.hideBanner());
        banner.querySelector('#apd-banner-retry').addEventListener('click', () => {
            this.hideBanner();
            this.engine.startOrResume();
        });
        banner.querySelector('#apd-banner-skip').addEventListener('click', () => {
            this.hideBanner();
            this.engine.skipErrorFloorAndContinue();
        });
        banner.querySelector('#apd-banner-go-style').addEventListener('click', () => {
            this.hideBanner();
            this.openPanel('style');
        });
        banner.querySelector('#apd-banner-go-api').addEventListener('click', () => {
            this.hideBanner();
            this.openPanel('api');
        });
    }

    showBanner(title, message) {
        if (!this.bannerEl) return;
        this.bannerEl.querySelector('#apd-banner-title').textContent = `⚠ ${title}`;
        this.bannerEl.querySelector('#apd-banner-msg').textContent = message;
        this.bannerEl.classList.remove('apd-hidden');
    }

    hideBanner() {
        if (!this.bannerEl) return;
        this.bannerEl.classList.add('apd-hidden');
        alertManager.stopTitleFlash();
    }

    _mountModalPanel() {
        if (document.getElementById('apd-modal-overlay')) return;
        const overlay = document.createElement('div');
        overlay.id = 'apd-modal-overlay';
        overlay.className = 'apd-overlay apd-hidden';
        overlay.innerHTML = `
            <div class="apd-panel" role="dialog" aria-label="自动剧情导演控制台">
                <div class="apd-header">
                    <div class="apd-title-group">
                        <span class="apd-logo">🎬</span>
                        <div>
                            <div class="apd-title">自动剧情导演 <span class="apd-ver">v${PLUGIN_VERSION}</span></div>
                            <div class="apd-subtitle" id="apd-header-status">待机 · 0/6 楼</div>
                        </div>
                    </div>
                    <button type="button" class="apd-icon-btn" id="apd-close-panel" title="关闭">✕</button>
                </div>

                <!-- 5 Mobile-Friendly Tabs: Separating Part 1 (Base Preset) & Part 2 (Plot Template) -->
                <div class="apd-tabs">
                    <button type="button" class="apd-tab active" data-tab="task">🎬 任务</button>
                    <button type="button" class="apd-tab" data-tab="style">🎨 预设</button>
                    <button type="button" class="apd-tab" data-tab="plot">🧭 推进</button>
                    <button type="button" class="apd-tab" data-tab="api">🔌 API</button>
                    <button type="button" class="apd-tab" data-tab="guard">🛡️ 守护</button>
                </div>

                <div class="apd-body">
                    <!-- TAB 1: TASK -->
                    <div class="apd-tab-pane active" data-pane="task">
                        <div class="apd-progress-card">
                            <div class="apd-progress-meta">
                                <span id="apd-phase-badge" class="apd-badge">待机</span>
                                <span id="apd-floor-counter">0 / 6 楼</span>
                            </div>
                            <div class="apd-progress-bar">
                                <div id="apd-progress-fill" class="apd-progress-fill" style="width:0%"></div>
                            </div>
                            <div id="apd-active-combo" class="apd-combo-bar"></div>
                            <div id="apd-context-radar" class="apd-radar-bar">📡 正在扫描世界书 / 角色卡 / MVU 情报...</div>
                            <div id="apd-error-box" class="apd-error-box apd-hidden"></div>
                        </div>

                        <div class="apd-field">
                            <label>剧情方向 / 大纲 <span class="apd-hint">（告诉导演这几楼要演什么）</span></label>
                            <textarea id="apd-outline" rows="4" placeholder="例如：两人先一起去商业街买礼物，中途遇到旧相识挑衅产生小摩擦，最后一起回到公寓敞开心扉和好。"></textarea>
                        </div>

                        <div class="apd-field">
                            <label>最高优先级临时要求 <span class="apd-hint">（可选，临时加戏不改预设）</span></label>
                            <input type="text" id="apd-extra-req" placeholder="例如：这几楼玩家表现得稍微傲娇一点，不要主动道歉" />
                        </div>

                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>目标完成楼数</label>
                                <input type="number" id="apd-target-floors" min="1" max="100" value="6" />
                            </div>
                            <div class="apd-field">
                                <label>发送前防翻车倒计时(秒)</label>
                                <input type="number" id="apd-countdown-sec" min="0" max="30" value="0" />
                            </div>
                        </div>

                        <details class="apd-details" open>
                            <summary>🎬 分楼剧本（防跑偏利器 · 可一键拆解并手改）</summary>
                            <div class="apd-btn-row" style="margin:4px 0 6px;">
                                <button type="button" class="apd-btn apd-btn-primary" id="apd-btn-gen-plan">✨ AI 拆解分楼剧本</button>
                                <button type="button" class="apd-btn" id="apd-btn-clear-plan">清空剧本</button>
                            </div>
                            <textarea id="apd-floor-plan" rows="4" placeholder="点上方【✨ AI 拆解分楼剧本】自动把你的大纲拆成第1~N楼必做节点（也可手动每行写一楼，例如：&#10;1. 玩家主动靠近，借着递东西碰触对方指尖开启暧昧氛围&#10;2. ...）"></textarea>
                        </details>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary apd-flex-1" id="apd-btn-start">▶ 开始推进</button>
                            <button type="button" class="apd-btn" id="apd-btn-step" title="只跑1楼检查剧情是否听话，满意再继续">🧪 试跑1楼</button>
                            <button type="button" class="apd-btn apd-btn-warn" id="apd-btn-pause">⏸ 暂停</button>
                            <button type="button" class="apd-btn" id="apd-btn-reset">↺ 重置</button>
                        </div>

                        <details class="apd-details" open>
                            <summary>📝 插件剧情记忆摘要 <span class="apd-hint">（每楼自动滚动更新，记录已落实节点与关系进展）</span></summary>
                            <textarea id="apd-director-note" rows="2" placeholder="运行后会自动汇总本轮已发生剧情与剩余未完成要求；若酒馆本身有记忆摘要插件，也会在上方情报雷达中一并读取。"></textarea>
                        </details>

                        <details class="apd-details">
                            <summary>👁️ 预览实际发给 LLM 的完整分层顺序</summary>
                            <div style="margin-bottom:6px;">
                                <button type="button" class="apd-btn" id="apd-btn-preview-prompt">刷新分层预览</button>
                            </div>
                            <pre id="apd-prompt-preview-box" class="apd-preview-pre">点击上方按钮可查看：[第一层 酒馆/文风预设] → [第二层 剧情推进模板] → [第三层 大纲与最近对话] 的真实拼接顺序。</pre>
                        </details>

                        <details class="apd-details">
                            <summary>📜 实时运行日志</summary>
                            <div id="apd-log-box" class="apd-log-box"></div>
                        </details>
                    </div>

                    <!-- TAB 2: PART 1 - BASE / STYLE LLM PRESET (最高优先级，LLM 最先读取) -->
                    <div class="apd-tab-pane" data-pane="style">
                        <div class="apd-layer-banner">
                            <strong>🥇 第一层：基础 / 文风预设（最高优先级）</strong>
                            <div>放在发给代写 LLM 的最开头，控制文风、破限、人称与底层行为；与「🧭 推进」里的剧情模板完全分离。</div>
                        </div>

                        <div class="apd-field">
                            <label>基础预设来源</label>
                            <select id="apd-style-mode">
                                <option value="st_main">直接调用酒馆当前主预设（自动读取主预设启用条目）</option>
                                <option value="imported">使用独立导入的酒馆预设 / 文风预设（不干扰正文）</option>
                                <option value="none">不使用基础预设（仅发送「🧭 推进」提示词模板）</option>
                            </select>
                        </div>

                        <!-- Mode A: Live ST Main Preset -->
                        <div id="apd-style-stmain-box" class="apd-subcard">
                            <div class="apd-inline-row" style="justify-content:space-between;margin-bottom:6px;">
                                <strong style="font-size:12.5px;">📡 酒馆主预设实时读取状态</strong>
                                <button type="button" class="apd-btn" id="apd-refresh-stmain">🔄 重新读取</button>
                            </div>
                            <div id="apd-stmain-summary" class="apd-hint-box" style="margin-top:0;"></div>
                            <details class="apd-details">
                                <summary>查看已读取的主预设条目列表</summary>
                                <div id="apd-stmain-entries" class="apd-entry-list"></div>
                            </details>
                        </div>

                        <!-- Mode B: Imported External ST Preset / Custom Style Preset -->
                        <div id="apd-style-imported-box" class="apd-subcard">
                            <div class="apd-field">
                                <label>当前选用的独立预设槽位</label>
                                <div class="apd-inline-row">
                                    <select id="apd-style-select" class="apd-flex-1"></select>
                                    <button type="button" class="apd-btn" id="apd-style-delete" title="删除此预设">🗑</button>
                                </div>
                            </div>

                            <div class="apd-btn-row">
                                <button type="button" class="apd-btn apd-btn-primary" id="apd-style-import-btn">📥 导入酒馆预设(.json/.txt)</button>
                                <button type="button" class="apd-btn" id="apd-style-new-btn">➕ 手动新建</button>
                                <button type="button" class="apd-btn" id="apd-style-export-btn">📤 导出</button>
                                <input type="file" id="apd-style-file" accept=".json,.txt,.md,application/json,text/plain" style="display:none" />
                            </div>
                            <div class="apd-hint" style="margin-bottom:8px;">
                                支持直接导入 SillyTavern 导出的对话补全预设 JSON（自动按 prompt_order 解析启用条目并跳过聊天历史占位符），也支持纯文本 .txt/.md。
                            </div>

                            <div id="apd-style-editor-area" class="apd-hidden">
                                <div class="apd-field">
                                    <label>预设名称</label>
                                    <input type="text" id="apd-style-name-input" />
                                </div>
                                <div class="apd-field">
                                    <label>预设条目开关与内容 <span class="apd-hint">（可单独勾选/取消某条，例如关掉不需要的状态栏条目）</span></label>
                                    <div id="apd-style-entries-box" class="apd-entry-list"></div>
                                </div>
                                <div class="apd-btn-row">
                                    <button type="button" class="apd-btn" id="apd-style-add-entry">➕ 新增一条提示词</button>
                                    <button type="button" class="apd-btn apd-btn-primary" id="apd-style-save-changes">💾 保存条目修改</button>
                                </div>
                            </div>
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-role-shield" /> 启用「防主预设带偏护盾」（强烈推荐：保留主预设破限与尺度，防止主预设把副 API 带偏成小说正文开头/旁白/状态栏）</label>
                            <label><input type="checkbox" id="apd-use-style-params" /> 若基础预设含温度/Top_P等采样参数，优先套用到副 API</label>
                        </div>
                        <div class="apd-field">
                            <label>最顶部额外文风/规则指令 <span class="apd-hint">（可选，放在第一层最前面，任何模式都生效）</span></label>
                            <textarea id="apd-style-extra-top" rows="2" placeholder="例如：始终用第一人称“我”描写，文风偏日系轻小说，禁止使用翻译腔。"></textarea>
                        </div>
                    </div>

                    <!-- TAB 3: PART 2 - PLOT PROGRESSION PROMPT TEMPLATE (剧情推进提示词模板) -->
                    <div class="apd-tab-pane" data-pane="plot">
                        <div class="apd-layer-banner">
                            <strong>🥈 第二层：剧情推进提示词模板</strong>
                            <div>排在第一层基础预设之后，专门负责指挥 AI 如何按大纲、楼层阶段和导演笔记推进剧情。</div>
                        </div>

                        <div class="apd-subcard">
                            <div class="apd-field" style="margin-bottom:6px;">
                                <label>🎯 输出形态（核心：解决“只写正文开头、细节全漏”的关键）</label>
                                <select id="apd-reply-output-style">
                                    <option value="outline_director">🎬 剧情走向概要模式（推荐：写全本楼事件/角色反应/亲密细节，交由正文AI扩写）</option>
                                    <option value="hybrid_ooc">🎭 简短玩家行动 + 括号剧情指令（兼顾代入感与细节完整）</option>
                                    <option value="pure_rp">💬 纯玩家沉浸扮演（旧版模式，只写玩家单方言行）</option>
                                </select>
                            </div>
                            <div class="apd-check-row" style="margin:4px 0 0;">
                                <label><input type="checkbox" id="apd-scene-stop-guard" /> 强制附带「本楼结尾定格刹车点」（防正文 AI 写完擅自快进回家或乱编新支线）</label>
                            </div>
                        </div>

                        <div class="apd-field">
                            <label>当前剧情推进模板</label>
                            <div class="apd-inline-row">
                                <select id="apd-plot-select" class="apd-flex-1"></select>
                                <button type="button" class="apd-btn" id="apd-plot-delete" title="删除自定义模板">🗑</button>
                            </div>
                        </div>

                        <div class="apd-field">
                            <label>模板名称 <span class="apd-hint">（修改内置模板点“保存/另存槽位”）</span></label>
                            <input type="text" id="apd-plot-name" placeholder="输入模板名" />
                        </div>

                        <div class="apd-field">
                            <label>推进任务指令（专注剧情推进逻辑）</label>
                            <textarea id="apd-plot-sys" rows="6"></textarea>
                        </div>

                        <details class="apd-details">
                            <summary>⏱️ 分阶段动态节奏指令（铺垫 / 推进 / 收尾）</summary>
                            <div class="apd-field">
                                <label>前段（铺垫引入）</label>
                                <input type="text" id="apd-pacing-intro" />
                            </div>
                            <div class="apd-field">
                                <label>中段（核心推进）</label>
                                <input type="text" id="apd-pacing-mid" />
                            </div>
                            <div class="apd-field">
                                <label>尾段（高潮收尾）</label>
                                <input type="text" id="apd-pacing-outro" />
                            </div>
                        </details>

                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-use-note" /> 启用滚雪球“导演进度笔记”（防短上下文失忆，强烈推荐）</label>
                            <label><input type="checkbox" id="apd-early-done" /> 允许 [PLOT_DONE] 剧情圆满时提前停机</label>
                        </div>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary" id="apd-plot-save">💾 保存/另存槽位</button>
                            <button type="button" class="apd-btn" id="apd-plot-import">📥 导入模板JSON</button>
                            <button type="button" class="apd-btn" id="apd-plot-export">📤 导出模板JSON</button>
                            <input type="file" id="apd-plot-file" accept=".json,application/json" style="display:none" />
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>读取最近对话楼数</label>
                                <input type="number" id="apd-recent-floors" min="1" max="20" value="4" />
                            </div>
                            <div class="apd-field">
                                <label>自定义清洗正则(可选)</label>
                                <input type="text" id="apd-cleanup-regex" placeholder="例如：\\【.*?\\】" />
                            </div>
                        </div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>角色卡读取上限(字)</label>
                                <input type="number" id="apd-char-max" min="500" max="12000" step="500" value="3000" />
                            </div>
                            <div class="apd-field">
                                <label>世界书/摘要读取上限(字)</label>
                                <input type="number" id="apd-lore-max" min="800" max="20000" step="500" value="4500" />
                            </div>
                        </div>
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-include-char" /> 读取完整角色卡设定（描述 + 性格 + 背景）</label>
                            <label><input type="checkbox" id="apd-include-persona" /> 读取玩家人设</label>
                            <label><input type="checkbox" id="apd-include-worldinfo" /> 读取世界书 + 酒馆摘要/作者注释（对齐提示词查看器）</label>
                            <label><input type="checkbox" id="apd-include-mvu" /> 读取当前 MVU 实时状态变量（好感度/地点/状态防瞎编）</label>
                            <label><input type="checkbox" id="apd-tail-anchor" /> 启用「尾部强锚定」（把大纲与本楼必做剧本放最底部，防模型忽视要求）</label>
                            <label><input type="checkbox" id="apd-strip-think" /> 自动剥离 &lt;think&gt; 思考内容</label>
                        </div>
                    </div>

                    <!-- TAB 4: API -->
                    <div class="apd-tab-pane" data-pane="api">
                        <div class="apd-field">
                            <label>代写引擎来源</label>
                            <select id="apd-api-mode">
                                <option value="custom">独立副 API（OpenAI 兼容，便宜模型即可胜任）</option>
                                <option value="main">复用酒馆主连接（generateRaw，免填密钥）</option>
                            </select>
                        </div>

                        <div id="apd-custom-api-box">
                            <div class="apd-field">
                                <label>副 API Base URL</label>
                                <input type="text" id="apd-api-url" placeholder="https://api.openai.com/v1 或中转站地址" />
                            </div>
                            <div class="apd-field">
                                <label>API Key</label>
                                <input type="password" id="apd-api-key" placeholder="sk-..." autocomplete="off" />
                            </div>
                            <div class="apd-field">
                                <label>模型名称</label>
                                <div class="apd-inline-row">
                                    <input type="text" id="apd-api-model" class="apd-flex-1" placeholder="如 gemini-2.5-flash / deepseek-chat / gpt-4o-mini" />
                                    <button type="button" class="apd-btn" id="apd-fetch-models">拉取列表</button>
                                </div>
                                <select id="apd-model-dropdown" class="apd-hidden" style="margin-top:6px;"></select>
                            </div>
                            <div class="apd-row-3">
                                <div class="apd-field">
                                    <label>温度</label>
                                    <input type="number" id="apd-api-temp" step="0.05" min="0" max="2" value="0.75" />
                                </div>
                                <div class="apd-field">
                                    <label>最大输出 Token</label>
                                    <input type="number" id="apd-api-tokens" step="100" min="64" max="65536" value="6000" title="控制单次最大输出长度（含思考模型的思考过程），推荐 6000+" />
                                </div>
                                <div class="apd-field">
                                    <label>超时(秒)</label>
                                    <input type="number" id="apd-api-timeout" min="10" max="300" value="60" />
                                </div>
                            </div>
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-subcard">
                            <div class="apd-section-title" style="margin-top:0;">🛡️ 内置副 API 破甲与反截断通道（移植自创世回廊 v8）</div>
                            <div class="apd-hint" style="margin-bottom:8px;">
                                酒馆助手脚本只拦截酒馆主连接，拦不到插件的独立副 API！开启后，副 API 请求将自动套用工具调用破甲封装、思考抑制与防截断还原。
                            </div>
                            <div class="apd-check-row" style="margin-top:0;">
                                <label><input type="checkbox" id="apd-tool-transport" /> 开启「工具调用破甲 + 反截断通道」（强烈推荐，显著降低拒答与重试）</label>
                                <label><input type="checkbox" id="apd-attach-sig" /> 自动为 Gemini/反代附加思考签名绕过 (skip_thought_signature_validator)</label>
                            </div>
                            <div class="apd-row-3">
                                <div class="apd-field">
                                    <label>封装管道模式</label>
                                    <select id="apd-tool-pipeline">
                                        <option value="auto">自动适配（推荐）</option>
                                        <option value="simple">通用单工具破甲</option>
                                        <option value="corridor">创世回廊多阶段(特图)</option>
                                    </select>
                                </div>
                                <div class="apd-field">
                                    <label>工具锁定策略</label>
                                    <select id="apd-tool-choice">
                                        <option value="named">named（锁定输出，推荐）</option>
                                        <option value="required">required（强制工具）</option>
                                        <option value="auto">auto（报400时选此项）</option>
                                    </select>
                                </div>
                                <div class="apd-field">
                                    <label>思考抑制(防英文自审)</label>
                                    <select id="apd-thinking-suppress">
                                        <option value="auto">自动匹配模型（推荐）</option>
                                        <option value="none">强制关闭思考 (none)</option>
                                        <option value="low">低思考 (low)</option>
                                        <option value="off">不注入此参数</option>
                                    </select>
                                </div>
                            </div>

                            <details class="apd-details" style="margin-top:6px;">
                                <summary>📄 文本稀释填充（高尺度审核兜底，可选）</summary>
                                <div class="apd-check-row">
                                    <label><input type="checkbox" id="apd-pad-prompt-on" /> 启用头部中性文本稀释（追加在第一条 system 前方，防审核误杀）</label>
                                    <label><input type="checkbox" id="apd-pad-user-on" /> 自动展开预设里的 {{LATEST_USER_INPUT}} / {{占位2}} 占位符</label>
                                </div>
                                <div class="apd-field">
                                    <label>头部稀释字数上限 <span class="apd-hint">（默认 3000 字省 Token；遇强审核可拉到 8000~14000）</span></label>
                                    <input type="number" id="apd-pad-prompt-chars" min="300" max="15000" step="500" value="3000" />
                                </div>
                                <div class="apd-field">
                                    <label>自定义头部填充文本 <span class="apd-hint">（留空则自动使用内置超现实文本库）</span></label>
                                    <textarea id="apd-pad-custom-text" rows="2" placeholder="留空即可使用内置文本库..."></textarea>
                                </div>
                            </details>
                        </div>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary" id="apd-test-api">🔌 基础连通测试</button>
                            <button type="button" class="apd-btn apd-btn-warn" id="apd-test-shield-api">🛡️ 测试破甲通道</button>
                        </div>
                        <div id="apd-api-test-result" class="apd-hint-box apd-hidden"></div>
                    </div>

                    <!-- TAB 5: GUARD -->
                    <div class="apd-tab-pane" data-pane="guard">
                        <div class="apd-section-title">🛡️ 发送前防污防火墙（防报错 / 审核拦截 / AI拒答写入楼层）</div>
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-strict-tag-gate" /> 严格校验 &lt;player_reply&gt; 标签契约（未闭合绝不发进聊天，最治本）</label>
                            <label><input type="checkbox" id="apd-enable-refusal-scan" /> 启用内置报错与 AI 拒答特征拦截（拦截 blockReason / 拒答话术）</label>
                            <label><input type="checkbox" id="apd-pause-on-refusal" /> 命中审核拦截/AI拒答时立即暂停报警（不浪费重试，提示调预设）</label>
                        </div>
                        <div class="apd-field">
                            <label>自定义拦截关键词/正则 <span class="apd-hint">（可选，命中则拦截并暂停，用 | 分隔）</span></label>
                            <input type="text" id="apd-custom-block-kw" placeholder="例如：无法为您生成|内容违规|blocked" />
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-section-title">🔁 双向重试与正文体检</div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>副 API 最大重试次数</label>
                                <input type="number" id="apd-sub-retries" min="0" max="10" value="3" />
                            </div>
                            <div class="apd-field">
                                <label>正文主 API 最大重试次数</label>
                                <input type="number" id="apd-main-retries" min="0" max="10" value="3" />
                            </div>
                        </div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>正文超时看门狗(秒)</label>
                                <input type="number" id="apd-main-watchdog" min="20" max="600" value="180" />
                            </div>
                            <div class="apd-field">
                                <label>正文最低有效字数</label>
                                <input type="number" id="apd-min-chars" min="0" max="500" value="30" />
                            </div>
                        </div>
                        <div class="apd-field">
                            <label>正文失败重刷方式</label>
                            <select id="apd-regen-method">
                                <option value="regenerate">重新生成覆盖当前楼（推荐，楼层干净）</option>
                                <option value="swipe">向右滑动新增 Swipe 分支</option>
                            </select>
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-section-title">🧬 MVU 变量三层防乱守护</div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>MVU 守护模式</label>
                                <select id="apd-mvu-mode">
                                    <option value="auto">自动探测（有 MVU 时启用）</option>
                                    <option value="force">强制开启</option>
                                    <option value="off">关闭</option>
                                </select>
                            </div>
                            <div class="apd-field">
                                <label>变量异常策略</label>
                                <select id="apd-mvu-policy">
                                    <option value="retry">自动重 roll 当前正文（推荐）</option>
                                    <option value="pause">严格暂停并报警</option>
                                    <option value="skip">宽松跳过继续</option>
                                </select>
                            </div>
                        </div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>等待 MVU 结算超时(秒)</label>
                                <input type="number" id="apd-mvu-timeout" min="3" max="120" value="20" />
                            </div>
                            <div class="apd-field">
                                <label>楼层冷却缓冲(秒)</label>
                                <input type="number" id="apd-floor-cooldown" min="0" max="30" value="3" />
                            </div>
                        </div>
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-mvu-tag-check" /> 强制检查正文是否含变量更新特征标签</label>
                        </div>
                        <div class="apd-field">
                            <label>变量特征正则（开启上方检查后生效）</label>
                            <input type="text" id="apd-mvu-tag-regex" />
                        </div>

                        <hr class="apd-hr" />
                        <div class="apd-section-title">🔔 强提醒与外观（兼容 TauriTavern & 浏览器）</div>
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-alert-sound" /> 合成提示音（Web Audio + WAV 兜底）</label>
                            <label><input type="checkbox" id="apd-alert-vibrate" /> 手机震动提醒（支持端生效）</label>
                            <label><input type="checkbox" id="apd-alert-notify" /> 系统原生通知（安全探测）</label>
                            <label><input type="checkbox" id="apd-alert-banner" /> 顶部红色强警示横幅</label>
                            <label><input type="checkbox" id="apd-alert-title" /> 窗口标题闪烁</label>
                            <label><input type="checkbox" id="apd-keep-awake" /> 挂机防息屏常亮（Wake Lock）</label>
                            <label><input type="checkbox" id="apd-show-pill" /> 显示迷你悬浮胶囊</label>
                        </div>
                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>警报音效风格</label>
                                <select id="apd-alert-sound-type">
                                    <option value="triple_beep">清脆三连音（默认）</option>
                                    <option value="siren">紧急双音警报</option>
                                    <option value="chime">柔和三和弦</option>
                                </select>
                            </div>
                            <div class="apd-field" style="display:flex;align-items:flex-end;">
                                <button type="button" class="apd-btn apd-btn-warn apd-flex-1" id="apd-test-alert">🔔 测试强提醒</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        this.modalEl = overlay;

        this._bindPanelEvents();
        this._syncSettingsInputs();
        this._renderStylePresetSection();
        this._renderPlotTemplateList();
        this._renderActiveComboBar();
        this._refreshContextRadar();
    }

    _bindPanelEvents() {
        const el = this.modalEl;
        const $ = (sel) => el.querySelector(sel);

        $('#apd-close-panel').addEventListener('click', () => this.closePanel());
        el.addEventListener('click', (e) => {
            if (e.target === el) this.closePanel();
        });

        // Tabs
        el.querySelectorAll('.apd-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.tab;
                this.settings.activeTab = tab;
                saveSettings(this.settings);
                el.querySelectorAll('.apd-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
                el.querySelectorAll('.apd-tab-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === tab));
                if (tab === 'style') this._renderStylePresetSection();
                if (tab === 'task') this._renderActiveComboBar();
            });
        });

        // Task tab
        $('#apd-outline').addEventListener('input', (e) => this.engine.updateTaskFields({ outline: e.target.value }));
        $('#apd-extra-req').addEventListener('input', (e) => this.engine.updateTaskFields({ extraRequirement: e.target.value }));
        $('#apd-target-floors').addEventListener('change', (e) => {
            const val = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 6));
            e.target.value = val;
            this.engine.updateTaskFields({ targetFloors: val });
        });
        $('#apd-director-note').addEventListener('input', (e) => this.engine.updateTaskFields({ directorNote: e.target.value }));

        $('#apd-btn-start').addEventListener('click', () => {
            this.hideBanner();
            this.engine.startOrResume();
        });
        $('#apd-btn-pause').addEventListener('click', () => this.engine.pause());
        $('#apd-btn-reset').addEventListener('click', () => this.engine.resetTask());

        $('#apd-floor-plan').addEventListener('input', (e) => {
            this.engine.updateTaskFields({ floorPlanText: e.target.value });
        });
        $('#apd-btn-clear-plan').addEventListener('click', () => {
            this.engine.updateTaskFields({ floorPlanText: '' });
            $('#apd-floor-plan').value = '';
        });
        $('#apd-btn-gen-plan').addEventListener('click', async () => {
            const btn = $('#apd-btn-gen-plan');
            const origText = btn.textContent;
            btn.disabled = true;
            btn.textContent = '⏳ 正在拆解剧本...';
            try {
                const plan = await generateFloorPlan(this.settings, this.engine.task);
                this.engine.updateTaskFields({ floorPlanText: plan });
                $('#apd-floor-plan').value = plan;
                this.engine.log('✨ 已自动拆解分楼剧本，可先检查修改后再开跑！');
            } catch (err) {
                alert(`生成分楼剧本失败：${err?.message || err}`);
            } finally {
                btn.disabled = false;
                btn.textContent = origText;
            }
        });
        $('#apd-btn-step').addEventListener('click', () => {
            this.hideBanner();
            this.engine.startOrResume({ singleStep: true });
        });

        $('#apd-btn-preview-prompt').addEventListener('click', async () => {
            $('#apd-prompt-preview-box').textContent = '正在实时汇总角色卡 / 世界书 / MVU / 提示词分层...';
            const payload = await buildDirectorPayload(this.settings, this.engine.task);
            const st = payload.ctxData.stats;
            const lines = [];
            lines.push(`=== 【第一层：基础/文风预设（最顶部）】来源：${payload.part1.label} ===`);
            if (payload.part1.messages.length === 0) {
                lines.push('（无条目）');
            } else {
                payload.part1.messages.forEach((m, i) => {
                    const snippet = m.content.length > 120 ? m.content.slice(0, 120) + '...' : m.content;
                    lines.push(`${i + 1}. [${m.role}] (${m._source || '基础预设'}) (${m.content.length}字)\n   ${snippet}`);
                });
            }
            lines.push('');
            lines.push(`=== 【第二层：防抢戏护盾 + 剧情推进模板】模板：${payload.template.name} ===`);
            const tplMsg = payload.messages[payload.messages.length - 2];
            lines.push(`[${tplMsg.role}] (${tplMsg.content.length}字)\n${tplMsg.content.slice(0, 320)}${tplMsg.content.length > 320 ? '...' : ''}`);
            lines.push('');
            lines.push(`=== 【第三层：酒馆上下文情报】角色卡:${st.charChars}字 | 人设:${st.personaChars}字 | 世界书/摘要:${st.loreChars}字(${st.loreSources.join('、') || '无'}) | MVU:${st.mvuChars}字 | 最近${st.historyFloors}楼:${st.historyChars}字 ===`);
            lines.push('');
            lines.push(`=== 【第四层：尾部强锚定强制指令（LLM 最后读到的内容，最高注意力）】===`);
            lines.push(payload.tailDirectiveText);
            $('#apd-prompt-preview-box').textContent = lines.join('\n');
            this._refreshContextRadar();
        });

        const bindSetting = (selector, key, parser = (v) => v, onAfter = null) => {
            const input = $(selector);
            if (!input) return;
            const evt = (input.type === 'checkbox' || input.tagName === 'SELECT') ? 'change' : 'input';
            input.addEventListener(evt, () => {
                const raw = input.type === 'checkbox' ? input.checked : input.value;
                this.settings[key] = parser(raw);
                saveSettings(this.settings);
                onAfter?.(this.settings[key]);
                this._renderActiveComboBar();
        this._refreshContextRadar();
            });
        };

        // ============================================================
        // TAB 2: Part 1 Base / Style Preset Events
        // ============================================================
        bindSetting('#apd-style-mode', 'stylePresetMode', String, () => this._renderStylePresetSection());
        bindSetting('#apd-role-shield', 'enablePlayerRoleShield', Boolean);
        bindSetting('#apd-use-style-params', 'useStylePresetParams', Boolean);
        bindSetting('#apd-style-extra-top', 'styleExtraTopPrompt', String);

        $('#apd-refresh-stmain').addEventListener('click', () => this._renderLiveSTMainPreview());

        $('#apd-style-select').addEventListener('change', (e) => {
            this.settings.activeStylePresetId = e.target.value;
            saveSettings(this.settings);
            this._renderImportedStyleEditor();
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        $('#apd-style-import-btn').addEventListener('click', () => {
            $('#apd-style-file').value = '';
            $('#apd-style-file').click();
        });

        $('#apd-style-file').addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                const imported = importStylePresetFromFile(this.settings, text, file.name);
                this._syncSettingsInputs();
                this._renderStylePresetSection();
                this._renderActiveComboBar();
        this._refreshContextRadar();
                this.engine.log(`已导入第一层基础预设：「${imported.name}」（共 ${imported.entries.length} 条）。`);
                alert(`导入成功：「${imported.name}」，共解析 ${imported.entries.length} 条有效提示词！`);
            } catch (err) {
                alert(`导入预设失败：${err?.message || err}`);
            }
        });

        $('#apd-style-new-btn').addEventListener('click', () => {
            const name = prompt('请输入新建基础/文风预设的名称：', '我的文风预设');
            if (name === null) return;
            createBlankStylePreset(this.settings, name);
            this._syncSettingsInputs();
            this._renderStylePresetSection();
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        $('#apd-style-delete').addEventListener('click', () => {
            const active = getActiveImportedStylePreset(this.settings);
            if (!active) return;
            if (!confirm(`确定删除独立基础预设「${active.name}」吗？`)) return;
            deleteImportedStylePreset(this.settings, active.id);
            this._renderStylePresetSection();
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        $('#apd-style-export-btn').addEventListener('click', () => {
            try {
                const payload = exportActiveStylePresetPayload(this.settings);
                const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `apd-style-preset-${payload.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch (err) {
                alert(err?.message || err);
            }
        });

        $('#apd-style-add-entry').addEventListener('click', () => {
            const active = getActiveImportedStylePreset(this.settings);
            if (!active) return;
            this._collectStyleEntriesFromDOM(active);
            active.entries.push({
                identifier: 'custom_' + Date.now(),
                name: `新增规则 ${active.entries.length + 1}`,
                role: 'system',
                content: '',
                enabled: true,
            });
            saveSettings(this.settings);
            this._renderImportedStyleEditor();
        });

        $('#apd-style-save-changes').addEventListener('click', () => {
            const active = getActiveImportedStylePreset(this.settings);
            if (!active) return;
            active.name = $('#apd-style-name-input').value.trim() || active.name;
            this._collectStyleEntriesFromDOM(active);
            saveSettings(this.settings);
            this._renderStylePresetSection();
            this._renderActiveComboBar();
        this._refreshContextRadar();
            this.engine.log(`已保存基础预设「${active.name}」的条目修改。`);
            alert(`已保存基础预设：「${active.name}」`);
        });

        // ============================================================
        // TAB 3: Part 2 Plot Progression Template Events
        // ============================================================
        $('#apd-plot-select').addEventListener('change', (e) => {
            this.settings.activePlotTemplateId = e.target.value;
            saveSettings(this.settings);
            this._fillPlotTemplateEditor();
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        $('#apd-plot-save').addEventListener('click', () => {
            const active = getActivePlotTemplate(this.settings);
            const nameInput = $('#apd-plot-name').value.trim();
            const isEditingBuiltin = !!active.builtin;
            const saved = saveCustomPlotTemplate(this.settings, {
                id: isEditingBuiltin ? null : active.id,
                name: nameInput || (isEditingBuiltin ? `${active.name}（自定义）` : active.name),
                systemPrompt: $('#apd-plot-sys').value,
                pacingIntro: $('#apd-pacing-intro').value,
                pacingMid: $('#apd-pacing-mid').value,
                pacingOutro: $('#apd-pacing-outro').value,
                useDirectorNote: $('#apd-use-note').checked,
                enableEarlyDone: $('#apd-early-done').checked,
            });
            this._renderPlotTemplateList();
            this._renderActiveComboBar();
        this._refreshContextRadar();
            this.engine.log(`已保存剧情推进模板：「${saved.name}」`);
            alert(`已保存推进模板：「${saved.name}」`);
        });

        $('#apd-plot-delete').addEventListener('click', () => {
            const active = getActivePlotTemplate(this.settings);
            if (active.builtin) {
                alert('内置推进模板不可删除，可修改后点“保存/另存槽位”保存副本。');
                return;
            }
            if (!confirm(`确定删除自定义推进模板「${active.name}」吗？`)) return;
            deleteCustomPlotTemplate(this.settings, active.id);
            this._renderPlotTemplateList();
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        $('#apd-plot-export').addEventListener('click', () => {
            const payload = exportPlotTemplatesPayload(this.settings, true);
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const active = getActivePlotTemplate(this.settings);
            a.href = url;
            a.download = `apd-plot-template-${active.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });

        $('#apd-plot-import').addEventListener('click', () => {
            $('#apd-plot-file').value = '';
            $('#apd-plot-file').click();
        });

        $('#apd-plot-file').addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                const count = importPlotTemplatesPayload(this.settings, text);
                this._renderPlotTemplateList();
                this._renderActiveComboBar();
        this._refreshContextRadar();
                alert(`成功导入 ${count} 套剧情推进模板！`);
            } catch (err) {
                alert(`导入失败：${err?.message || err}`);
            }
        });

        bindSetting('#apd-reply-output-style', 'replyOutputStyle', String);
        bindSetting('#apd-scene-stop-guard', 'enableSceneStopGuard', Boolean);
        bindSetting('#apd-countdown-sec', 'preSendCountdownSec', v => Math.max(0, Math.min(30, parseInt(v, 10) || 0)));
        bindSetting('#apd-recent-floors', 'recentFloors', v => Math.max(1, Math.min(20, parseInt(v, 10) || 4)));
        bindSetting('#apd-cleanup-regex', 'customCleanupRegex', String);
        bindSetting('#apd-include-char', 'includeCharCard', Boolean);
        bindSetting('#apd-include-persona', 'includeUserPersona', Boolean);
        bindSetting('#apd-char-max', 'charCardMaxChars', v => Math.max(500, parseInt(v, 10) || 3000));
        bindSetting('#apd-lore-max', 'worldInfoMaxChars', v => Math.max(800, parseInt(v, 10) || 4500));
        bindSetting('#apd-include-worldinfo', 'includeWorldInfoAndPrompts', Boolean, () => this._refreshContextRadar());
        bindSetting('#apd-include-mvu', 'includeMvuState', Boolean, () => this._refreshContextRadar());
        bindSetting('#apd-tail-anchor', 'tailAnchorOverride', Boolean);
        bindSetting('#apd-strip-think', 'stripThinkTags', Boolean);

        // ============================================================
        // TAB 4: API Events
        // ============================================================
        bindSetting('#apd-api-mode', 'apiMode', String, () => this._toggleApiModeBox());
        bindSetting('#apd-api-url', 'apiBaseUrl', String);
        bindSetting('#apd-api-key', 'apiKey', String);
        bindSetting('#apd-api-model', 'apiModel', String);
        bindSetting('#apd-api-temp', 'apiTemperature', v => Number(v) || 0.75);
        bindSetting('#apd-api-tokens', 'apiMaxTokens', v => Math.max(64, parseInt(v, 10) || 6000));
        bindSetting('#apd-api-timeout', 'apiTimeoutSec', v => parseInt(v, 10) || 45);

        $('#apd-fetch-models').addEventListener('click', async () => {
            const box = $('#apd-api-test-result');
            const drop = $('#apd-model-dropdown');
            box.classList.remove('apd-hidden');
            box.textContent = '正在拉取模型列表...';
            try {
                const models = await fetchAvailableModels(this.settings);
                if (!models.length) {
                    box.textContent = '接口返回了空的模型列表，请手动输入模型名。';
                    return;
                }
                drop.innerHTML = `<option value="">-- 点击快速填入模型（共 ${models.length} 个）--</option>` +
                    models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
                drop.classList.remove('apd-hidden');
                box.textContent = `拉取成功，共 ${models.length} 个模型，可在下方下拉框选择。`;
            } catch (err) {
                box.textContent = `拉取失败：${err?.message || err}`;
            }
        });

        $('#apd-model-dropdown').addEventListener('change', (e) => {
            if (!e.target.value) return;
            this.settings.apiModel = e.target.value;
            $('#apd-api-model').value = e.target.value;
            saveSettings(this.settings);
            this._renderActiveComboBar();
        this._refreshContextRadar();
        });

        bindSetting('#apd-tool-transport', 'toolTransportEnabled', Boolean);
        bindSetting('#apd-attach-sig', 'attachThoughtSignature', Boolean);
        bindSetting('#apd-tool-pipeline', 'toolTransportPipeline', String);
        bindSetting('#apd-tool-choice', 'toolChoiceStrategy', String);
        bindSetting('#apd-thinking-suppress', 'thinkingSuppressMode', String);
        bindSetting('#apd-pad-prompt-on', 'textPaddingPromptEnabled', Boolean);
        bindSetting('#apd-pad-user-on', 'textPaddingUserEnabled', Boolean);
        bindSetting('#apd-pad-prompt-chars', 'textPaddingPromptChars', v => Math.max(300, Math.min(15000, parseInt(v, 10) || 3000)));
        bindSetting('#apd-pad-custom-text', 'customPaddingPromptText', String);

        $('#apd-test-shield-api').addEventListener('click', async () => {
            const box = $('#apd-api-test-result');
            box.classList.remove('apd-hidden');
            box.textContent = '正在通过工具调用破甲通道测试副 API...';
            try {
                const msg = await testToolTransportConnection(this.settings);
                box.textContent = `✅ ${msg}`;
            } catch (err) {
                box.textContent = `❌ 破甲通道测试失败：${err?.message || err}`;
            }
        });

        $('#apd-test-api').addEventListener('click', async () => {
            const box = $('#apd-api-test-result');
            box.classList.remove('apd-hidden');
            box.textContent = '正在测试连通性...';
            try {
                const msg = await testSubApiConnection(this.settings);
                box.textContent = `✅ ${msg}`;
            } catch (err) {
                box.textContent = `❌ 测试失败：${err?.message || err}`;
            }
        });

        // ============================================================
        // TAB 5: Guard Events
        // ============================================================
        bindSetting('#apd-strict-tag-gate', 'strictReplyTagGate', Boolean);
        bindSetting('#apd-enable-refusal-scan', 'enableRefusalScanner', Boolean);
        bindSetting('#apd-pause-on-refusal', 'pauseImmediatelyOnRefusal', Boolean);
        bindSetting('#apd-custom-block-kw', 'customBlockKeywords', String);

        bindSetting('#apd-sub-retries', 'maxSubRetries', v => Math.max(0, Math.min(10, parseInt(v, 10) || 0)));
        bindSetting('#apd-main-retries', 'maxMainRetries', v => Math.max(0, Math.min(10, parseInt(v, 10) || 0)));
        bindSetting('#apd-main-watchdog', 'mainWatchdogSec', v => Math.max(20, Math.min(600, parseInt(v, 10) || 180)));
        bindSetting('#apd-min-chars', 'minMainReplyChars', v => Math.max(0, parseInt(v, 10) || 0));
        bindSetting('#apd-regen-method', 'regenerateMethod', String);

        bindSetting('#apd-mvu-mode', 'mvuMode', String);
        bindSetting('#apd-mvu-policy', 'mvuFailurePolicy', String);
        bindSetting('#apd-mvu-timeout', 'mvuWaitTimeoutSec', v => Math.max(3, parseInt(v, 10) || 20));
        bindSetting('#apd-floor-cooldown', 'floorCooldownSec', v => Math.max(0, parseInt(v, 10) || 0));
        bindSetting('#apd-mvu-tag-check', 'mvuCheckTagEnabled', Boolean);
        bindSetting('#apd-mvu-tag-regex', 'mvuTagRegex', String);

        bindSetting('#apd-alert-sound', 'alertSoundEnabled', Boolean);
        bindSetting('#apd-alert-sound-type', 'alertSoundType', String);
        bindSetting('#apd-alert-vibrate', 'alertVibrateEnabled', Boolean);
        bindSetting('#apd-alert-notify', 'alertNotifyEnabled', Boolean);
        bindSetting('#apd-alert-banner', 'alertBannerEnabled', Boolean);
        bindSetting('#apd-alert-title', 'alertTitleFlashEnabled', Boolean);
        bindSetting('#apd-keep-awake', 'keepAwake', Boolean);
        bindSetting('#apd-show-pill', 'showFloatingPill', Boolean, () => this.applyFloatingPillVisibility());

        $('#apd-test-alert').addEventListener('click', () => {
            alertManager.unlockAudio();
            alertManager.triggerStrongAlert(this.settings, {
                title: '强提醒测试（TauriTavern & 浏览器）',
                message: '如果您听到了警报音、看到本红色横幅（安卓端带震动），说明异常告警已正常工作！',
                onShowBanner: (t, m) => this.showBanner(t, m),
            });
        });
    }

    _syncSettingsInputs() {
        const el = this.modalEl;
        if (!el) return;
        const $ = (sel) => el.querySelector(sel);
        const s = this.settings;

        $('#apd-style-mode').value = s.stylePresetMode || 'st_main';
        $('#apd-role-shield').checked = s.enablePlayerRoleShield !== false;
        $('#apd-use-style-params').checked = !!s.useStylePresetParams;
        $('#apd-style-extra-top').value = s.styleExtraTopPrompt || '';

        $('#apd-reply-output-style').value = s.replyOutputStyle || 'outline_director';
        $('#apd-scene-stop-guard').checked = s.enableSceneStopGuard !== false;
        $('#apd-countdown-sec').value = s.preSendCountdownSec;
        $('#apd-recent-floors').value = s.recentFloors;
        $('#apd-cleanup-regex').value = s.customCleanupRegex || '';
        $('#apd-include-char').checked = !!s.includeCharCard;
        $('#apd-include-persona').checked = !!s.includeUserPersona;
        $('#apd-char-max').value = s.charCardMaxChars || 3000;
        $('#apd-lore-max').value = s.worldInfoMaxChars || 4500;
        $('#apd-include-worldinfo').checked = s.includeWorldInfoAndPrompts !== false;
        $('#apd-include-mvu').checked = s.includeMvuState !== false;
        $('#apd-tail-anchor').checked = s.tailAnchorOverride !== false;
        $('#apd-strip-think').checked = !!s.stripThinkTags;

        $('#apd-api-mode').value = s.apiMode;
        $('#apd-api-url').value = s.apiBaseUrl || '';
        $('#apd-api-key').value = s.apiKey || '';
        $('#apd-api-model').value = s.apiModel || '';
        $('#apd-api-temp').value = s.apiTemperature;
        $('#apd-api-tokens').value = s.apiMaxTokens;
        $('#apd-api-timeout').value = s.apiTimeoutSec;
        $('#apd-tool-transport').checked = s.toolTransportEnabled !== false;
        $('#apd-attach-sig').checked = s.attachThoughtSignature !== false;
        $('#apd-tool-pipeline').value = s.toolTransportPipeline || 'auto';
        $('#apd-tool-choice').value = s.toolChoiceStrategy || 'named';
        $('#apd-thinking-suppress').value = s.thinkingSuppressMode || 'auto';
        $('#apd-pad-prompt-on').checked = !!s.textPaddingPromptEnabled;
        $('#apd-pad-user-on').checked = s.textPaddingUserEnabled !== false;
        $('#apd-pad-prompt-chars').value = s.textPaddingPromptChars || 3000;
        $('#apd-pad-custom-text').value = s.customPaddingPromptText || '';
        this._toggleApiModeBox();

        $('#apd-strict-tag-gate').checked = s.strictReplyTagGate !== false;
        $('#apd-enable-refusal-scan').checked = s.enableRefusalScanner !== false;
        $('#apd-pause-on-refusal').checked = s.pauseImmediatelyOnRefusal !== false;
        $('#apd-custom-block-kw').value = s.customBlockKeywords || '';

        $('#apd-sub-retries').value = s.maxSubRetries;
        $('#apd-main-retries').value = s.maxMainRetries;
        $('#apd-main-watchdog').value = s.mainWatchdogSec;
        $('#apd-min-chars').value = s.minMainReplyChars;
        $('#apd-regen-method').value = s.regenerateMethod;

        $('#apd-mvu-mode').value = s.mvuMode;
        $('#apd-mvu-policy').value = s.mvuFailurePolicy;
        $('#apd-mvu-timeout').value = s.mvuWaitTimeoutSec;
        $('#apd-floor-cooldown').value = s.floorCooldownSec;
        $('#apd-mvu-tag-check').checked = !!s.mvuCheckTagEnabled;
        $('#apd-mvu-tag-regex').value = s.mvuTagRegex || '';

        $('#apd-alert-sound').checked = !!s.alertSoundEnabled;
        $('#apd-alert-sound-type').value = s.alertSoundType;
        $('#apd-alert-vibrate').checked = !!s.alertVibrateEnabled;
        $('#apd-alert-notify').checked = !!s.alertNotifyEnabled;
        $('#apd-alert-banner').checked = !!s.alertBannerEnabled;
        $('#apd-alert-title').checked = !!s.alertTitleFlashEnabled;
        $('#apd-keep-awake').checked = !!s.keepAwake;
        $('#apd-show-pill').checked = !!s.showFloatingPill;
    }

    _toggleApiModeBox() {
        const box = this.modalEl?.querySelector('#apd-custom-api-box');
        if (box) box.style.display = this.settings.apiMode === 'custom' ? 'block' : 'none';
    }

    async _refreshContextRadar() {
        const radar = this.modalEl?.querySelector('#apd-context-radar');
        if (!radar) return;
        try {
            const ctxData = await collectRichChatContext(this.settings, this.engine.task.outline || '');
            const st = ctxData.stats;
            const loreTip = st.loreChars > 0
                ? `${st.loreChars}字(${st.promptViewerCaptured ? '含提示词查看器' : '扩展/扫描'})`
                : '0字(跑1楼正文后自动捕获提示词查看器)';
            radar.textContent = `📡 情报雷达：角色卡 ${st.charChars}字 ｜ 人设 ${st.personaChars}字 ｜ 世界书/摘要 ${loreTip} ｜ MVU ${st.mvuChars}字 ｜ 最近 ${st.historyFloors}楼`;
        } catch {
            radar.textContent = '📡 情报雷达：等待进入角色聊天界面';
        }
    }

    _renderActiveComboBar() {
        const bar = this.modalEl?.querySelector('#apd-active-combo');
        if (!bar) return;

        let part1Text = '不使用基础预设';
        if (this.settings.stylePresetMode === 'st_main') {
            const live = readLiveSillyTavernMainPreset(getSTContext());
            part1Text = `酒馆主预设(${live.presetName})`;
        } else if (this.settings.stylePresetMode === 'imported') {
            const active = getActiveImportedStylePreset(this.settings);
            part1Text = active ? `独立预设(${active.name})` : '独立预设(未导入)';
        }

        const tpl = getActivePlotTemplate(this.settings);
        const shieldTag = this.settings.apiMode === 'custom' && this.settings.toolTransportEnabled !== false
            ? `+破甲(${this.settings.toolTransportPipeline || 'auto'})`
            : '';
        const engineText = this.settings.apiMode === 'main'
            ? '酒馆主连接'
            : `副API(${this.settings.apiModel || '未填模型'}${shieldTag})`;

        const styleObj = REPLY_OUTPUT_STYLES.find(x => x.id === (this.settings.replyOutputStyle || 'outline_director')) || REPLY_OUTPUT_STYLES[0];
        const shortStyle = styleObj.id === 'outline_director' ? '走向概要' : (styleObj.id === 'hybrid_ooc' ? '行动+括号指令' : '纯玩家扮演');

        bar.innerHTML = `
            <span>🎨 <b>预设：</b>${esc(part1Text)}</span>
            <span>🧭 <b>形态：</b>${esc(shortStyle)}</span>
            <span>🔌 <b>引擎：</b>${esc(engineText)}</span>
        `;
    }

    _renderStylePresetSection() {
        const el = this.modalEl;
        if (!el) return;
        const mode = this.settings.stylePresetMode || 'st_main';
        el.querySelector('#apd-style-stmain-box').style.display = mode === 'st_main' ? 'block' : 'none';
        el.querySelector('#apd-style-imported-box').style.display = mode === 'imported' ? 'block' : 'none';

        if (mode === 'st_main') {
            this._renderLiveSTMainPreview();
        } else if (mode === 'imported') {
            const select = el.querySelector('#apd-style-select');
            const list = getImportedStylePresets(this.settings);
            if (!list.length) {
                select.innerHTML = '<option value="">（尚未导入任何独立酒馆/文风预设）</option>';
            } else {
                select.innerHTML = list.map(p => {
                    const enabledCount = (p.entries || []).filter(e => e.enabled !== false).length;
                    return `<option value="${esc(p.id)}">${esc(p.name)} (${enabledCount}/${(p.entries || []).length}条)</option>`;
                }).join('');
                const active = getActiveImportedStylePreset(this.settings);
                if (active) select.value = active.id;
            }
            this._renderImportedStyleEditor();
        }
    }

    _renderLiveSTMainPreview() {
        const el = this.modalEl;
        if (!el) return;
        const live = readLiveSillyTavernMainPreset(getSTContext());
        const sumEl = el.querySelector('#apd-stmain-summary');
        const listEl = el.querySelector('#apd-stmain-entries');

        sumEl.textContent = (live.ok ? '✅ ' : '⚠ ') + live.note;
        if (!live.entries.length) {
            listEl.innerHTML = '<div class="apd-hint">暂无可用条目</div>';
            return;
        }
        listEl.innerHTML = live.entries.map((entry, idx) => `
            <div class="apd-entry-card">
                <div class="apd-entry-head">
                    <span>#${idx + 1} [${esc(entry.role)}] <b>${esc(entry.name)}</b></span>
                    <span class="apd-hint">${entry.content.length} 字</span>
                </div>
                <div class="apd-entry-preview">${esc(entry.content.slice(0, 140))}${entry.content.length > 140 ? '...' : ''}</div>
            </div>
        `).join('');
    }

    _renderImportedStyleEditor() {
        const el = this.modalEl;
        if (!el) return;
        const area = el.querySelector('#apd-style-editor-area');
        const active = getActiveImportedStylePreset(this.settings);
        if (!active) {
            area.classList.add('apd-hidden');
            return;
        }
        area.classList.remove('apd-hidden');
        el.querySelector('#apd-style-name-input').value = active.name || '';

        const box = el.querySelector('#apd-style-entries-box');
        box.innerHTML = (active.entries || []).map((entry, idx) => `
            <div class="apd-entry-card" data-entry-idx="${idx}">
                <div class="apd-entry-head">
                    <label class="apd-entry-toggle">
                        <input type="checkbox" class="apd-entry-enabled" ${entry.enabled !== false ? 'checked' : ''} />
                        <input type="text" class="apd-entry-name" value="${esc(entry.name)}" />
                    </label>
                    <select class="apd-entry-role">
                        <option value="system" ${entry.role === 'system' ? 'selected' : ''}>system</option>
                        <option value="user" ${entry.role === 'user' ? 'selected' : ''}>user</option>
                        <option value="assistant" ${entry.role === 'assistant' ? 'selected' : ''}>assistant</option>
                    </select>
                    <button type="button" class="apd-icon-btn apd-entry-del" title="删除此条">✕</button>
                </div>
                <textarea class="apd-entry-content" rows="2">${esc(entry.content)}</textarea>
            </div>
        `).join('');

        box.querySelectorAll('.apd-entry-del').forEach(btn => {
            btn.addEventListener('click', () => {
                const card = btn.closest('.apd-entry-card');
                const idx = Number(card.dataset.entryIdx);
                this._collectStyleEntriesFromDOM(active);
                active.entries.splice(idx, 1);
                saveSettings(this.settings);
                this._renderImportedStyleEditor();
            });
        });
    }

    _collectStyleEntriesFromDOM(activePreset) {
        const cards = this.modalEl?.querySelectorAll('#apd-style-entries-box .apd-entry-card') || [];
        const updated = [];
        cards.forEach((card, idx) => {
            const old = activePreset.entries[idx] || {};
            updated.push({
                identifier: old.identifier || `entry_${idx}`,
                name: card.querySelector('.apd-entry-name')?.value?.trim() || `条目 ${idx + 1}`,
                role: card.querySelector('.apd-entry-role')?.value || 'system',
                content: card.querySelector('.apd-entry-content')?.value || '',
                enabled: !!card.querySelector('.apd-entry-enabled')?.checked,
            });
        });
        activePreset.entries = updated;
    }

    _renderPlotTemplateList() {
        const select = this.modalEl?.querySelector('#apd-plot-select');
        if (!select) return;
        const all = getAllPlotTemplates(this.settings);
        select.innerHTML = all.map(p => {
            const tag = p.builtin ? '[内置] ' : '[自定] ';
            return `<option value="${esc(p.id)}">${esc(tag + p.name)}</option>`;
        }).join('');
        select.value = getActivePlotTemplate(this.settings).id;
        this._fillPlotTemplateEditor();
    }

    _fillPlotTemplateEditor() {
        const el = this.modalEl;
        if (!el) return;
        const p = getActivePlotTemplate(this.settings);
        el.querySelector('#apd-plot-name').value = p.name || '';
        el.querySelector('#apd-plot-sys').value = p.systemPrompt || '';
        el.querySelector('#apd-pacing-intro').value = p.pacingIntro || '';
        el.querySelector('#apd-pacing-mid').value = p.pacingMid || '';
        el.querySelector('#apd-pacing-outro').value = p.pacingOutro || '';
        el.querySelector('#apd-use-note').checked = p.useDirectorNote !== false;
        el.querySelector('#apd-early-done').checked = p.enableEarlyDone !== false;
    }

    renderState(state) {
        this.latestState = state;
        const { task, phase, isLoopActive, logs } = state;
        const pct = task.targetFloors > 0
            ? Math.min(100, Math.round((task.completedFloors / task.targetFloors) * 100))
            : 0;

        if (this.pillEl) {
            this.pillEl.className = 'apd-pill ' + (
                task.status === 'ERROR_PAUSED' ? 'apd-pill-error' :
                isLoopActive ? 'apd-pill-running' :
                task.status === 'DONE' ? 'apd-pill-done' : 'apd-pill-idle'
            );
            const textEl = this.pillEl.querySelector('.apd-pill-text');
            const actBtn = this.pillEl.querySelector('.apd-pill-action');

            if (isLoopActive) {
                textEl.textContent = `${task.completedFloors}/${task.targetFloors} · ${phase}`;
                actBtn.textContent = '⏸';
            } else if (task.status === 'ERROR_PAUSED') {
                textEl.textContent = `⚠ ${task.completedFloors}/${task.targetFloors} 异常`;
                actBtn.textContent = '▶';
            } else if (task.status === 'DONE') {
                textEl.textContent = `✓ ${task.completedFloors}/${task.targetFloors} 完成`;
                actBtn.textContent = '▶';
            } else if (task.status === 'PAUSED' && task.completedFloors > 0) {
                textEl.textContent = `⏸ ${task.completedFloors}/${task.targetFloors}`;
                actBtn.textContent = '▶';
            } else {
                textEl.textContent = '导演 · 待机';
                actBtn.textContent = '▶';
            }
        }

        if (!this.modalEl) return;
        const $ = (sel) => this.modalEl.querySelector(sel);

        $('#apd-header-status').textContent = `${phase} · ${task.completedFloors}/${task.targetFloors} 楼`;
        $('#apd-phase-badge').textContent = phase;
        $('#apd-floor-counter').textContent = `${task.completedFloors} / ${task.targetFloors} 楼 (${pct}%)`;
        $('#apd-progress-fill').style.width = `${pct}%`;

        const syncIfUnfocused = (sel, val) => {
            const node = $(sel);
            if (node && document.activeElement !== node) node.value = val ?? '';
        };
        syncIfUnfocused('#apd-outline', task.outline);
        syncIfUnfocused('#apd-extra-req', task.extraRequirement);
        syncIfUnfocused('#apd-target-floors', task.targetFloors);
        syncIfUnfocused('#apd-director-note', task.directorNote);
        syncIfUnfocused('#apd-floor-plan', task.floorPlanText);

        const startBtn = $('#apd-btn-start');
        startBtn.disabled = isLoopActive;
        const stepBtn = $('#apd-btn-step');
        if (stepBtn) stepBtn.disabled = isLoopActive;
        startBtn.textContent = isLoopActive
            ? '⏳ 运行中...'
            : (task.status === 'PAUSED' || task.status === 'ERROR_PAUSED') && task.completedFloors > 0
                ? '▶ 继续推进'
                : '▶ 开始推进';

        const errBox = $('#apd-error-box');
        if (task.status === 'ERROR_PAUSED' && task.lastError) {
            const parts = [`<div><strong>⚠ ${esc(task.lastError)}</strong></div>`];
            if (task.lastErrorSuggestion) {
                parts.push(`<div class="apd-err-suggest">💡 ${esc(task.lastErrorSuggestion)}</div>`);
            }
            if (task.lastBlockedRawText) {
                parts.push(`<pre class="apd-err-raw">${esc(task.lastBlockedRawText.slice(0, 420))}</pre>`);
            }
            errBox.innerHTML = parts.join('');
            errBox.classList.remove('apd-hidden');
        } else {
            errBox.classList.add('apd-hidden');
        }

        const logBox = $('#apd-log-box');
        logBox.innerHTML = logs.map(item =>
            `<div class="apd-log-item apd-log-${item.level}"><span class="apd-log-ts">[${esc(item.ts)}]</span> ${esc(item.message)}</div>`
        ).join('') || '<div class="apd-log-item">暂无日志</div>';
    }

    switchTab(tabName) {
        if (!this.modalEl || !tabName) return;
        this.settings.activeTab = tabName;
        saveSettings(this.settings);
        this.modalEl.querySelectorAll('.apd-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
        this.modalEl.querySelectorAll('.apd-tab-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === tabName));
        if (tabName === 'style') this._renderStylePresetSection();
        if (tabName === 'task') this._renderActiveComboBar();
    }

    openPanel(tabName = null) {
        if (!this.modalEl) return;
        this.panelOpen = true;
        this.modalEl.classList.remove('apd-hidden');
        if (tabName) this.switchTab(tabName);
        this._renderActiveComboBar();
        this._refreshContextRadar();
        if (this.latestState) this.renderState(this.latestState);
    }

    closePanel() {
        if (!this.modalEl) return;
        this.panelOpen = false;
        this.modalEl.classList.add('apd-hidden');
    }

    togglePanel() {
        if (this.panelOpen) this.closePanel();
        else this.openPanel();
    }
}
