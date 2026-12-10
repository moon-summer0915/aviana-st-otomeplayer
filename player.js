/**
 * 音频播放与媒体控制核心模块
 */
import { getAudioBlob, updateTrackMeta } from './db.js';

export const PLAYBACK_RATES = [0.75, 1.0, 1.25, 1.5];
export const LOOP_MODES = ['list', 'repeat-all', 'repeat-one']; // 顺序连播 / 列表循环 / 单曲循环

class OtomeAudioPlayer {
    constructor() {
        this.audio = new Audio();
        this.audio.preload = 'metadata';

        this.currentObjectUrl = null;
        this.currentAlbum = null;
        this.currentTrack = null;
        this.playlist = [];

        this.playbackRate = 1.0;
        this.loopMode = 'list';
        this.resumeEnabled = true;

        // AB 段循环
        this.abStart = null;
        this.abEnd = null;
        this.abActive = false;

        // 睡眠定时器
        this.sleepMode = null; // null | 'minutes' | 'track-end'
        this.sleepEndAt = 0;
        this.sleepInterval = null;
        this.baseVolume = 1.0;

        this._lastSavedAt = 0;
        this._loadSeq = 0;
        this._listeners = new Set();

        this._bindAudioEvents();
        this._setupMediaSession();
    }

    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    _emit(type = 'state', payload = {}) {
        const snapshot = this.getState();
        for (const fn of this._listeners) {
            try {
                fn(type, snapshot, payload);
            } catch (err) {
                console.error('[ST-OtomePlayer] listener error:', err);
            }
        }
    }

    getState() {
        const duration = Number.isFinite(this.audio.duration) ? this.audio.duration : (this.currentTrack?.duration || 0);
        const currentTime = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
        return {
            album: this.currentAlbum,
            track: this.currentTrack,
            playlist: this.playlist,
            isPlaying: !this.audio.paused && !this.audio.ended && Boolean(this.currentTrack),
            currentTime,
            duration,
            playbackRate: this.playbackRate,
            loopMode: this.loopMode,
            abStart: this.abStart,
            abEnd: this.abEnd,
            abActive: this.abActive,
            sleepMode: this.sleepMode,
            sleepRemainingSec: this.sleepMode === 'minutes'
                ? Math.max(0, Math.ceil((this.sleepEndAt - Date.now()) / 1000))
                : null,
        };
    }

    _revokeCurrentUrl() {
        if (this.currentObjectUrl) {
            URL.revokeObjectURL(this.currentObjectUrl);
            this.currentObjectUrl = null;
        }
    }

    _bindAudioEvents() {
        this.audio.addEventListener('play', () => {
            this._updateMediaSessionPlaybackState();
            this._emit('play');
        });

        this.audio.addEventListener('pause', () => {
            this._saveResumeTime(true);
            this._updateMediaSessionPlaybackState();
            this._emit('pause');
        });

        this.audio.addEventListener('timeupdate', () => {
            const now = this.audio.currentTime;

            // AB 复读检查
            if (this.abActive && this.abStart !== null && this.abEnd !== null && now >= this.abEnd) {
                this.audio.currentTime = this.abStart;
            }

            // 「播完当前轨停止」最后 5 秒渐弱
            if (this.sleepMode === 'track-end' && Number.isFinite(this.audio.duration) && this.audio.duration > 6) {
                const remain = this.audio.duration - now;
                if (remain <= 5 && remain > 0) {
                    this._setSafeVolume(Math.max(0.02, this.baseVolume * (remain / 5)));
                }
            }

            // 节流保存断点（每 2.5 秒）
            if (Date.now() - this._lastSavedAt >= 2500) {
                this._saveResumeTime(false);
            }

            this._updateMediaSessionPosition();
            this._emit('time');
        });

        this.audio.addEventListener('loadedmetadata', () => {
            this.audio.playbackRate = this.playbackRate;
            if (this.currentTrack && Number.isFinite(this.audio.duration)) {
                const dur = this.audio.duration;
                if (Math.abs((this.currentTrack.duration || 0) - dur) > 0.5) {
                    this.currentTrack.duration = dur;
                    updateTrackMeta(this.currentTrack).catch(() => {});
                }
            }
            this._updateMediaSessionPosition();
            this._emit('loaded');
        });

        this.audio.addEventListener('ended', async () => {
            if (this.currentTrack) {
                this.currentTrack.lastTime = 0;
                updateTrackMeta(this.currentTrack).catch(() => {});
            }

            // 播完当前轨睡眠定时触发
            if (this.sleepMode === 'track-end') {
                this.cancelSleepTimer();
                this._emit('pause');
                return;
            }

            if (this.loopMode === 'repeat-one') {
                this.audio.currentTime = 0;
                this.play();
                return;
            }

            const idx = this._getCurrentIndex();
            if (idx >= 0 && idx + 1 < this.playlist.length) {
                await this.loadTrack(this.playlist[idx + 1], this.currentAlbum, this.playlist, { autoPlay: true });
            } else if (this.loopMode === 'repeat-all' && this.playlist.length > 0) {
                await this.loadTrack(this.playlist[0], this.currentAlbum, this.playlist, { autoPlay: true });
            } else {
                this._updateMediaSessionPlaybackState();
                this._emit('ended');
            }
        });

        this.audio.addEventListener('error', () => {
            this._emit('error', { message: '音频解码或加载失败，请确认格式受当前浏览器支持。' });
        });
    }

