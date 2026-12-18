import { getSTContext, saveTaskState, loadTaskState } from './storage.js';
import { generatePlayerReply } from './api.js';
import { snapshotMvuData, waitForMvuAndSettle } from './mvuGuard.js';
import { alertManager } from './alertManager.js';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export class PlotDirectorEngine {
    constructor(getSettings, onStateChange, onShowBanner) {
        this.getSettings = getSettings;
        this.onStateChange = onStateChange;
        this.onShowBanner = onShowBanner;

        this.task = loadTaskState();
        // If page refreshed while running, gracefully turn into PAUSED so user can resume
        if (this.task.status === 'RUNNING') {
            this.task.status = 'PAUSED';
            saveTaskState(this.task);
        }

        this.phase = this.task.status === 'IDLE' ? '待机' :
            this.task.status === 'DONE' ? '已完成' :
            this.task.status === 'ERROR_PAUSED' ? '异常暂停' : '已暂停';

        this.logs = [];
        this.runToken = 0; // increments on every stop/pause to cancel in-flight loops cleanly
        this.isLoopActive = false;
        this.countdownLeft = 0;
        this.subRetryCount = 0;
        this.mainRetryCount = 0;
    }

    log(message, level = 'info') {
        const now = new Date();
        const ts = now.toTimeString().slice(0, 8);
        this.logs.unshift({ ts, message, level });
        if (this.logs.length > 80) this.logs.pop();
        this._emit();
    }

    _emit() {
        try {
            this.onStateChange?.({
                task: { ...this.task },
                phase: this.phase,
                countdownLeft: this.countdownLeft,
                isLoopActive: this.isLoopActive,
                subRetryCount: this.subRetryCount,
                mainRetryCount: this.mainRetryCount,
                logs: this.logs,
            });
        } catch (err) {
            console.error('[APD] onStateChange error:', err);
        }
    }

    updateTaskFields(patch) {
        this.task = { ...this.task, ...patch };
        saveTaskState(this.task);
        this._emit();
    }

    resetTask() {
        this.pause('任务已重置');
        this.task.completedFloors = 0;
        this.task.directorNote = '';
        this.task.status = 'IDLE';
        this.task.lastError = '';
        this.phase = '待机';
        this.subRetryCount = 0;
        this.mainRetryCount = 0;
        saveTaskState(this.task);
        alertManager.stopTitleFlash();
        this.log('已重置当前任务进度与导演笔记。');
        this._emit();
    }

    pause(reason = '用户手动暂停') {
        this.runToken++;
        this.isLoopActive = false;
        this.countdownLeft = 0;
        alertManager.releaseWakeLock();
        alertManager.stopTitleFlash();
        if (this.task.status === 'RUNNING') {
            this.task.status = 'PAUSED';
            saveTaskState(this.task);
        }
        this.phase = '已暂停';
        this.log(reason, 'warn');
        this._emit();
    }

    async startOrResume() {
        if (this.isLoopActive) return;

        const settings = this.getSettings();
        alertManager.unlockAudio();
        alertManager.stopTitleFlash();

        if (!this.task.outline?.trim()) {
            this.log('请先填写【剧情方向 / 大纲】再开始运行！', 'error');
            return;
        }

        const ctx = getSTContext();
        if (!ctx || !Array.isArray(ctx.chat)) {
            this.log('请先进入一个角色卡聊天对话，再启动自动剧情导演！', 'error');
            return;
        }

        if (this.task.status === 'DONE' || this.task.completedFloors >= this.task.targetFloors) {
            this.task.completedFloors = 0;
        }

        this.task.status = 'RUNNING';
        this.task.lastError = '';
        saveTaskState(this.task);

        const myToken = ++this.runToken;
        this.isLoopActive = true;
        this.subRetryCount = 0;
        this.mainRetryCount = 0;
        await alertManager.acquireWakeLock(settings.keepAwake);

        this.log(`启动自动剧情推进：目标 ${this.task.targetFloors} 楼，当前从第 ${this.task.completedFloors + 1} 楼开始。`);
        this._emit();

        try {
            await this._runLoop(myToken);
        } catch (err) {
            if (myToken === this.runToken) {
                await this._enterErrorPause(`运行异常：${err?.message || err}`);
            }
        } finally {
            if (myToken === this.runToken) {
                this.isLoopActive = false;
                await alertManager.releaseWakeLock();
                this._emit();
            }
        }
    }

    async skipErrorFloorAndContinue() {
        if (this.task.status === 'ERROR_PAUSED') {
            this.task.completedFloors = Math.min(this.task.targetFloors, this.task.completedFloors + 1);
            this.task.lastError = '';
            saveTaskState(this.task);
            this.log(`已手动跳过异常楼层，进度推进至 ${this.task.completedFloors}/${this.task.targetFloors}。`, 'warn');
        }
        await this.startOrResume();
    }

    async _enterErrorPause(errorMessage) {
        const settings = this.getSettings();
        this.runToken++;
        this.isLoopActive = false;
        this.task.status = 'ERROR_PAUSED';
        this.task.lastError = errorMessage;
        this.phase = '异常暂停';
        saveTaskState(this.task);
        await alertManager.releaseWakeLock();

        this.log(`❌ ${errorMessage}`, 'error');
        this._emit();

        await alertManager.triggerStrongAlert(settings, {
            title: `自动剧情导演异常（第 ${this.task.completedFloors + 1}/${this.task.targetFloors} 楼）`,
            message: errorMessage,
            onShowBanner: this.onShowBanner,
        });
    }

    async _runLoop(myToken) {
        const isCancelled = () => myToken !== this.runToken;

        while (!isCancelled() && this.task.completedFloors < this.task.targetFloors) {
            const settings = this.getSettings();
            const floorNum = this.task.completedFloors + 1;

            // Step 1: Sub-API writes player reply (with retries)
            this.phase = '构思回复';
            this._emit();

            const subResult = await this._runSubApiWithRetries(settings, floorNum, isCancelled);
            if (isCancelled()) return;
            if (!subResult.ok) {
                await this._enterErrorPause(subResult.error);
                return;
            }

            const { reply, directorNote, plotDone } = subResult.data;
            this.log(`第 ${floorNum} 楼玩家回复已生成（${reply.length} 字）：${reply.slice(0, 48)}${reply.length > 48 ? '...' : ''}`);

            // Step 2: Optional pre-send countdown (semi-auto safeguard)
            const countdownSec = Math.max(0, Number(settings.preSendCountdownSec) || 0);
            if (countdownSec > 0) {
                this._fillTextarea(reply);
                for (let s = countdownSec; s > 0; s--) {
                    if (isCancelled()) return;
                    this.countdownLeft = s;
                    this.phase = `发送倒计时 ${s}s`;
                    this._emit();
                    await sleep(1000);
                }
                this.countdownLeft = 0;
            }
            if (isCancelled()) return;

            // Read potentially user-edited text from textarea if countdown was active
            const finalTextToSend = countdownSec > 0 ? (this._readTextarea() || reply) : reply;

            // Step 3: Send to SillyTavern & wait for main reply + health check + MVU guard (with retries)
            const mainResult = await this._sendAndWaitMainWithRetries(settings, floorNum, finalTextToSend, isCancelled);
            if (isCancelled()) return;
            if (!mainResult.ok) {
                await this._enterErrorPause(mainResult.error);
                return;
            }

            // Step 4: Commit floor progress & updated director note
            this.task.completedFloors = floorNum;
            if (directorNote) {
                this.task.directorNote = directorNote;
            }
            saveTaskState(this.task);
            this.log(`✅ 第 ${floorNum}/${this.task.targetFloors} 楼完成。`);

            if (plotDone && floorNum < this.task.targetFloors) {
                this.log(`检测到 [PLOT_DONE] 提前收尾标记，本段剧情已自然圆满结束！`);
                break;
            }
        }

        if (!isCancelled()) {
            const settings = this.getSettings();
            this.task.status = 'DONE';
            this.phase = '已完成';
            saveTaskState(this.task);
            this.log(`🎉 自动剧情推进全部完成（共 ${this.task.completedFloors} 楼）！`);
            this._emit();
            await alertManager.triggerDoneNotice(settings, {
                title: '自动剧情导演：任务完成',
                message: `已完成 ${this.task.completedFloors} 楼剧情推进，欢迎回来查看正文！`,
            });
        }
    }

    async _runSubApiWithRetries(settings, floorNum, isCancelled) {
        const maxRetries = Math.max(0, Number(settings.maxSubRetries) || 3);
        let lastErr = '未知错误';

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (isCancelled()) return { ok: false, error: '已取消' };
            this.subRetryCount = attempt;
            if (attempt > 0) {
                const waitSec = Math.min(20, 3 * Math.pow(2, attempt - 1));
                this.phase = `副API重试(${attempt}/${maxRetries})`;
                this._emit();
                this.log(`副 API 第 ${attempt}/${maxRetries} 次重试（等待 ${waitSec}s）...`, 'warn');
                await sleep(waitSec * 1000);
                if (isCancelled()) return { ok: false, error: '已取消' };
            }

            try {
                const data = await generatePlayerReply(settings, this.task);
                this.subRetryCount = 0;
                return { ok: true, data };
            } catch (err) {
                lastErr = err?.message || String(err);
                this.log(`第 ${floorNum} 楼副 API 失败：${lastErr}`, 'warn');
            }
        }

        return {
            ok: false,
            error: `副 API 连续失败 ${maxRetries + 1} 次（最后错误：${lastErr}）。请检查网络、API Key 或模型配置后点击继续。`,
        };
    }

    async _sendAndWaitMainWithRetries(settings, floorNum, playerReplyText, isCancelled) {
        const maxRetries = Math.max(0, Number(settings.maxMainRetries) || 3);
        const ctx = getSTContext();
        const prevChatLen = ctx?.chat?.length || 0;
        const prevLastMsgId = Math.max(0, prevChatLen - 1);
        const prevMvuSnap = snapshotMvuData(prevLastMsgId);

        let userMessageSent = false;
        let lastErr = '正文生成未知错误';

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (isCancelled()) return { ok: false, error: '已取消' };
            this.mainRetryCount = attempt;

            const currentChat = getSTContext()?.chat || [];
            const lastMsgBeforeAttempt = currentChat[currentChat.length - 1];
            const prevSwipeText = lastMsgBeforeAttempt ? String(lastMsgBeforeAttempt.mes || '') : '';

            if (!userMessageSent) {
                this.phase = '发送正文';
                this._emit();
                this.log(`向酒馆发送第 ${floorNum} 楼玩家回复，等待主 API 生成正文...`);
                this._sendPlayerMessageToST(playerReplyText);
                userMessageSent = true;
            } else {
                const waitSec = Math.min(20, 3 * attempt);
                this.phase = `正文重试(${attempt}/${maxRetries})`;
                this._emit();
                this.log(`正文第 ${attempt}/${maxRetries} 次重试（等待 ${waitSec}s 后重刷）...`, 'warn');
                await sleep(waitSec * 1000);
                if (isCancelled()) return { ok: false, error: '已取消' };

                await this._triggerMainRetry(settings, prevChatLen);
            }

            // Wait for main SillyTavern generation to finish
            this.phase = attempt === 0 ? '等正文生成' : `等正文重试(${attempt}/${maxRetries})`;
            this._emit();

            const genResult = await this._waitForMainGenerationEnd(settings, isCancelled);
            if (isCancelled()) return { ok: false, error: '已取消' };

            if (!genResult.ok) {
                lastErr = genResult.reason;
                this.log(`第 ${floorNum} 楼正文生成异常：${lastErr}`, 'warn');
                // Try stopping hung generation before next retry
                this._tryStopSTGeneration();
                continue;
            }

            // Small DOM/chat sync settle
            await sleep(500);
            if (isCancelled()) return { ok: false, error: '已取消' };

            // Health check on the newly generated assistant message
            const health = this._checkMainReplyHealth(settings, prevChatLen, attempt > 0 ? prevSwipeText : null);
            if (!health.ok) {
                lastErr = health.reason;
                this.log(`第 ${floorNum} 楼正文体检未通过：${lastErr}`, 'warn');
                continue;
            }

            // MVU Three-Layer Guard & Cooldown
            this.phase = '等MVU结算';
            this._emit();

            const mvuRes = await waitForMvuAndSettle({
                settings,
                latestMessageId: health.messageId,
                latestMessageText: health.messageText,
                prevSnapshot: prevMvuSnap,
                isCancelled,
                onLog: (msg) => this.log(msg),
            });

            if (mvuRes.cancelled || isCancelled()) return { ok: false, error: '已取消' };

            if (!mvuRes.ok) {
                lastErr = mvuRes.reason;
                if (mvuRes.policy === 'pause') {
                    return {
                        ok: false,
                        error: `MVU 变量守护触发严格暂停：${lastErr}。请确认变量状态后手动继续。`,
                    };
                }
                // policy === 'retry': loop will regenerate assistant message
                this.log(`MVU 校验未通过，准备自动重刷当前正文楼层...`, 'warn');
                continue;
            }

            this.mainRetryCount = 0;
            return { ok: true };
        }

        return {
            ok: false,
            error: `酒馆正文/MVU 连续失败 ${maxRetries + 1} 次（最后原因：${lastErr}）。已暂停防乱档，请检查主 API 或变量后继续。`,
        };
    }

    _fillTextarea(text) {
        const ta = document.getElementById('send_textarea');
        if (!ta) throw new Error('未找到酒馆输入框 (#send_textarea)');
        ta.value = text;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new Event('change', { bubbles: true }));
    }

    _readTextarea() {
        const ta = document.getElementById('send_textarea');
        return ta ? ta.value.trim() : '';
    }

    _sendPlayerMessageToST(text) {
        this._fillTextarea(text);
        const sendBtn = document.getElementById('send_but');
        if (!sendBtn) throw new Error('未找到酒馆发送按钮 (#send_but)');
        sendBtn.click();
    }

    _tryStopSTGeneration() {
        try {
            const stopBtn = document.getElementById('mes_stop');
            if (stopBtn && stopBtn.offsetParent !== null) {
                stopBtn.click();
            }
        } catch { /* ignore */ }
    }

    async _triggerMainRetry(settings, prevChatLen) {
        const ctx = getSTContext();
        const chat = ctx?.chat || [];
        const lastMsg = chat[chat.length - 1];

        // Case A: User message is at the end (no assistant reply was created yet)
        if (!lastMsg || lastMsg.is_user) {
            this.log('检测到末尾为玩家消息（未生成正文），重新触发正文回复...');
            if (typeof ctx?.executeSlashCommandsWithOptions === 'function') {
                await ctx.executeSlashCommandsWithOptions('/trigger');
                return;
            }
            if (typeof ctx?.executeSlashCommands === 'function') {
                await ctx.executeSlashCommands('/trigger');
                return;
            }
            const sendBtn = document.getElementById('send_but');
            if (sendBtn) {
                this._fillTextarea('');
                sendBtn.click();
            }
            return;
        }

        // Case B: Assistant reply exists (broken/empty/missing MVU) -> Regenerate or Swipe without duplicating user msg!
        if (settings.regenerateMethod === 'swipe') {
            const swipeBtn = document.querySelector('#chat .last_mes .swipe_right');
            if (swipeBtn) {
                this.log('触发向右滑动 (Swipe) 重新生成正文...');
                swipeBtn.click();
                return;
            }
        }

        const regenBtn = document.getElementById('option_regenerate');
        if (regenBtn) {
            this.log('触发重生成 (#option_regenerate) 刷新当前正文楼层...');
            regenBtn.click();
            return;
        }

        if (typeof ctx?.executeSlashCommandsWithOptions === 'function') {
            await ctx.executeSlashCommandsWithOptions('/regenerate');
            return;
        }
        if (typeof ctx?.executeSlashCommands === 'function') {
            await ctx.executeSlashCommands('/regenerate');
            return;
        }

        throw new Error('无法触发酒馆正文重生成按钮，请手动重试');
    }

    _waitForMainGenerationEnd(settings, isCancelled) {
        return new Promise(resolve => {
            const ctx = getSTContext();
            const eventSource = ctx?.eventSource;
            const eventTypes = ctx?.event_types || {};
            const watchdogMs = Math.max(20, Number(settings.mainWatchdogSec) || 180) * 1000;

            let finished = false;
            let sawGenerationStart = false;
            const cleanups = [];

            const done = (ok, reason = '') => {
                if (finished) return;
                finished = true;
                for (const fn of cleanups) {
                    try { fn(); } catch { /* ignore */ }
                }
                resolve({ ok, reason });
            };

            const onStarted = () => {
                sawGenerationStart = true;
            };
            const onEnded = () => {
                // Delay slightly to allow chat array & DOM to commit
                setTimeout(() => done(true), 350);
            };
            const onStopped = () => {
                done(false, '酒馆生成被中断 (GENERATION_STOPPED)');
            };

            if (eventSource?.on) {
                if (eventTypes.GENERATION_STARTED) {
                    eventSource.on(eventTypes.GENERATION_STARTED, onStarted);
                    cleanups.push(() => eventSource.removeListener?.(eventTypes.GENERATION_STARTED, onStarted));
                }
                if (eventTypes.GENERATION_ENDED) {
                    eventSource.on(eventTypes.GENERATION_ENDED, onEnded);
                    cleanups.push(() => eventSource.removeListener?.(eventTypes.GENERATION_ENDED, onEnded));
                }
                if (eventTypes.CHARACTER_MESSAGE_RENDERED) {
                    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, onEnded);
                    cleanups.push(() => eventSource.removeListener?.(eventTypes.CHARACTER_MESSAGE_RENDERED, onEnded));
                }
                if (eventTypes.GENERATION_STOPPED) {
                    eventSource.on(eventTypes.GENERATION_STOPPED, onStopped);
                    cleanups.push(() => eventSource.removeListener?.(eventTypes.GENERATION_STOPPED, onStopped));
                }
            }

            // Backup DOM polling in case events didn't fire (e.g. instant error or custom client)
            const startedAt = Date.now();
            const pollTimer = setInterval(() => {
                if (isCancelled()) {
                    done(false, '任务已取消');
                    return;
                }
                const stopBtn = document.getElementById('mes_stop');
                const isBusy = !!(stopBtn && window.getComputedStyle(stopBtn).display !== 'none');
                if (isBusy) {
                    sawGenerationStart = true;
                } else if (sawGenerationStart && Date.now() - startedAt > 2000) {
                    done(true);
                } else if (!sawGenerationStart && Date.now() - startedAt > 12000) {
                    // Wait up to 12s if ST never even entered busy state -> likely instant API error
                    done(false, '发送后 12 秒内酒馆未进入生成状态（可能主 API 报错或未连接）');
                }
            }, 600);
            cleanups.push(() => clearInterval(pollTimer));

            const watchTimer = setTimeout(() => {
                done(false, `主 API 生成超时（超过 ${Math.round(watchdogMs / 1000)} 秒未结束）`);
            }, watchdogMs);
            cleanups.push(() => clearTimeout(watchTimer));
        });
    }

    _checkMainReplyHealth(settings, prevChatLen, prevSwipeText) {
        const ctx = getSTContext();
        const chat = ctx?.chat || [];
        if (chat.length <= prevChatLen) {
            return { ok: false, reason: '聊天楼层未增加，未检测到新正文' };
        }

        const lastIdx = chat.length - 1;
        const lastMsg = chat[lastIdx];
        if (!lastMsg || lastMsg.is_user) {
            return { ok: false, reason: '最新一楼仍是玩家消息，角色正文未生成' };
        }

        const text = String(lastMsg.mes || '').trim();
        const minChars = Math.max(0, Number(settings.minMainReplyChars) || 0);
        if (text.length < minChars) {
            return { ok: false, reason: `正文过短（仅 ${text.length} 字，低于设定阈值 ${minChars} 字）` };
        }

        if (settings.errorKeywords?.trim()) {
            try {
                const errReg = new RegExp(settings.errorKeywords.trim(), 'i');
                // Only flag error keywords when message is very short (< 250 chars) so normal story prose isn't falsely flagged
                if (text.length < 250 && errReg.test(text)) {
                    return { ok: false, reason: `正文疑似包含报错信息：${text.slice(0, 80)}` };
                }
            } catch { /* ignore bad regex */ }
        }

        return {
            ok: true,
            messageId: lastIdx,
            messageText: text,
        };
    }
}
