import { getSTContext } from './storage.js';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export function detectMvuRuntime() {
    return window.Mvu || globalThis.Mvu || null;
}

export function snapshotMvuData(messageId) {
    try {
        const mvu = detectMvuRuntime();
        if (!mvu || typeof mvu.getMvuData !== 'function') return null;
        const data = mvu.getMvuData({ type: 'message', message_id: messageId });
        return data ? JSON.stringify(data.stat_data ?? data) : null;
    } catch {
        return null;
    }
}

export function checkMvuTagInMessage(messageText, regexPattern) {
    if (!regexPattern || !regexPattern.trim()) return true;
    try {
        const reg = new RegExp(regexPattern, 'i');
        return reg.test(String(messageText || ''));
    } catch {
        return true;
    }
}

export async function waitForMvuAndSettle({
    settings,
    latestMessageId,
    latestMessageText,
    prevSnapshot,
    isCancelled,
    onLog,
}) {
    const mode = settings.mvuMode || 'auto';
    const mvu = detectMvuRuntime();
    const shouldGuardMvu = mode === 'force' || (mode === 'auto' && !!mvu);

    if (shouldGuardMvu) {
        if (!mvu) {
            onLog('未检测到 Mvu 全局对象（强制模式），将执行标签校验与安全缓冲。');
        } else {
            const timeoutMs = Math.max(3, Number(settings.mvuWaitTimeoutSec) || 20) * 1000;
            const eventName = mvu.events?.VARIABLE_UPDATE_ENDED || 'mag_variable_update_ended';
            onLog(`MVU 守护生效：等待变量结算事件 (${Math.round(timeoutMs / 1000)}s 超时)...`);

            const eventResult = await waitForMvuEventOrSnapshot({
                mvu,
                eventName,
                latestMessageId,
                prevSnapshot,
                timeoutMs,
                isCancelled,
            });

            if (isCancelled()) return { ok: false, cancelled: true, reason: '任务已取消' };

            if (eventResult.settled) {
                onLog(`MVU 变量已确认结算（途径：${eventResult.via}）。`);
            } else {
                const reason = `等待 MVU 变量更新超时（超过 ${Math.round(timeoutMs / 1000)} 秒未收到完成回执）`;
                onLog(`⚠ ${reason}`);
                if (settings.mvuFailurePolicy !== 'skip') {
                    return { ok: false, reason, policy: settings.mvuFailurePolicy };
                }
                onLog('策略为“宽松跳过”，继续放行。');
            }
        }

        if (settings.mvuCheckTagEnabled) {
            const matched = checkMvuTagInMessage(latestMessageText, settings.mvuTagRegex);
            if (!matched) {
                const reason = `正文未检测到预期的变量更新特征（正则：${settings.mvuTagRegex}）`;
                onLog(`⚠ ${reason}`);
                if (settings.mvuFailurePolicy !== 'skip') {
                    return { ok: false, reason, policy: settings.mvuFailurePolicy };
                }
                onLog('策略为“宽松跳过”，忽略标签缺失。');
            } else {
                onLog('MVU 正文变量标签体检通过。');
            }
        }
    }

    const cooldownSec = Math.max(0, Number(settings.floorCooldownSec) || 0);
    if (cooldownSec > 0) {
        onLog(`楼层冷却缓冲 ${cooldownSec} 秒...`);
        const endAt = Date.now() + cooldownSec * 1000;
        while (Date.now() < endAt) {
            if (isCancelled()) return { ok: false, cancelled: true, reason: '任务已取消' };
            await sleep(250);
        }
    }

    return { ok: true };
}

function waitForMvuEventOrSnapshot({
    mvu,
    eventName,
    latestMessageId,
    prevSnapshot,
    timeoutMs,
    isCancelled,
}) {
    return new Promise(resolve => {
        let done = false;
        const cleanups = [];

        const finish = (settled, via) => {
            if (done) return;
            done = true;
            for (const fn of cleanups) {
                try { fn(); } catch { /* ignore */ }
            }
            resolve({ settled, via });
        };

        const handler = () => finish(true, 'MVU原生事件');

        if (typeof window.eventOn === 'function') {
            try {
                const off = window.eventOn(eventName, handler);
                cleanups.push(() => {
                    if (typeof off === 'function') off();
                    else if (typeof window.eventRemoveListener === 'function') {
                        window.eventRemoveListener(eventName, handler);
                    }
                });
            } catch { /* ignore */ }
        }

        const ctx = getSTContext();
        if (ctx?.eventSource?.on) {
            try {
                ctx.eventSource.on(eventName, handler);
                cleanups.push(() => ctx.eventSource.removeListener?.(eventName, handler));
            } catch { /* ignore */ }
        }

        const startTime = Date.now();
        const pollTimer = setInterval(() => {
            if (isCancelled()) {
                finish(false, 'cancelled');
                return;
            }
            if (Date.now() - startTime >= 1200) {
                const curSnap = snapshotMvuData(latestMessageId);
                if (curSnap && prevSnapshot && curSnap !== prevSnapshot) {
                    finish(true, '变量快照比对');
                    return;
                }
            }
        }, 500);
        cleanups.push(() => clearInterval(pollTimer));

        const timeoutTimer = setTimeout(() => {
            const curSnap = snapshotMvuData(latestMessageId);
            if (curSnap && prevSnapshot && curSnap !== prevSnapshot) {
                finish(true, '超时前快照比对');
            } else {
                finish(false, 'timeout');
            }
        }, timeoutMs);
        cleanups.push(() => clearTimeout(timeoutTimer));
    });
}
