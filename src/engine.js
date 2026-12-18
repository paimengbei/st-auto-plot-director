import { getSTContext, saveTaskState, loadTaskState } from './storage.js';
import { generatePlayerReply } from './api.js';
import { DirectorBlockError, scanTextForErrorOrRefusal } from './safetyFilter.js';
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
        if (this.task.status === 'RUNNING') {
            this.task.status = 'PAUSED';
            saveTaskState(this.task);
        }

        this.phase = this.task.status === 'IDLE' ? '待机' :
            this.task.status === 'DONE' ? '已完成' :
            this.task.status === 'ERROR_PAUSED' ? '异常暂停' : '已暂停';

        this.logs = [];
        this.runToken = 0;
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
        this.task.lastCheckNote = '';
        this.task.lastSentFloorBrief = '';
        this.task.status = 'IDLE';
        this.task.lastError = '';
        this.task.lastErrorCategory = '';
        this.task.lastErrorSuggestion = '';
        this.task.lastBlockedRawText = '';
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

    async startOrResume({ singleStep = false } = {}) {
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
        this.task.lastErrorCategory = '';
        this.task.lastErrorSuggestion = '';
        this.task.lastBlockedRawText = '';
        saveTaskState(this.task);

        const myToken = ++this.runToken;
        this.isLoopActive = true;
        this.subRetryCount = 0;
        this.mainRetryCount = 0;
        await alertManager.acquireWakeLock(settings.keepAwake);

        this.log(singleStep
            ? `启动单楼试跑模式：仅执行第 ${this.task.completedFloors + 1}/${this.task.targetFloors} 楼...`
            : `启动自动剧情推进：目标 ${this.task.targetFloors} 楼，当前从第 ${this.task.completedFloors + 1} 楼开始。`);
        this._emit();

        try {
            await this._runLoop(myToken, { singleStep });
        } catch (err) {
            if (myToken === this.runToken) {
                await this._enterErrorPause({
                    title: '运行发生未捕获异常',
                    message: err?.message || String(err),
                    category: 'PROXY_ERROR',
                    suggestion: '请查看运行日志，确认配置后点击继续。',
                });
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
            this.task.lastErrorCategory = '';
            this.task.lastErrorSuggestion = '';
            this.task.lastBlockedRawText = '';
            saveTaskState(this.task);
            this.log(`已手动跳过异常楼层，进度推进至 ${this.task.completedFloors}/${this.task.targetFloors}。`, 'warn');
        }
        await this.startOrResume();
    }

    async _enterErrorPause(errInfo) {
        const info = typeof errInfo === 'string'
            ? { title: '自动剧情导演异常暂停', message: errInfo, category: 'PROXY_ERROR', suggestion: '', rawPreview: '' }
            : errInfo;

        const settings = this.getSettings();
        this.runToken++;
        this.isLoopActive = false;
        this.task.status = 'ERROR_PAUSED';
        this.task.lastError = info.message || '未知异常';
        this.task.lastErrorCategory = info.category || '';
        this.task.lastErrorSuggestion = info.suggestion || '';
        this.task.lastBlockedRawText = info.rawPreview || '';
        this.phase = (info.category === 'POLICY_BLOCK' || info.category === 'AI_REFUSAL') ? '拦截暂停' : '异常暂停';
        saveTaskState(this.task);
        await alertManager.releaseWakeLock();

        this.log(`❌ [${info.title || '异常'}] ${info.message}`, 'error');
        if (info.rawPreview) {
            this.log(`↳ 拦截到的原始返回：${info.rawPreview.slice(0, 180)}`, 'warn');
        }
        this._emit();

        const fullBannerMsg = [
            info.message,
            info.suggestion ? `💡 建议：${info.suggestion}` : '',
            info.rawPreview ? `📄 拦截原文：${info.rawPreview.slice(0, 220)}${info.rawPreview.length > 220 ? '...' : ''}` : '',
        ].filter(Boolean).join('\n');

        await alertManager.triggerStrongAlert(settings, {
            title: `${info.title || '自动剧情导演异常'}（第 ${this.task.completedFloors + 1}/${this.task.targetFloors} 楼）`,
            message: fullBannerMsg,
            onShowBanner: (t, m) => this.onShowBanner?.(t, m, info.category),
        });
    }

    async _runLoop(myToken, { singleStep = false } = {}) {
        const isCancelled = () => myToken !== this.runToken;

        while (!isCancelled() && this.task.completedFloors < this.task.targetFloors) {
            const settings = this.getSettings();
            const floorNum = this.task.completedFloors + 1;

            this.phase = '构思回复';
            this._emit();

            const subResult = await this._runSubApiWithRetries(settings, floorNum, isCancelled);
            if (isCancelled()) return;
            if (!subResult.ok) {
                await this._enterErrorPause(subResult.errorInfo);
                return;
            }

            const { reply, directorNote, checkNote, plotDone } = subResult.data;
            if (checkNote) {
                this.task.lastCheckNote = checkNote;
                this.log(`🔎 导演自检：${checkNote.slice(0, 90)}${checkNote.length > 90 ? '...' : ''}`);
            }
            this.log(`第 ${floorNum} 楼玩家回复已通过安全防火墙（${reply.length} 字）：${reply.slice(0, 48)}${reply.length > 48 ? '...' : ''}`);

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

            const finalTextToSend = countdownSec > 0 ? (this._readTextarea() || reply) : reply;

            const mainResult = await this._sendAndWaitMainWithRetries(settings, floorNum, finalTextToSend, isCancelled);
            if (isCancelled()) return;
            if (!mainResult.ok) {
                await this._enterErrorPause(mainResult.errorInfo);
                return;
            }

            this.task.completedFloors = floorNum;
            this.task.lastSentFloorBrief = finalTextToSend;
            if (directorNote) {
                this.task.directorNote = directorNote;
            }
            saveTaskState(this.task);
            this.log(`✅ 第 ${floorNum}/${this.task.targetFloors} 楼完成。`);

            if (singleStep && floorNum < this.task.targetFloors) {
                this.task.status = 'PAUSED';
                this.phase = '试跑暂停';
                saveTaskState(this.task);
                this.log(`🧪 单楼试跑完成（第 ${floorNum}/${this.task.targetFloors} 楼）。确认效果满意后可点“继续推进”。`);
                this._emit();
                return;
            }

            if (plotDone && floorNum < this.task.targetFloors) {
                this.log('检测到 [PLOT_DONE] 提前收尾标记，本段剧情已自然圆满结束！');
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
        let lastErrObj = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };
            this.subRetryCount = attempt;
            if (attempt > 0) {
                const waitSec = Math.min(20, 3 * Math.pow(2, attempt - 1));
                this.phase = `副API重试(${attempt}/${maxRetries})`;
                this._emit();
                this.log(`副 API 第 ${attempt}/${maxRetries} 次重试（等待 ${waitSec}s）...`, 'warn');
                await sleep(waitSec * 1000);
                if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };
            }

            try {
                const data = await generatePlayerReply(settings, this.task);
                this.subRetryCount = 0;
                return { ok: true, data };
            } catch (err) {
                const blockErr = err instanceof DirectorBlockError
                    ? err
                    : new DirectorBlockError({
                        category: 'PROXY_ERROR',
                        title: '副 API 调用异常',
                        message: err?.message || String(err),
                        retryable: true,
                    });

                lastErrObj = blockErr;
                this.log(`第 ${floorNum} 楼副 API 被拦截/失败 [${blockErr.category}]：${blockErr.message}`, 'warn');

                // Non-retryable config/auth error -> stop immediately!
                if (blockErr.category === 'AUTH_OR_CONFIG') {
                    return { ok: false, errorInfo: blockErr };
                }

                // Policy Block or AI Refusal -> if user enabled immediate pause (default ON), don't waste retries!
                if ((blockErr.category === 'POLICY_BLOCK' || blockErr.category === 'AI_REFUSAL') && settings.pauseImmediatelyOnRefusal !== false) {
                    return { ok: false, errorInfo: blockErr };
                }
            }
        }

        return {
            ok: false,
            errorInfo: {
                category: lastErrObj?.category || 'PROXY_ERROR',
                title: lastErrObj?.title || '副 API 多次重试失败',
                message: `副 API 连续失败 ${maxRetries + 1} 次（最后原因：${lastErrObj?.message || '未知错误'}）。未向聊天发送任何异常文本。`,
                suggestion: lastErrObj?.suggestion || '请检查网络、预设或副 API 参数后点击继续。',
                rawPreview: lastErrObj?.rawPreview || '',
            },
        };
    }

    async _sendAndWaitMainWithRetries(settings, floorNum, playerReplyText, isCancelled) {
        const maxRetries = Math.max(0, Number(settings.maxMainRetries) || 3);
        const ctx = getSTContext();
        const prevChatLen = ctx?.chat?.length || 0;
        const prevLastMsgId = Math.max(0, prevChatLen - 1);
        const prevMvuSnap = snapshotMvuData(prevLastMsgId);

        let userMessageSent = false;
        let lastErrInfo = { category: 'MAIN_ERROR', title: '酒馆正文异常', message: '正文生成未知错误', suggestion: '' };

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };
            this.mainRetryCount = attempt;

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
                if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };

                await this._triggerMainRetry(settings);
            }

            this.phase = attempt === 0 ? '等正文生成' : `等正文重试(${attempt}/${maxRetries})`;
            this._emit();

            const genResult = await this._waitForMainGenerationEnd(settings, isCancelled);
            if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };

            if (!genResult.ok) {
                lastErrInfo = {
                    category: 'MAIN_ERROR',
                    title: '酒馆正文生成中断/超时',
                    message: genResult.reason,
                    suggestion: '请检查酒馆主 API 连通性或节点状态。',
                };
                this.log(`第 ${floorNum} 楼正文生成异常：${genResult.reason}`, 'warn');
                this._tryStopSTGeneration();
                continue;
            }

            await sleep(500);
            if (isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };

            const health = this._checkMainReplyHealth(settings, prevChatLen);
            if (!health.ok) {
                lastErrInfo = health.errorInfo || {
                    category: 'MAIN_ERROR',
                    title: '酒馆正文体检未通过',
                    message: health.reason,
                    suggestion: '可点击重刷当前楼层或检查酒馆主预设。',
                };
                this.log(`第 ${floorNum} 楼正文体检未通过：${lastErrInfo.message}`, 'warn');

                // If main ST reply itself was a policy block / AI refusal and immediate pause is ON -> pause so user can fix!
                if ((lastErrInfo.category === 'POLICY_BLOCK' || lastErrInfo.category === 'AI_REFUSAL') && settings.pauseImmediatelyOnRefusal !== false) {
                    return { ok: false, errorInfo: lastErrInfo };
                }
                continue;
            }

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

            if (mvuRes.cancelled || isCancelled()) return { ok: false, errorInfo: { message: '已取消' } };

            if (!mvuRes.ok) {
                lastErrInfo = {
                    category: 'MAIN_ERROR',
                    title: 'MVU 变量守护未通过',
                    message: mvuRes.reason,
                    suggestion: '请检查当前楼层变量是否正确写入，再决定继续或重刷。',
                };
                if (mvuRes.policy === 'pause') {
                    return { ok: false, errorInfo: lastErrInfo };
                }
                this.log('MVU 校验未通过，准备自动重刷当前正文楼层...', 'warn');
                continue;
            }

            this.mainRetryCount = 0;
            return { ok: true };
        }

        return {
            ok: false,
            errorInfo: {
                category: lastErrInfo.category || 'MAIN_ERROR',
                title: lastErrInfo.title || '酒馆正文多次失败',
                message: `酒馆正文/MVU 连续失败 ${maxRetries + 1} 次（最后原因：${lastErrInfo.message}）。已暂停防乱档。`,
                suggestion: lastErrInfo.suggestion || '请检查酒馆主 API、主预设或变量后继续。',
                rawPreview: lastErrInfo.rawPreview || '',
            },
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
            if (stopBtn && stopBtn.offsetParent !== null) stopBtn.click();
        } catch { /* ignore */ }
    }

    async _triggerMainRetry(settings) {
        const ctx = getSTContext();
        const chat = ctx?.chat || [];
        const lastMsg = chat[chat.length - 1];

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

            const onStarted = () => { sawGenerationStart = true; };
            const onEnded = () => { setTimeout(() => done(true), 350); };
            const onStopped = () => { done(false, '酒馆生成被中断 (GENERATION_STOPPED)'); };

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

    _checkMainReplyHealth(settings, prevChatLen) {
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

        // Check if main reply itself contains blockReason / proxy error / AI refusal!
        const threat = scanTextForErrorOrRefusal(text, settings, { isMainReply: true });
        if (threat) {
            return { ok: false, reason: threat.message, errorInfo: threat };
        }

        const minChars = Math.max(0, Number(settings.minMainReplyChars) || 0);
        if (text.length < minChars) {
            return { ok: false, reason: `正文过短（仅 ${text.length} 字，低于设定阈值 ${minChars} 字）` };
        }

        if (settings.errorKeywords?.trim()) {
            try {
                const errReg = new RegExp(settings.errorKeywords.trim(), 'i');
                if (text.length < 400 && errReg.test(text)) {
                    return { ok: false, reason: `正文疑似包含报错信息：${text.slice(0, 80)}` };
                }
            } catch { /* ignore */ }
        }

        return { ok: true, messageId: lastIdx, messageText: text };
    }
}
