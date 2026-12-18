import {
    getAllPresets,
    getActivePreset,
    saveSettings,
    saveCustomPreset,
    deleteCustomPreset,
    exportPresetsPayload,
    importPresetsPayload,
    loadPillPosition,
    savePillPosition,
} from './storage.js';
import { fetchAvailableModels, testSubApiConnection } from './api.js';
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

    // 1. Magic Wand Menu Entry (#extensionsMenu)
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
                // Close wand menu if open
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

    // 2. Extensions Settings Drawer Backup Card (#extensions_settings2)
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
                    <b>🎬 自动剧情导演 (v0.1.0)</b>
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

    // 3. Ultra-compact draggable mobile-friendly Floating Capsule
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

        // Restore saved position
        const saved = loadPillPosition();
        if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
            this._setPillPosition(saved.x, saved.y);
        } else {
            // Default: right edge, upper-middle (safe for mobile keyboards & bottom input bar)
            this._setPillPosition(window.innerWidth - 138, Math.max(72, Math.floor(window.innerHeight * 0.22)));
        }

        // Pointer drag + tap distinction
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
            if (moved) {
                this._setPillPosition(origLeft + dx, origTop + dy);
            }
        });

        const endDrag = (e) => {
            if (!dragging) return;
            dragging = false;
            try { pill.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
            if (moved) {
                // Snap horizontally to nearest screen edge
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

        // Quick play/pause button inside pill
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

    // 4. High-contrast Top Alert Banner (works in both Browser & TauriTavern)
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
                <button type="button" class="apd-btn apd-btn-warn" id="apd-banner-skip">⏭ 跳过本楼继续</button>
                <button type="button" class="apd-btn" id="apd-banner-panel">打开面板</button>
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
        banner.querySelector('#apd-banner-panel').addEventListener('click', () => {
            this.hideBanner();
            this.openPanel();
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

    // 5. Main Control Panel Modal (4 mobile-first tabs)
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
                            <div class="apd-title">自动剧情导演</div>
                            <div class="apd-subtitle" id="apd-header-status">待机 · 0/6 楼</div>
                        </div>
                    </div>
                    <button type="button" class="apd-icon-btn" id="apd-close-panel" title="关闭">✕</button>
                </div>

                <div class="apd-tabs">
                    <button type="button" class="apd-tab active" data-tab="task">🎬 任务</button>
                    <button type="button" class="apd-tab" data-tab="preset">📝 预设</button>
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
                            <div id="apd-error-box" class="apd-error-box apd-hidden"></div>
                        </div>

                        <div class="apd-field">
                            <label>剧情方向 / 大纲 <span class="apd-hint">（告诉导演这几楼要演什么）</span></label>
                            <textarea id="apd-outline" rows="4" placeholder="例如：两人先一起去商业街买礼物，中途遇到旧相识挑衅产生小摩擦，最后一起回到公寓敞开心扉和好。"></textarea>
                        </div>

                        <div class="apd-field">
                            <label>最高优先级临时要求 <span class="apd-hint">（可选，不改预设临时生效）</span></label>
                            <input type="text" id="apd-extra-req" placeholder="例如：这几楼玩家表现得稍微傲娇一点，不要主动道歉" />
                        </div>

                        <div class="apd-row-2">
                            <div class="apd-field">
                                <label>目标完成楼数</label>
                                <input type="number" id="apd-target-floors" min="1" max="100" value="6" />
                            </div>
                            <div class="apd-field">
                                <label>发送前防翻车倒计时(秒)</label>
                                <input type="number" id="apd-countdown-sec" min="0" max="30" value="0" title="0=全自动直接发；5=填入输入框倒计时5秒供确认" />
                            </div>
                        </div>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary apd-flex-1" id="apd-btn-start">▶ 开始推进</button>
                            <button type="button" class="apd-btn apd-btn-warn" id="apd-btn-pause">⏸ 暂停</button>
                            <button type="button" class="apd-btn" id="apd-btn-reset">↺ 重置</button>
                        </div>

                        <details class="apd-details" open>
                            <summary>🗒️ 导演进度笔记 <span class="apd-hint">（防短上下文失忆，可手动微调）</span></summary>
                            <textarea id="apd-director-note" rows="2" placeholder="开始运行后会自动记录已完成节点与下一步目标，哪怕只读2楼也不会跑偏..."></textarea>
                        </details>

                        <details class="apd-details">
                            <summary>📜 实时运行日志</summary>
                            <div id="apd-log-box" class="apd-log-box"></div>
                        </details>
                    </div>

                    <!-- TAB 2: PRESETS -->
                    <div class="apd-tab-pane" data-pane="preset">
                        <div class="apd-field">
                            <label>当前选用预设</label>
                            <div class="apd-inline-row">
                                <select id="apd-preset-select" class="apd-flex-1"></select>
                                <button type="button" class="apd-btn" id="apd-preset-delete" title="删除自定义预设">🗑</button>
                            </div>
                        </div>

                        <div class="apd-field">
                            <label>预设名称 <span class="apd-hint">（修改内置预设点“另存为新槽位”）</span></label>
                            <input type="text" id="apd-preset-name" placeholder="输入预设名" />
                        </div>

                        <div class="apd-field">
                            <label>系统提示词（仅用于代写玩家回复，不影响正文主预设）</label>
                            <textarea id="apd-preset-sys" rows="6"></textarea>
                        </div>

                        <details class="apd-details">
                            <summary>⏱️ 分阶段动态节奏提示词（铺垫 / 推进 / 收尾）</summary>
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
                            <label><input type="checkbox" id="apd-use-note" /> 启用滚雪球“导演进度笔记”（强烈推荐）</label>
                            <label><input type="checkbox" id="apd-early-done" /> 允许 [PLOT_DONE] 剧情圆满时提前停机</label>
                        </div>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary" id="apd-preset-save">💾 保存/另存槽位</button>
                            <button type="button" class="apd-btn" id="apd-preset-import">📥 导入JSON</button>
                            <button type="button" class="apd-btn" id="apd-preset-export">📤 导出JSON</button>
                            <input type="file" id="apd-preset-file" accept=".json,application/json" style="display:none" />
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
                        <div class="apd-check-row">
                            <label><input type="checkbox" id="apd-include-char" /> 附带角色卡简介摘要</label>
                            <label><input type="checkbox" id="apd-include-persona" /> 附带玩家人设</label>
                            <label><input type="checkbox" id="apd-strip-think" /> 自动剥离 &lt;think&gt; 思考内容</label>
                        </div>
                    </div>

                    <!-- TAB 3: API -->
                    <div class="apd-tab-pane" data-pane="api">
                        <div class="apd-field">
                            <label>代写引擎来源</label>
                            <select id="apd-api-mode">
                                <option value="custom">独立副 API（OpenAI 兼容，省钱不干扰主预设）</option>
                                <option value="main">复用酒馆主预设 / 主连接（generateRaw，免配置）</option>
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
                                    <label>最大 Token</label>
                                    <input type="number" id="apd-api-tokens" step="50" min="64" max="4096" value="500" />
                                </div>
                                <div class="apd-field">
                                    <label>超时(秒)</label>
                                    <input type="number" id="apd-api-timeout" min="10" max="180" value="45" />
                                </div>
                            </div>
                        </div>

                        <div class="apd-btn-row">
                            <button type="button" class="apd-btn apd-btn-primary" id="apd-test-api">🔌 测试 API 连通性</button>
                        </div>
                        <div id="apd-api-test-result" class="apd-hint-box apd-hidden"></div>
                    </div>

                    <!-- TAB 4: GUARD (MVU + RETRY + ALERTS) -->
                    <div class="apd-tab-pane" data-pane="guard">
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
        this._renderPresetList();
    }

    _bindPanelEvents() {
        const el = this.modalEl;
        const $ = (sel) => el.querySelector(sel);

        // Close modal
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
            });
        });

        // Task tab bindings
        $('#apd-outline').addEventListener('input', (e) => {
            this.engine.updateTaskFields({ outline: e.target.value });
        });
        $('#apd-extra-req').addEventListener('input', (e) => {
            this.engine.updateTaskFields({ extraRequirement: e.target.value });
        });
        $('#apd-target-floors').addEventListener('change', (e) => {
            const val = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 6));
            e.target.value = val;
            this.engine.updateTaskFields({ targetFloors: val });
        });
        $('#apd-director-note').addEventListener('input', (e) => {
            this.engine.updateTaskFields({ directorNote: e.target.value });
        });

        $('#apd-btn-start').addEventListener('click', () => {
            this.hideBanner();
            this.engine.startOrResume();
        });
        $('#apd-btn-pause').addEventListener('click', () => this.engine.pause());
        $('#apd-btn-reset').addEventListener('click', () => this.engine.resetTask());

        // Settings direct bindings helper
        const bindSetting = (selector, key, parser = (v) => v, onAfter = null) => {
            const input = $(selector);
            if (!input) return;
            const evt = (input.type === 'checkbox' || input.tagName === 'SELECT') ? 'change' : 'input';
            input.addEventListener(evt, () => {
                const raw = input.type === 'checkbox' ? input.checked : input.value;
                this.settings[key] = parser(raw);
                saveSettings(this.settings);
                onAfter?.(this.settings[key]);
            });
        };

        bindSetting('#apd-countdown-sec', 'preSendCountdownSec', v => Math.max(0, Math.min(30, parseInt(v, 10) || 0)));
        bindSetting('#apd-recent-floors', 'recentFloors', v => Math.max(1, Math.min(20, parseInt(v, 10) || 4)));
        bindSetting('#apd-cleanup-regex', 'customCleanupRegex', String);
        bindSetting('#apd-include-char', 'includeCharCard', Boolean);
        bindSetting('#apd-include-persona', 'includeUserPersona', Boolean);
        bindSetting('#apd-strip-think', 'stripThinkTags', Boolean);

        // API tab bindings
        bindSetting('#apd-api-mode', 'apiMode', String, () => this._toggleApiModeBox());
        bindSetting('#apd-api-url', 'apiBaseUrl', String);
        bindSetting('#apd-api-key', 'apiKey', String);
        bindSetting('#apd-api-model', 'apiModel', String);
        bindSetting('#apd-api-temp', 'apiTemperature', v => Number(v) || 0.75);
        bindSetting('#apd-api-tokens', 'apiMaxTokens', v => parseInt(v, 10) || 500);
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

        // Preset tab bindings
        $('#apd-preset-select').addEventListener('change', (e) => {
            this.settings.activePresetId = e.target.value;
            saveSettings(this.settings);
            this._fillPresetEditor();
        });

        $('#apd-preset-save').addEventListener('click', () => {
            const active = getActivePreset(this.settings);
            const nameInput = $('#apd-preset-name').value.trim();
            const isEditingBuiltin = !!active.builtin;
            const saved = saveCustomPreset(this.settings, {
                id: isEditingBuiltin ? null : active.id,
                name: nameInput || (isEditingBuiltin ? `${active.name}（自定义）` : active.name),
                systemPrompt: $('#apd-preset-sys').value,
                pacingIntro: $('#apd-pacing-intro').value,
                pacingMid: $('#apd-pacing-mid').value,
                pacingOutro: $('#apd-pacing-outro').value,
                useDirectorNote: $('#apd-use-note').checked,
                enableEarlyDone: $('#apd-early-done').checked,
            });
            this._renderPresetList();
            this.engine.log(`已保存自定义预设槽位：「${saved.name}」`);
            alert(`已保存预设：「${saved.name}」`);
        });

        $('#apd-preset-delete').addEventListener('click', () => {
            const active = getActivePreset(this.settings);
            if (active.builtin) {
                alert('内置预设不可删除，您可以修改后点击“保存/另存槽位”创建自己的副本。');
                return;
            }
            if (!confirm(`确定删除自定义预设「${active.name}」吗？`)) return;
            deleteCustomPreset(this.settings, active.id);
            this._renderPresetList();
        });

        $('#apd-preset-export').addEventListener('click', () => {
            const payload = exportPresetsPayload(this.settings, true);
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const active = getActivePreset(this.settings);
            a.href = url;
            a.download = `apd-preset-${active.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });

        $('#apd-preset-import').addEventListener('click', () => {
            $('#apd-preset-file').value = '';
            $('#apd-preset-file').click();
        });

        $('#apd-preset-file').addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                const count = importPresetsPayload(this.settings, text);
                this._renderPresetList();
                alert(`成功导入 ${count} 套预设！`);
            } catch (err) {
                alert(`导入失败：${err?.message || err}`);
            }
        });

        // Guard tab bindings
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

        $('#apd-countdown-sec').value = s.preSendCountdownSec;
        $('#apd-recent-floors').value = s.recentFloors;
        $('#apd-cleanup-regex').value = s.customCleanupRegex || '';
        $('#apd-include-char').checked = !!s.includeCharCard;
        $('#apd-include-persona').checked = !!s.includeUserPersona;
        $('#apd-strip-think').checked = !!s.stripThinkTags;

        $('#apd-api-mode').value = s.apiMode;
        $('#apd-api-url').value = s.apiBaseUrl || '';
        $('#apd-api-key').value = s.apiKey || '';
        $('#apd-api-model').value = s.apiModel || '';
        $('#apd-api-temp').value = s.apiTemperature;
        $('#apd-api-tokens').value = s.apiMaxTokens;
        $('#apd-api-timeout').value = s.apiTimeoutSec;
        this._toggleApiModeBox();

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
        if (box) {
            box.style.display = this.settings.apiMode === 'custom' ? 'block' : 'none';
        }
    }

    _renderPresetList() {
        const select = this.modalEl?.querySelector('#apd-preset-select');
        if (!select) return;
        const all = getAllPresets(this.settings);
        select.innerHTML = all.map(p => {
            const tag = p.builtin ? '[内置] ' : '[自定] ';
            return `<option value="${esc(p.id)}">${esc(tag + p.name)}</option>`;
        }).join('');
        select.value = getActivePreset(this.settings).id;
        this._fillPresetEditor();
    }

    _fillPresetEditor() {
        const el = this.modalEl;
        if (!el) return;
        const p = getActivePreset(this.settings);
        el.querySelector('#apd-preset-name').value = p.name || '';
        el.querySelector('#apd-preset-sys').value = p.systemPrompt || '';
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

        // 1. Update Floating Pill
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

        // 2. Update Modal Panel
        if (!this.modalEl) return;
        const $ = (sel) => this.modalEl.querySelector(sel);

        $('#apd-header-status').textContent = `${phase} · ${task.completedFloors}/${task.targetFloors} 楼`;
        $('#apd-phase-badge').textContent = phase;
        $('#apd-floor-counter').textContent = `${task.completedFloors} / ${task.targetFloors} 楼 (${pct}%)`;
        $('#apd-progress-fill').style.width = `${pct}%`;

        // Sync inputs only when not actively focused by user
        const syncIfUnfocused = (sel, val) => {
            const node = $(sel);
            if (node && document.activeElement !== node) {
                node.value = val ?? '';
            }
        };
        syncIfUnfocused('#apd-outline', task.outline);
        syncIfUnfocused('#apd-extra-req', task.extraRequirement);
        syncIfUnfocused('#apd-target-floors', task.targetFloors);
        syncIfUnfocused('#apd-director-note', task.directorNote);

        const startBtn = $('#apd-btn-start');
        startBtn.disabled = isLoopActive;
        startBtn.textContent = isLoopActive
            ? '⏳ 运行中...'
            : (task.status === 'PAUSED' || task.status === 'ERROR_PAUSED') && task.completedFloors > 0
                ? '▶ 继续推进'
                : '▶ 开始推进';

        const errBox = $('#apd-error-box');
        if (task.status === 'ERROR_PAUSED' && task.lastError) {
            errBox.textContent = `⚠ ${task.lastError}`;
            errBox.classList.remove('apd-hidden');
        } else {
            errBox.classList.add('apd-hidden');
        }

        const logBox = $('#apd-log-box');
        logBox.innerHTML = logs.map(item =>
            `<div class="apd-log-item apd-log-${item.level}"><span class="apd-log-ts">[${esc(item.ts)}]</span> ${esc(item.message)}</div>`
        ).join('') || '<div class="apd-log-item">暂无日志</div>';
    }

    openPanel() {
        if (!this.modalEl) return;
        this.panelOpen = true;
        this.modalEl.classList.remove('apd-hidden');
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