    _setSafeVolume(v) {
        try {
            this.audio.volume = Math.min(1, Math.max(0, v));
        } catch {
            // 部分移动浏览器（如 iOS Safari）不允许 JS 修改 volume
        }
    }

    async _saveResumeTime(force = false) {
        if (!this.currentTrack) return;
        const t = this.audio.currentTime;
        if (!Number.isFinite(t)) return;
        if (!force && Math.abs((this.currentTrack.lastTime || 0) - t) < 1) return;

        this._lastSavedAt = Date.now();
        this.currentTrack.lastTime = t;
        try {
            await updateTrackMeta(this.currentTrack);
        } catch (err) {
            console.warn('[ST-OtomePlayer] save resume time failed:', err);
        }
    }

    setPlaylistContext(album, tracks) {
        this.currentAlbum = album || this.currentAlbum;
        this.playlist = Array.isArray(tracks) ? [...tracks] : [];
        this._emit('playlist');
    }

    async loadTrack(track, album, playlist = null, { autoPlay = true } = {}) {
        if (!track) return;
        const seq = ++this._loadSeq;

        // 切轨前保存上一轨断点并释放旧 URL
        if (this.currentTrack && this.currentTrack.id !== track.id) {
            await this._saveResumeTime(true);
        }
        this.audio.pause();
        this._revokeCurrentUrl();
        this.clearAB(false);
        this._setSafeVolume(this.baseVolume);

        if (album) this.currentAlbum = album;
        if (Array.isArray(playlist)) this.playlist = [...playlist];
        this.currentTrack = track;

        const blob = await getAudioBlob(track.id);
        if (seq !== this._loadSeq) return; // 已被更新的切轨请求覆盖

        if (!blob) {
            this._emit('error', { message: '未找到该音频文件（若为临时直连模式，刷新后需重新导入）。' });
            this._emit('track');
            return;
        }

        const url = URL.createObjectURL(blob);
        this.currentObjectUrl = url;
        this.audio.src = url;
        this.audio.playbackRate = this.playbackRate;

        // 等待 metadata 加载以安全恢复断点
        await new Promise((resolve) => {
            const onReady = () => {
                this.audio.removeEventListener('loadedmetadata', onReady);
                this.audio.removeEventListener('error', onReady);
                resolve();
            };
            this.audio.addEventListener('loadedmetadata', onReady, { once: true });
            this.audio.addEventListener('error', onReady, { once: true });
            this.audio.load();
        });

        if (seq !== this._loadSeq) return;

        const dur = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
        if (this.resumeEnabled && track.lastTime > 1 && (dur === 0 || track.lastTime < dur - 2)) {
            try {
                this.audio.currentTime = track.lastTime;
            } catch {
                // ignore seek error before decode
            }
        }

        this._updateMediaSessionMetadata();
        this._emit('track');

        if (autoPlay) {
            await this.play();
        }
    }

    async play() {
        if (!this.currentTrack || !this.currentObjectUrl) return;
        this._setSafeVolume(this.baseVolume);
        try {
            await this.audio.play();
        } catch (err) {
            console.warn('[ST-OtomePlayer] play blocked or failed:', err);
            this._emit('error', { message: '浏览器拦截了自动播放，请点击播放按钮开始。' });
        }
    }

    pause() {
        this.audio.pause();
    }

    togglePlay() {
        if (!this.currentTrack) return;
        if (this.audio.paused) {
            this.play();
        } else {
            this.pause();
        }
    }

    seekTo(seconds) {
        if (!this.currentTrack) return;
        const dur = Number.isFinite(this.audio.duration) ? this.audio.duration : Infinity;
        const target = Math.min(dur, Math.max(0, Number(seconds) || 0));
        this.audio.currentTime = target;
        this._updateMediaSessionPosition();
        this._emit('time');
    }

    seekBy(deltaSeconds) {
        this.seekTo((this.audio.currentTime || 0) + deltaSeconds);
    }

    cyclePlaybackRate() {
        const idx = PLAYBACK_RATES.indexOf(this.playbackRate);
        const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
        this.playbackRate = next;
        this.audio.playbackRate = next;
        this._updateMediaSessionPosition();
        this._emit('state');
        return next;
    }

    cycleLoopMode() {
        const idx = LOOP_MODES.indexOf(this.loopMode);
        this.loopMode = LOOP_MODES[(idx + 1) % LOOP_MODES.length];
        this._emit('state');
        return this.loopMode;
    }

    _getCurrentIndex() {
        if (!this.currentTrack || this.playlist.length === 0) return -1;
        return this.playlist.findIndex((t) => t.id === this.currentTrack.id);
    }

