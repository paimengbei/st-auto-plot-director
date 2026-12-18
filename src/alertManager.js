/**
 * TauriTavern & Browser universal 5-layer strong alert manager + Wake Lock.
 * Layers:
 * 1. Web Audio API synthesized alarm + pure-JS WAV DataURI <audio> fallback
 * 2. Vibration API (Android browser / WebView when supported)
 * 3. Tauri native notification / Web Notification API (safe probe)
 * 4. High-contrast visual banner + floating pill red pulse (wired via callback)
 * 5. Document title flasher
 */

class AlertManager {
    constructor() {
        this.audioCtx = null;
        this.titleTimer = null;
        this.originalTitle = document.title || 'SillyTavern';
        this.wakeLock = null;
        this.fallbackAudioEl = null;
    }

    /**
     * Call inside a user click gesture (e.g., clicking Start) so mobile WebViews
     * and TauriTavern unlock audio playback for later background errors.
     */
    unlockAudio() {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                if (!this.audioCtx) {
                    this.audioCtx = new AudioCtx();
                }
                if (this.audioCtx.state === 'suspended') {
                    this.audioCtx.resume().catch(() => {});
                }
            }
        } catch {
            // ignore
        }
    }

    async acquireWakeLock(enabled) {
        if (!enabled) return;
        try {
            if ('wakeLock' in navigator && navigator.wakeLock?.request) {
                this.wakeLock = await navigator.wakeLock.request('screen');
                this.wakeLock.addEventListener?.('release', () => {
                    this.wakeLock = null;
                });
            }
        } catch {
            // Unsupported or denied in current WebView; safe to ignore
        }
    }

    async releaseWakeLock() {
        try {
            if (this.wakeLock) {
                await this.wakeLock.release();
                this.wakeLock = null;
            }
        } catch {
            this.wakeLock = null;
        }
    }

    /**
     * Generate a tiny valid PCM WAV Data URI for fallback playback if AudioContext fails.
     */
    _buildFallbackBeepWav(freq = 880, durationSec = 0.25) {
        const sampleRate = 8000;
        const numSamples = Math.floor(sampleRate * durationSec);
        const buffer = new ArrayBuffer(44 + numSamples);
        const view = new DataView(buffer);

        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) {
                view.setUint8(offset + i, str.charCodeAt(i));
            }
        };

        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + numSamples, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); // PCM
        view.setUint16(22, 1, true); // mono
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate, true);
        view.setUint16(32, 1, true);
        view.setUint16(34, 8, true); // 8-bit
        writeStr(36, 'data');
        view.setUint32(40, numSamples, true);

        for (let i = 0; i < numSamples; i++) {
            const env = i > numSamples - 400 ? (numSamples - i) / 400 : 1;
            const sample = 128 + Math.round(90 * env * Math.sin((2 * Math.PI * freq * i) / sampleRate));
            view.setUint8(44 + i, Math.max(0, Math.min(255, sample)));
        }

        let binary = '';
        const bytes = new Uint8Array(buffer);
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return 'data:audio/wav;base64,' + btoa(binary);
    }

    async playSound(type = 'triple_beep') {
        let playedByWebAudio = false;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                if (!this.audioCtx) {
                    this.audioCtx = new AudioCtx();
                }
                if (this.audioCtx.state === 'suspended') {
                    await this.audioCtx.resume();
                }

                const ctx = this.audioCtx;
                const now = ctx.currentTime;

                const scheduleTone = (freq, startOffset, duration, wave = 'sine', gainVal = 0.28) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = wave;
                    osc.frequency.setValueAtTime(freq, now + startOffset);
                    gain.gain.setValueAtTime(0.001, now + startOffset);
                    gain.gain.exponentialRampToValueAtTime(gainVal, now + startOffset + 0.02);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + startOffset);
                    osc.stop(now + startOffset + duration + 0.02);
                };

                if (type === 'siren') {
                    scheduleTone(780, 0.0, 0.22, 'sawtooth', 0.20);
                    scheduleTone(540, 0.24, 0.22, 'sawtooth', 0.20);
                    scheduleTone(780, 0.48, 0.22, 'sawtooth', 0.20);
                    scheduleTone(540, 0.72, 0.30, 'sawtooth', 0.20);
                } else if (type === 'chime') {
                    scheduleTone(523.25, 0.0, 0.25, 'triangle', 0.25);
                    scheduleTone(659.25, 0.20, 0.25, 'triangle', 0.25);
                    scheduleTone(783.99, 0.40, 0.35, 'triangle', 0.25);
                } else {
                    // triple_beep (default)
                    scheduleTone(880, 0.0, 0.16, 'sine', 0.30);
                    scheduleTone(880, 0.24, 0.16, 'sine', 0.30);
                    scheduleTone(1046.5, 0.48, 0.32, 'sine', 0.32);
                }
                playedByWebAudio = true;
            }
        } catch (err) {
            console.warn('[APD] Web Audio failed, trying WAV fallback:', err);
        }

        if (!playedByWebAudio) {
            try {
                if (!this.fallbackAudioEl) {
                    this.fallbackAudioEl = new Audio(this._buildFallbackBeepWav(880, 0.35));
                }
                this.fallbackAudioEl.currentTime = 0;
                await this.fallbackAudioEl.play();
            } catch (err) {
                console.warn('[APD] WAV fallback audio blocked:', err);
            }
        }
    }

    vibrate() {
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate([280, 140, 280, 140, 480]);
            }
        } catch {
            // Desktop or restricted WebView
        }
    }

    async sendSystemNotification(title, body) {
        // 1. Safe probe for Tauri v2 notification plugin if exposed on window.__TAURI__
        try {
            const tauriNotif = window.__TAURI__?.notification;
            if (tauriNotif?.sendNotification) {
                if (tauriNotif.isPermissionGranted) {
                    let granted = await tauriNotif.isPermissionGranted();
                    if (!granted && tauriNotif.requestPermission) {
                        const perm = await tauriNotif.requestPermission();
                        granted = perm === 'granted';
                    }
                    if (granted) {
                        tauriNotif.sendNotification({ title, body });
                        return true;
                    }
                } else {
                    tauriNotif.sendNotification({ title, body });
                    return true;
                }
            }
        } catch {
            // Fall through to standard Notification API
        }

        // 2. Standard browser / WebView2 Notification API
        try {
            if (typeof window !== 'undefined' && 'Notification' in window) {
                if (Notification.permission === 'granted') {
                    new Notification(title, { body });
                    return true;
                } else if (Notification.permission === 'default') {
                    const perm = await Notification.requestPermission();
                    if (perm === 'granted') {
                        new Notification(title, { body });
                        return true;
                    }
                }
            }
        } catch {
            // Blocked in WebView; silently degrade
        }
        return false;
    }

    startTitleFlash(alertText = '⚠ 自动剧情异常暂停') {
        this.stopTitleFlash();
        this.originalTitle = document.title || 'SillyTavern';
        let toggle = false;
        this.titleTimer = setInterval(() => {
            toggle = !toggle;
            document.title = toggle ? `【${alertText}】` : this.originalTitle;
        }, 900);
    }

    stopTitleFlash() {
        if (this.titleTimer) {
            clearInterval(this.titleTimer);
            this.titleTimer = null;
            if (this.originalTitle) {
                document.title = this.originalTitle;
            }
        }
    }

    async triggerStrongAlert(settings, { title, message, onShowBanner }) {
        if (settings.alertSoundEnabled) {
            await this.playSound(settings.alertSoundType);
        }
        if (settings.alertVibrateEnabled) {
            this.vibrate();
        }
        if (settings.alertNotifyEnabled) {
            this.sendSystemNotification(title, message).catch(() => {});
        }
        if (settings.alertTitleFlashEnabled) {
            this.startTitleFlash('⚠ 自动剧情异常');
        }
        if (settings.alertBannerEnabled && typeof onShowBanner === 'function') {
            onShowBanner(title, message);
        }
    }

    async triggerDoneNotice(settings, { title, message }) {
        if (settings.alertSoundEnabled) {
            await this.playSound('chime');
        }
        if (settings.alertNotifyEnabled) {
            this.sendSystemNotification(title, message).catch(() => {});
        }
    }
}

export const alertManager = new AlertManager();