    async prevTrack() {
        if (this.playlist.length === 0) return;
        if (this.audio.currentTime > 4) {
            this.seekTo(0);
            return;
        }
        const idx = this._getCurrentIndex();
        const prevIdx = idx <= 0 ? this.playlist.length - 1 : idx - 1;
        await this.loadTrack(this.playlist[prevIdx], this.currentAlbum, this.playlist, { autoPlay: true });
    }

    async nextTrack() {
        if (this.playlist.length === 0) return;
        const idx = this._getCurrentIndex();
        const nextIdx = idx < 0 || idx + 1 >= this.playlist.length ? 0 : idx + 1;
        await this.loadTrack(this.playlist[nextIdx], this.currentAlbum, this.playlist, { autoPlay: true });
    }

    /* ==================== AB 段循环 ==================== */

    setPointA() {
        if (!this.currentTrack) return;
        this.abStart = this.audio.currentTime || 0;
        if (this.abEnd !== null && this.abEnd <= this.abStart + 0.2) {
            this.abEnd = null;
            this.abActive = false;
        }
        this._emit('state');
    }

    setPointB() {
        if (!this.currentTrack) return;
        const now = this.audio.currentTime || 0;
        if (this.abStart === null) this.abStart = 0;
        if (now <= this.abStart + 0.2) {
            this._emit('error', { message: 'B 点时间必须晚于 A 点。' });
            return;
        }
        this.abEnd = now;
        this.abActive = true;
        this.audio.currentTime = this.abStart;
        this._emit('state');
    }

    clearAB(emit = true) {
        this.abStart = null;
        this.abEnd = null;
        this.abActive = false;
        if (emit) this._emit('state');
    }

    /* ==================== 睡眠定时器（含最后 5 秒渐弱） ==================== */

    setSleepTimerMinutes(minutes) {
        this.cancelSleepTimer(false);
        if (!minutes || minutes <= 0) {
            this._emit('state');
            return;
        }
        this.sleepMode = 'minutes';
        this.sleepEndAt = Date.now() + minutes * 60 * 1000;
        this.sleepInterval = setInterval(() => {
            const remainMs = this.sleepEndAt - Date.now();
            if (remainMs <= 0) {
                this.pause();
                this.cancelSleepTimer();
                return;
            }
            if (remainMs <= 5000 && !this.audio.paused) {
                this._setSafeVolume(Math.max(0.02, this.baseVolume * (remainMs / 5000)));
            }
            this._emit('sleep');
        }, 500);
        this._emit('state');
    }

    setSleepAtTrackEnd() {
        this.cancelSleepTimer(false);
        this.sleepMode = 'track-end';
        this._emit('state');
    }

    cancelSleepTimer(emit = true) {
        if (this.sleepInterval) {
            clearInterval(this.sleepInterval);
            this.sleepInterval = null;
        }
        this.sleepMode = null;
        this.sleepEndAt = 0;
        this._setSafeVolume(this.baseVolume);
        if (emit) this._emit('state');
    }

    /* ==================== 销毁与清理 ==================== */

    unloadCurrentTrack() {
        this.audio.pause();
        this._revokeCurrentUrl();
        this.audio.removeAttribute('src');
        this.audio.load();
        this.currentTrack = null;
        this.clearAB(false);
        this._emit('track');
    }

    /* ==================== Media Session API ==================== */

    _setupMediaSession() {
        if (!('mediaSession' in navigator)) return;
        const handlers = {
            play: () => this.play(),
            pause: () => this.pause(),
            previoustrack: () => this.prevTrack(),
            nexttrack: () => this.nextTrack(),
            seekbackward: (details) => this.seekBy(-(details?.seekOffset || 5)),
            seekforward: (details) => this.seekBy(details?.seekOffset || 5),
            seekto: (details) => {
                if (details && Number.isFinite(details.seekTime)) {
                    this.seekTo(details.seekTime);
                }
            },
        };
        for (const [action, handler] of Object.entries(handlers)) {
            try {
                navigator.mediaSession.setActionHandler(action, handler);
            } catch {
                // 部分手机浏览器不支持全部 action
            }
        }
    }

    _updateMediaSessionMetadata() {
        if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
        if (!this.currentTrack) return;
        const artwork = this.currentAlbum?.coverDataUrl
            ? [{ src: this.currentAlbum.coverDataUrl, sizes: '240x240', type: 'image/jpeg' }]
            : [];
        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: this.currentTrack.title || '未命名音轨',
                artist: this.currentAlbum?.name || '乙抓音声',
                album: this.currentAlbum?.name || '乙抓音声',
                artwork,
            });
        } catch {
            // ignore
        }
    }

    _updateMediaSessionPlaybackState() {
        if (!('mediaSession' in navigator)) return;
        try {
            navigator.mediaSession.playbackState = this.audio.paused ? 'paused' : 'playing';
        } catch {
            // ignore
        }
    }

    _updateMediaSessionPosition() {
        if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
        const duration = this.audio.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;
        try {
            navigator.mediaSession.setPositionState({
                duration,
                playbackRate: this.audio.playbackRate || 1,
                position: Math.min(duration, Math.max(0, this.audio.currentTime || 0)),
            });
        } catch {
            // ignore
        }
    }
}

export const player = new OtomeAudioPlayer();