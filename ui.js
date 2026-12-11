/**
 * 乙抓播放器顶层 <dialog> 界面与交互模块
 */
import {
    compressCoverImage,
    deleteAlbum,
    deleteCustomFontBlob,
    deleteTrack,
    ensureDefaultAlbum,
    generateId,
    getAllTrackCountsByAlbum,
    getTracksByAlbum,
    importTrack,
    saveAlbum,
    saveCustomFontBlob,
    saveTrackOrders,
    updateTrackMeta,
} from './db.js';
import {
    detectScriptFormat,
    exportToLrc,
    formatLrcTag,
    formatTime,
    parseScript,
    prepareTimingLines,
} from './parser.js';
import { player } from './player.js';

const KANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/;

export const THEME_PRESETS = {
    paper: {
        label: '奶杏手账',
        bgColor: '#faf7f0',
        textColor: '#1f2026',
        subColor: '#5c5549',
        accentColor: '#9a6b16',
    },
    night: {
        label: '暗夜微醺',
        bgColor: '#161722',
        textColor: '#f2f2f7',
        subColor: '#c4c4d4',
        accentColor: '#c084fc',
    },
    sakura: {
        label: '温柔樱粉',
        bgColor: '#fff5f7',
        textColor: '#3a222c',
        subColor: '#7a5263',
        accentColor: '#db2777',
    },
    salt: {
        label: '冷冽海盐',
        bgColor: '#eef5fb',
        textColor: '#1e293b',
        subColor: '#475569',
        accentColor: '#0284c7',
    },
};

const FONT_OPTIONS_JA = [
    { value: 'inherit', label: '跟随酒馆默认' },
    { value: "'Hiragino Mincho ProN', 'Yu Mincho', 'Noto Serif JP', Georgia, serif", label: '日系明朝衬线' },
    { value: "'Hiragino Kaku Gothic ProN', 'Meiryo', 'Noto Sans JP', sans-serif", label: '日系黑体无衬线' },
    { value: "'Klee One', 'YuKyokasho', 'UD Digi Kyokasho N-R', serif", label: '日系手写 / 教科书体' },
];

const FONT_OPTIONS_ZH = [
    { value: 'inherit', label: '跟随酒馆默认' },
    { value: "'Noto Serif SC', 'Songti SC', 'SimSun', Georgia, serif", label: '优雅宋体 (手账风)' },
    { value: "'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif", label: '清晰黑体 (无衬线)' },
    { value: "'KaiTi', 'STKaiti', 'LXGW WenKai', serif", label: '温柔楷体' },
    { value: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace", label: '等宽印刷体' },
];

const LOOP_LABELS = {
    list: '顺播',
    'repeat-all': '列循',
    'repeat-one': '单循',
};

const BILINGUAL_LABELS = {
    bilingual: '双语',
    zh: '仅中',
    ja: '仅日',
};

const BILINGUAL_ORDER = ['bilingual', 'zh', 'ja'];

export class OtomePlayerUI {
    constructor({ getSettings, saveSettings, onAppearanceChange }) {
        this.getSettings = getSettings;
        this.saveSettings = saveSettings;
        this.onAppearanceChange = onAppearanceChange || (() => {});

        this.dialog = null;
        this.activeTab = 'player';
        this.albums = [];
        this.trackCounts = new Map();
        this.selectedAlbumId = null;
        this.selectedAlbumTracks = [];

        this.parsedScript = { format: 'txt', timed: false, cues: [], plainLines: [] };
        this.lastActiveCueIdx = -1;
        this.manualPauseUntil = 0;
        this.isSeeking = false;

        this.timingMode = false;
        this.timingLines = [];
        this.markCursor = 0;
        this._pendingFontSlot = 'ja';

        this._buildDialog();
        this._bindPlayerEvents();
    }

    _buildDialog() {
        const dialog = document.createElement('dialog');
        dialog.id = 'st_otome_dialog';
        dialog.className = 'st-otome-dialog';

        for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
            dialog.addEventListener(evt, (e) => e.stopPropagation());
        }

        dialog.addEventListener('cancel', (e) => {
            if (!this.sheetBackdrop.classList.contains('is-hidden')) {
                e.preventDefault();
                this.closeSheet();
            }
        });

        dialog.innerHTML = `
            <div class="st-otome-shell">
                <header class="st-otome-header">
                    <button type="button" class="st-otome-icon-btn st-otome-touch-btn" data-act="minimize" title="收起至浮窗">
                        <i class="fa-solid fa-chevron-down"></i>
                    </button>
                    <div class="st-otome-header-title">
                        <div class="st-otome-track-name" data-ref="hdrTrack">未选择音轨</div>
                        <div class="st-otome-album-name" data-ref="hdrAlbum">请在媒体库导入本地音声</div>
                    </div>
                    <div class="st-otome-tabs">
                        <button type="button" class="st-otome-tab-btn st-otome-touch-btn is-active" data-tab="player">台本</button>
                        <button type="button" class="st-otome-tab-btn st-otome-touch-btn" data-tab="library">媒体库</button>
                    </div>
                    <button type="button" class="st-otome-icon-btn st-otome-touch-btn" data-act="appearance" title="外观配色与字体">
                        <i class="fa-solid fa-palette"></i>
                    </button>
                    <button type="button" class="st-otome-icon-btn st-otome-touch-btn" data-act="sleep" title="睡眠定时">
                        <i class="fa-regular fa-moon"></i>
                    </button>
                </header>

                <!-- 视图 1：播放与滚动台本 -->
                <section class="st-otome-view is-active" data-view="player">
                    <div class="st-otome-meta-bar">
                        <div class="st-otome-meta-left">
                            <img class="st-otome-mini-cover" data-ref="miniCover" alt="" style="display:none;" />
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="toggle-lang">双语</button>
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="font-down">A-</button>
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="font-up">A+</button>
                        </div>
                        <div class="st-otome-meta-controls">
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="import-script-file">导入</button>
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="paste-script">粘贴</button>
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="toggle-timing">⏱打轴</button>
                            <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="export-script">导出</button>
                        </div>
                    </div>

                    <div class="st-otome-script-stage">
                        <div class="st-otome-script-scroll" data-ref="scriptScroll"></div>
                        <button type="button" class="st-otome-resume-scroll-btn st-otome-touch-btn" data-ref="resumeScrollBtn" style="display:none;">
                            回到当前句
                        </button>
                    </div>

                    <div class="st-otome-marker-bar" data-ref="markerBar" style="display:none;">
                        <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="mark-prev">↶ 上句</button>
                        <button type="button" class="st-otome-marker-btn-main st-otome-touch-btn" data-act="mark-now">⏱ 标记当前句</button>
                        <button type="button" class="st-otome-pill-btn st-otome-touch-btn" data-act="mark-save">💾 保存/导出</button>
                    </div>

                    <div class="st-otome-controls-dock">
                        <div class="st-otome-progress-row">
                            <span class="st-otome-time" data-ref="curTime">00:00</span>
                            <input type="range" class="st-otome-range" data-ref="seekBar" min="0" max="100" step="0.1" value="0" />
                            <span class="st-otome-time" data-ref="durTime">00:00</span>
                        </div>

                        <div class="st-otome-subcontrols">
                            <div class="st-otome-chip-group">
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="set-a">设A</button>
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="set-b">设B</button>
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="clear-ab">清AB</button>
                            </div>
                            <div class="st-otome-chip-group">
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="rate">1.0x</button>
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="loop">顺播</button>
                            </div>
                        </div>

                        <div class="st-otome-transport">
                            <button type="button" class="st-otome-trans-btn st-otome-touch-btn" data-act="seek-back">↺ -5s</button>
                            <button type="button" class="st-otome-trans-btn st-otome-touch-btn" data-act="prev"><i class="fa-solid fa-backward-step"></i></button>
                            <button type="button" class="st-otome-play-btn st-otome-touch-btn" data-act="play-toggle"><i class="fa-solid fa-play"></i></button>
                            <button type="button" class="st-otome-trans-btn st-otome-touch-btn" data-act="next"><i class="fa-solid fa-forward-step"></i></button>
                            <button type="button" class="st-otome-trans-btn st-otome-touch-btn" data-act="seek-fwd">+5s ↻</button>
                        </div>
                    </div>
                </section>

                <!-- 视图 2：本地媒体库 -->
                <section class="st-otome-view" data-view="library">
                    <div class="st-otome-library-scroll">
                        <div class="st-otome-section-head">
                            <span class="st-otome-section-title">💿 专辑 / 碟片</span>
                            <div class="st-otome-chip-group">
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="album-new">+ 新建专辑</button>
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="album-edit">编辑</button>
                                <button type="button" class="st-otome-chip-btn st-otome-touch-btn" data-act="album-del">删除</button>
                            </div>
                        </div>

                        <div class="st-otome-album-strip" data-ref="albumStrip"></div>

                        <div class="st-otome-import-bar">
                            <button type="button" class="st-otome-import-btn st-otome-btn-idb st-otome-touch-btn" data-act="import-audio-idb">
                                <span>📥 导入并存库</span>
                                <small>写入 IndexedDB 离线常驻</small>
                            </button>
                            <button type="button" class="st-otome-import-btn st-otome-btn-temp st-otome-touch-btn" data-act="import-audio-temp">
                                <span>⚡ 临时直连播放</span>
                                <small>不占存储 · 适合超大无损</small>
                            </button>
                        </div>

                        <div class="st-otome-section-head">
                            <span class="st-otome-section-title" data-ref="trackSectionTitle">🎵 音轨列表</span>
                        </div>

                        <div class="st-otome-track-list" data-ref="trackList"></div>
                    </div>
                </section>

                <!-- 内嵌底部 Sheet -->
                <div class="st-otome-sheet-backdrop is-hidden" data-ref="sheetBackdrop">
                    <div class="st-otome-sheet" data-ref="sheetBody"></div>
                </div>

                <!-- 隐藏文件选择器（移除音频/台本 accept 限制，确保 iOS 文件选择器不灰掉 .lrc/.srt/.flac） -->
                <input type="file" data-ref="audioInputIdb" multiple style="display:none;" />
                <input type="file" data-ref="audioInputTemp" multiple style="display:none;" />
                <input type="file" data-ref="scriptInput" style="display:none;" />
                <input type="file" data-ref="coverInput" accept="image/*" style="display:none;" />
                <input type="file" data-ref="fontInput" style="display:none;" />
            </div>
        `;

        document.body.appendChild(dialog);
        this.dialog = dialog;

        const q = (sel) => dialog.querySelector(sel);
        this.refs = {
            hdrTrack: q('[data-ref="hdrTrack"]'),
            hdrAlbum: q('[data-ref="hdrAlbum"]'),
            miniCover: q('[data-ref="miniCover"]'),
            scriptScroll: q('[data-ref="scriptScroll"]'),
            resumeScrollBtn: q('[data-ref="resumeScrollBtn"]'),
            markerBar: q('[data-ref="markerBar"]'),
            curTime: q('[data-ref="curTime"]'),
            durTime: q('[data-ref="durTime"]'),
            seekBar: q('[data-ref="seekBar"]'),
            albumStrip: q('[data-ref="albumStrip"]'),
            trackSectionTitle: q('[data-ref="trackSectionTitle"]'),
            trackList: q('[data-ref="trackList"]'),
            sheetBackdrop: q('[data-ref="sheetBackdrop"]'),
            sheetBody: q('[data-ref="sheetBody"]'),
            audioInputIdb: q('[data-ref="audioInputIdb"]'),
            audioInputTemp: q('[data-ref="audioInputTemp"]'),
            scriptInput: q('[data-ref="scriptInput"]'),
            coverInput: q('[data-ref="coverInput"]'),
            fontInput: q('[data-ref="fontInput"]'),
            btnLang: q('[data-act="toggle-lang"]'),
            btnTiming: q('[data-act="toggle-timing"]'),
            btnSleep: q('[data-act="sleep"]'),
            btnSetA: q('[data-act="set-a"]'),
            btnSetB: q('[data-act="set-b"]'),
            btnClearAB: q('[data-act="clear-ab"]'),
            btnRate: q('[data-act="rate"]'),
            btnLoop: q('[data-act="loop"]'),
            btnPlay: q('[data-act="play-toggle"]'),
        };
        this.sheetBackdrop = this.refs.sheetBackdrop;
        this._pendingScriptTrackId = null;

        this._bindUIEvents();
    }

    _bindUIEvents() {
        this.dialog.querySelectorAll('[data-tab]').forEach((btn) => {
            btn.addEventListener('click', () => this.switchTab(btn.dataset.tab));
        });

        this.dialog.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-act]');
            if (!btn) return;
            this._handleAction(btn.dataset.act, btn);
        });

        this.sheetBackdrop.addEventListener('click', (e) => {
            if (e.target === this.sheetBackdrop) this.closeSheet();
        });

        const pauseAutoScroll = () => {
            if (!this.parsedScript.timed || this.timingMode) return;
            this.manualPauseUntil = Date.now() + 4500;
            this.refs.resumeScrollBtn.style.display = 'inline-flex';
        };
        this.refs.scriptScroll.addEventListener('touchstart', pauseAutoScroll, { passive: true });
        this.refs.scriptScroll.addEventListener('wheel', pauseAutoScroll, { passive: true });
        this.refs.resumeScrollBtn.addEventListener('click', () => {
            this.manualPauseUntil = 0;
            this.refs.resumeScrollBtn.style.display = 'none';
            this._scrollToCueIndex(this.lastActiveCueIdx, true);
        });

        const sb = this.refs.seekBar;
        const startSeek = () => { this.isSeeking = true; };
        const endSeek = () => {
            if (!this.isSeeking) return;
            this.isSeeking = false;
            player.seekTo(Number(sb.value));
        };
        sb.addEventListener('pointerdown', startSeek);
        sb.addEventListener('touchstart', startSeek, { passive: true });
        sb.addEventListener('input', () => {
            this.refs.curTime.textContent = formatTime(Number(sb.value));
        });
        sb.addEventListener('change', endSeek);
        sb.addEventListener('pointerup', endSeek);
        sb.addEventListener('touchend', endSeek);

        this.refs.audioInputIdb.addEventListener('change', async (e) => {
            await this._handleImportAudioFiles(e.target.files, 'idb');
            e.target.value = '';
        });
        this.refs.audioInputTemp.addEventListener('change', async (e) => {
            await this._handleImportAudioFiles(e.target.files, 'temp');
            e.target.value = '';
        });

        this.refs.scriptInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            const raw = await file.text();
            const fmt = detectScriptFormat(file.name, raw);
            await this._applyScriptToTargetTrack(raw, fmt);
        });

        this.refs.fontInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (!/\.(ttf|otf|woff2?|ttc)$/i.test(file.name)) {
                this.showToastSheet('格式提示', '请选择 .ttf / .otf / .woff / .woff2 字体文件。');
                return;
            }
            const slot = this._pendingFontSlot === 'zh' ? 'zh' : 'ja';
            const fontId = generateId('fnt');
            const displayName = file.name.replace(/\.[^.]+$/, '') || file.name;
            try {
                await saveCustomFontBlob(file, fontId);
                const list = this._getSavedFonts();
                list.push({
                    id: fontId,
                    name: displayName,
                    type: 'local',
                    fileName: file.name,
                });
                this._setFontSelection(slot, `saved:${fontId}`);
                this.saveSettings();
                await this.onAppearanceChange();
                this._openAppearanceSheet();
            } catch (err) {
                this.showToastSheet('导入失败', err?.message || '字体文件保存失败。');
            }
        });
    }

    _getSavedFonts() {
        const s = this.getSettings();
        if (!Array.isArray(s.savedFonts)) s.savedFonts = [];
        return s.savedFonts;
    }

    _getFontSelection(slot) {
        const s = this.getSettings();
        if (!s.customStyle) s.customStyle = {};
        const key = slot === 'zh' ? 'fontZh' : 'fontJa';
        const raw = s.customStyle[key];
        if (typeof raw === 'string') {
            if (raw.startsWith('saved:')) {
                const fid = raw.slice(6);
                if (this._getSavedFonts().some((f) => f.id === fid)) return raw;
                return 'preset:inherit';
            }
            if (raw.startsWith('preset:')) return raw;
        }
        if (raw && typeof raw === 'object') {
            return `preset:${raw.preset || 'inherit'}`;
        }
        return 'preset:inherit';
    }

    _setFontSelection(slot, val) {
        const s = this.getSettings();
        if (!s.customStyle) s.customStyle = {};
        const key = slot === 'zh' ? 'fontZh' : 'fontJa';
        s.customStyle[key] = val;
    }

    _bindPlayerEvents() {
        player.subscribe((type, state, payload) => {
            if (type === 'error' && payload?.message) {
                this.showToastSheet('提示', payload.message);
            }
            if (type === 'track' || type === 'loaded') {
                this.timingMode = false;
                this._loadCurrentTrackScript();
            }
            this._syncPlayerControls(state);
            if (type === 'time' || type === 'track' || type === 'loaded') {
                this._syncActiveLyric(state.currentTime);
            }
            if (type === 'track' && this.activeTab === 'library') {
                this.renderTracks();
            }
        });
    }

    async open(initialTab = null) {
        await this.refreshLibrary();
        this._applyFontSize();
        this._syncLangButton();
        this._syncPlayerControls(player.getState());
        this.onAppearanceChange();
        if (initialTab) this.switchTab(initialTab);
        if (!this.dialog.open) {
            this.dialog.showModal();
        }
    }

    openAppearance() {
        this._openAppearanceSheet();
    }

    close() {
        this.closeSheet();
        if (this.dialog.open) {
            this.dialog.close();
        }
    }

    switchTab(tab) {
        this.activeTab = tab;
        this.dialog.querySelectorAll('[data-tab]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.tab === tab);
        });
        this.dialog.querySelectorAll('[data-view]').forEach((v) => {
            v.classList.toggle('is-active', v.dataset.view === tab);
        });
        if (tab === 'library') {
            this.refreshLibrary();
        }
    }

    async _handleAction(act) {
        switch (act) {
            case 'minimize':
                this.close();
                break;
            case 'appearance':
                this._openAppearanceSheet();
                break;
            case 'sleep':
                this._openSleepSheet();
                break;
            case 'toggle-lang': {
                const s = this.getSettings();
                const idx = BILINGUAL_ORDER.indexOf(s.bilingualMode || 'bilingual');
                s.bilingualMode = BILINGUAL_ORDER[(idx + 1) % BILINGUAL_ORDER.length];
                this.saveSettings();
                this._syncLangButton();
                this.renderScript();
                this.onAppearanceChange();
                break;
            }
            case 'font-down':
                this._changeFontSize(-1);
                break;
            case 'font-up':
                this._changeFontSize(1);
                break;
            case 'import-script-file':
                if (!player.currentTrack) {
                    this.showToastSheet('提示', '请先选择并播放一条音轨，再为其导入台本。');
                    return;
                }
                this._pendingScriptTrackId = player.currentTrack.id;
                this.refs.scriptInput.click();
                break;
            case 'paste-script':
                if (!player.currentTrack) {
                    this.showToastSheet('提示', '请先选择一条音轨，再粘贴台本内容。');
                    return;
                }
                this._openPasteScriptSheet(player.currentTrack);
                break;
            case 'toggle-timing':
                this._toggleTimingMode();
                break;
            case 'export-script':
                this._exportCurrentScript();
                break;
            case 'mark-now':
                this._markCurrentLine();
                break;
            case 'mark-prev':
                if (this.markCursor > 0) {
                    this.markCursor--;
                    this.renderScript();
                }
                break;
            case 'mark-save':
                await this._saveTimingAsLrc();
                break;
            case 'play-toggle':
                player.togglePlay();
                break;
            case 'prev':
                player.prevTrack();
                break;
            case 'next':
                player.nextTrack();
                break;
            case 'seek-back':
                player.seekBy(-5);
                break;
            case 'seek-fwd':
                player.seekBy(5);
                break;
            case 'set-a':
                player.setPointA();
                break;
            case 'set-b':
                player.setPointB();
                break;
            case 'clear-ab':
                player.clearAB();
                break;
            case 'rate':
                player.cyclePlaybackRate();
                break;
            case 'loop':
                player.cycleLoopMode();
                break;
            case 'album-new':
                this._openAlbumSheet(null);
                break;
            case 'album-edit': {
                const album = this.albums.find((a) => a.id === this.selectedAlbumId);
                if (album) this._openAlbumSheet(album);
                break;
            }
            case 'album-del':
                this._confirmDeleteSelectedAlbum();
                break;
            case 'import-audio-idb':
                this.refs.audioInputIdb.click();
                break;
            case 'import-audio-temp':
                this.refs.audioInputTemp.click();
                break;
        }
    }

    /* ==================== 媒体库渲染与管理 ==================== */

    async refreshLibrary() {
        this.albums = await ensureDefaultAlbum();
        this.trackCounts = await getAllTrackCountsByAlbum();
        if (!this.selectedAlbumId || !this.albums.some((a) => a.id === this.selectedAlbumId)) {
            this.selectedAlbumId = player.currentAlbum?.id && this.albums.some((a) => a.id === player.currentAlbum.id)
                ? player.currentAlbum.id
                : this.albums[0].id;
        }
        this.selectedAlbumTracks = await getTracksByAlbum(this.selectedAlbumId);
        if (player.currentAlbum?.id === this.selectedAlbumId) {
            player.setPlaylistContext(this._getSelectedAlbum(), this.selectedAlbumTracks);
        }
        this.renderAlbums();
        this.renderTracks();
    }

    _getSelectedAlbum() {
        return this.albums.find((a) => a.id === this.selectedAlbumId) || this.albums[0];
    }

    renderAlbums() {
        const strip = this.refs.albumStrip;
        strip.innerHTML = '';
        for (const album of this.albums) {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = `st-otome-album-card st-otome-touch-btn ${album.id === this.selectedAlbumId ? 'is-selected' : ''}`;

            if (album.coverDataUrl) {
                const img = document.createElement('img');
                img.className = 'st-otome-album-cover';
                img.src = album.coverDataUrl;
                img.alt = '';
                card.appendChild(img);
            } else {
                const placeholder = document.createElement('div');
                placeholder.className = 'st-otome-album-cover';
                placeholder.textContent = '💿';
                card.appendChild(placeholder);
            }

            const title = document.createElement('div');
            title.className = 'st-otome-album-title';
            title.textContent = album.name;
            card.appendChild(title);

            const count = document.createElement('div');
            count.className = 'st-otome-album-count';
            count.textContent = `${this.trackCounts.get(album.id) || 0} 轨`;
            card.appendChild(count);

            card.addEventListener('click', async () => {
                this.selectedAlbumId = album.id;
                await this.refreshLibrary();
            });
            strip.appendChild(card);
        }
    }

    renderTracks() {
        const album = this._getSelectedAlbum();
        this.refs.trackSectionTitle.textContent = `🎵 ${album ? album.name : '音轨列表'} (${this.selectedAlbumTracks.length})`;

        const listEl = this.refs.trackList;
        listEl.innerHTML = '';

        if (this.selectedAlbumTracks.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'text-align:center;opacity:0.7;padding:28px 12px;';
            empty.textContent = '当前碟片暂无音轨，请点击上方按钮导入本地音频。';
            listEl.appendChild(empty);
            return;
        }

        const playingId = player.currentTrack?.id;
        this.selectedAlbumTracks.forEach((track, idx) => {
            const row = document.createElement('div');
            row.className = `st-otome-track-item ${track.id === playingId ? 'is-playing' : ''}`;

            const main = document.createElement('div');
            main.className = 'st-otome-track-main st-otome-touch-btn';

            const title = document.createElement('div');
            title.className = 'st-otome-track-title';
            title.textContent = `${idx + 1}. ${track.title}`;
            main.appendChild(title);

            const meta = document.createElement('div');
            meta.className = 'st-otome-track-meta';

            const modeBadge = document.createElement('span');
            modeBadge.className = `st-otome-badge ${track.storageMode === 'temp' ? 'st-otome-badge-temp' : ''}`;
            modeBadge.textContent = track.storageMode === 'temp' ? '临时直连' : '已存库';
            meta.appendChild(modeBadge);

            if (track.scriptRaw && track.scriptRaw.trim()) {
                const sBadge = document.createElement('span');
                sBadge.className = 'st-otome-badge st-otome-badge-script';
                sBadge.textContent = track.scriptFormat === 'range-txt'
                    ? '时间段TXT'
                    : (track.scriptFormat || 'txt').toUpperCase();
                meta.appendChild(sBadge);
            }

            if (track.lastTime > 1) {
                const rBadge = document.createElement('span');
                rBadge.className = 'st-otome-badge';
                rBadge.textContent = `续播 ${formatTime(track.lastTime)}`;
                meta.appendChild(rBadge);
            }

            if (track.duration > 0) {
                const durSpan = document.createElement('span');
                durSpan.textContent = formatTime(track.duration);
                meta.appendChild(durSpan);
            }

            main.appendChild(meta);
            main.addEventListener('click', async () => {
                await player.loadTrack(track, album, this.selectedAlbumTracks, { autoPlay: true });
                this.switchTab('player');
            });

            const actions = document.createElement('div');
            actions.className = 'st-otome-track-actions';

            const makeBtn = (html, titleAttr, onClick) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'st-otome-mini-btn st-otome-touch-btn';
                b.innerHTML = html;
                b.title = titleAttr;
                b.addEventListener('click', (e) => {
                    e.stopPropagation();
                    onClick();
                });
                return b;
            };

            actions.appendChild(makeBtn('<i class="fa-solid fa-file-lines"></i>', '绑定台本', () => {
                this._pendingScriptTrackId = track.id;
                this.refs.scriptInput.click();
            }));

            if (idx > 0) {
                actions.appendChild(makeBtn('↑', '上移', () => this._moveTrack(idx, -1)));
            }
            if (idx < this.selectedAlbumTracks.length - 1) {
                actions.appendChild(makeBtn('↓', '下移', () => this._moveTrack(idx, 1)));
            }
            actions.appendChild(makeBtn('<i class="fa-solid fa-trash"></i>', '删除音轨', async () => {
                if (player.currentTrack?.id === track.id) {
                    player.unloadCurrentTrack();
                }
                await deleteTrack(track);
                await this.refreshLibrary();
            }));

            row.appendChild(main);
            row.appendChild(actions);
            listEl.appendChild(row);
        });
    }

    async _moveTrack(idx, delta) {
        const target = idx + delta;
        if (target < 0 || target >= this.selectedAlbumTracks.length) return;
        const arr = [...this.selectedAlbumTracks];
        [arr[idx], arr[target]] = [arr[target], arr[idx]];
        await saveTrackOrders(arr);
        await this.refreshLibrary();
    }

    async _handleImportAudioFiles(fileList, mode) {
        const files = Array.from(fileList || []).sort((a, b) =>
            a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
        );
        if (files.length === 0) return;

        const baseOrder = this.selectedAlbumTracks.length;
        let firstImported = null;
        for (let i = 0; i < files.length; i++) {
            const trk = await importTrack({
                albumId: this.selectedAlbumId,
                file: files[i],
                sortOrder: baseOrder + i,
                mode,
            });
            if (!firstImported) firstImported = trk;
        }

        await this.refreshLibrary();
        if (!player.currentTrack && firstImported) {
            await player.loadTrack(firstImported, this._getSelectedAlbum(), this.selectedAlbumTracks, { autoPlay: false });
        }
    }

    /* ==================== 台本展示、打轴与导出 ==================== */

    _loadCurrentTrackScript() {
        const track = player.currentTrack;
        this.lastActiveCueIdx = -1;
        this.manualPauseUntil = 0;
        this.refs.resumeScrollBtn.style.display = 'none';
        this.refs.markerBar.style.display = 'none';
        this.refs.btnTiming.classList.remove('is-active');

        if (!track || !track.scriptRaw) {
            this.parsedScript = { format: 'txt', timed: false, cues: [], plainLines: [] };
        } else {
            this.parsedScript = parseScript(track.scriptRaw, track.scriptFormat);
        }
        this.renderScript();
    }

    renderScript() {
        const box = this.refs.scriptScroll;
        box.innerHTML = '';

        if (!player.currentTrack) {
            box.appendChild(this._buildEmptyStage('尚未加载音轨', '前往「媒体库」导入并点击音轨开始聆听。', false));
            return;
        }

        if (this.timingMode) {
            this._renderTimingStage(box);
            return;
        }

        const { timed, cues, plainLines } = this.parsedScript;
        if (!timed && plainLines.length === 0) {
            box.appendChild(this._buildEmptyStage('当前音轨还没有台本', '支持导入 .lrc / .srt / .vtt / .txt（含 时间起~时间止 格式）或直接粘贴。', true));
            return;
        }

        const langMode = this.getSettings().bilingualMode || 'bilingual';

        if (timed) {
            cues.forEach((cue, idx) => {
                const lineEl = document.createElement('div');
                lineEl.className = 'st-otome-lyric-line st-otome-touch-btn';
                lineEl.dataset.cueIdx = String(idx);

                const mainEl = document.createElement('div');
                mainEl.className = 'st-otome-lyric-main';

                const timeTag = document.createElement('span');
                timeTag.className = 'st-otome-lyric-time';
                timeTag.textContent = formatTime(cue.time);
                mainEl.appendChild(timeTag);

                const textSpan = document.createElement('span');
                if (cue.isBilingual) {
                    const isZhOnly = langMode === 'zh';
                    textSpan.className = isZhOnly ? 'st-otome-lang-zh' : 'st-otome-lang-ja';
                    textSpan.textContent = isZhOnly ? cue.zh : cue.ja;
                } else {
                    textSpan.className = KANA_REGEX.test(cue.primary) ? 'st-otome-lang-ja' : 'st-otome-lang-zh';
                    textSpan.textContent = cue.primary;
                }
                mainEl.appendChild(textSpan);
                lineEl.appendChild(mainEl);

                if (cue.isBilingual && langMode === 'bilingual' && cue.zh) {
                    const subEl = document.createElement('div');
                    subEl.className = 'st-otome-lyric-sub st-otome-lang-zh';
                    subEl.textContent = cue.zh;
                    lineEl.appendChild(subEl);
                }

                lineEl.addEventListener('click', async () => {
                    this.manualPauseUntil = 0;
                    this.refs.resumeScrollBtn.style.display = 'none';
                    player.seekTo(cue.time);
                    if (player.audio.paused) {
                        await player.play();
                    }
                });

                box.appendChild(lineEl);
            });
            this._syncActiveLyric(player.audio.currentTime || 0, true);
        } else {
            const joined = plainLines.join('\n\n');
            const txtBlock = document.createElement('div');
            txtBlock.className = `st-otome-txt-block ${KANA_REGEX.test(joined) ? 'st-otome-lang-ja' : 'st-otome-lang-zh'}`;
            txtBlock.textContent = joined;
            box.appendChild(txtBlock);
        }
    }

    _buildEmptyStage(title, desc, showImportButtons) {
        const wrap = document.createElement('div');
        wrap.className = 'st-otome-script-empty';

        const h = document.createElement('div');
        h.style.fontWeight = '700';
        h.textContent = title;
        wrap.appendChild(h);

        const p = document.createElement('div');
        p.style.fontSize = '13px';
        p.textContent = desc;
        wrap.appendChild(p);

        const actRow = document.createElement('div');
        actRow.className = 'st-otome-script-empty-actions';

        if (showImportButtons) {
            const b1 = document.createElement('button');
            b1.type = 'button';
            b1.className = 'st-otome-pill-btn st-otome-touch-btn is-active';
            b1.textContent = '导入台本文件';
            b1.addEventListener('click', () => this._handleAction('import-script-file'));

            const b2 = document.createElement('button');
            b2.type = 'button';
            b2.className = 'st-otome-pill-btn st-otome-touch-btn';
            b2.textContent = '直接粘贴文本';
            b2.addEventListener('click', () => this._handleAction('paste-script'));

            actRow.appendChild(b1);
            actRow.appendChild(b2);
        } else {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'st-otome-pill-btn st-otome-touch-btn is-active';
            b.textContent = '打开媒体库';
            b.addEventListener('click', () => this.switchTab('library'));
            actRow.appendChild(b);
        }

        wrap.appendChild(actRow);
        return wrap;
    }

    _syncActiveLyric(currentTime, forceCenter = false) {
        if (!this.parsedScript.timed || this.timingMode) return;
        const cues = this.parsedScript.cues;
        if (cues.length === 0) return;

        let idx = -1;
        for (let i = 0; i < cues.length; i++) {
            if (currentTime >= cues[i].time - 0.12) {
                idx = i;
            } else {
                break;
            }
        }

        if (!forceCenter && idx === this.lastActiveCueIdx) return;
        this.lastActiveCueIdx = idx;

        const children = this.refs.scriptScroll.querySelectorAll('.st-otome-lyric-line');
        children.forEach((el, i) => {
            el.classList.toggle('is-active', i === idx);
            el.classList.toggle('is-passed', idx >= 0 && i < idx);
        });

        if (idx >= 0 && (forceCenter || Date.now() > this.manualPauseUntil)) {
            this.refs.resumeScrollBtn.style.display = 'none';
            this._scrollToCueIndex(idx, !forceCenter);
        }
    }

    _scrollToCueIndex(idx, smooth = true) {
        if (idx < 0) return;
        const scrollEl = this.refs.scriptScroll;
        const target = scrollEl.children[idx];
        if (!target) return;
        const top = target.offsetTop - scrollEl.clientHeight * 0.42 + target.offsetHeight * 0.5;
        scrollEl.scrollTo({
            top: Math.max(0, top),
            behavior: smooth ? 'smooth' : 'auto',
        });
    }

    /* ==================== 边听边打轴与导出 ==================== */

    _toggleTimingMode() {
        if (!player.currentTrack) {
            this.showToastSheet('提示', '请先选择一条音轨再使用打轴模式。');
            return;
        }
        if (this.timingMode) {
            this.timingMode = false;
            this.refs.markerBar.style.display = 'none';
            this.refs.btnTiming.classList.remove('is-active');
            this.renderScript();
            return;
        }

        const raw = player.currentTrack.scriptRaw || '';
        const lines = prepareTimingLines(raw);
        if (lines.length === 0) {
            this.showToastSheet('提示', '当前音轨暂无文本行，请先点击「粘贴」或「导入」输入纯文本。');
            return;
        }

        this.timingLines = lines;
        this.markCursor = 0;
        this.timingMode = true;
        this.refs.markerBar.style.display = 'flex';
        this.refs.btnTiming.classList.add('is-active');
        this.refs.resumeScrollBtn.style.display = 'none';
        this.renderScript();
    }

    _renderTimingStage(box) {
        this.timingLines.forEach((item, idx) => {
            const lineEl = document.createElement('div');
            lineEl.className = `st-otome-lyric-line st-otome-touch-btn ${idx === this.markCursor ? 'is-mark-target' : ''}`;

            const main = document.createElement('div');
            main.className = 'st-otome-lyric-main';

            const tag = document.createElement('span');
            tag.className = 'st-otome-lyric-time';
            tag.textContent = Number.isFinite(item.time) ? formatLrcTag(item.time) : '[待标记]';
            main.appendChild(tag);

            const txt = document.createElement('span');
            txt.className = KANA_REGEX.test(item.raw) ? 'st-otome-lang-ja' : 'st-otome-lang-zh';
            txt.textContent = item.raw;
            main.appendChild(txt);
            lineEl.appendChild(main);

            lineEl.addEventListener('click', () => {
                this.markCursor = idx;
                this.renderScript();
            });
            box.appendChild(lineEl);
        });

        const targetEl = box.children[this.markCursor];
        if (targetEl) {
            const top = targetEl.offsetTop - box.clientHeight * 0.35;
            box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        }
    }

    _markCurrentLine() {
        if (!this.timingMode || this.timingLines.length === 0) return;
        const idx = Math.min(this.markCursor, this.timingLines.length - 1);
        this.timingLines[idx].time = player.audio.currentTime || 0;
        if (idx + 1 < this.timingLines.length) {
            this.markCursor = idx + 1;
        }
        this.renderScript();
    }

    async _saveTimingAsLrc() {
        const track = player.currentTrack;
        if (!track) return;
        const lrc = exportToLrc(this.timingLines);
        if (!lrc) {
            this.showToastSheet('提示', '请至少标记一句台词后再保存。');
            return;
        }
        track.scriptRaw = lrc;
        track.scriptFormat = 'lrc';
        await updateTrackMeta(track);
        this.timingMode = false;
        this._loadCurrentTrackScript();
        this._openExportSheet({
            title: '💾 已保存至本地库，可继续导出：',
            content: lrc,
            fileName: `${track.title || 'script'}.lrc`,
        });
    }

    _exportCurrentScript() {
        const track = player.currentTrack;
        if (!track) {
            this.showToastSheet('提示', '请先选择一条音轨。');
            return;
        }
        if (this.timingMode) {
            const draftLrc = exportToLrc(this.timingLines);
            if (!draftLrc) {
                this.showToastSheet('提示', '当前还未标记任何时间轴，请先标记几句台词。');
                return;
            }
            this._openExportSheet({
                title: '导出当前打轴草稿 (.lrc)',
                content: draftLrc,
                fileName: `${track.title || 'script'}.lrc`,
            });
            return;
        }

        if (this.parsedScript.timed && this.parsedScript.cues.length > 0) {
            const lrc = exportToLrc(this.parsedScript.cues);
            this._openExportSheet({
                title: '导出标准时间轴台本 (.lrc)',
                content: lrc,
                fileName: `${track.title || 'script'}.lrc`,
            });
            return;
        }

        if (track.scriptRaw && track.scriptRaw.trim()) {
            this._openExportSheet({
                title: '导出纯文本台本 (.txt)',
                content: track.scriptRaw,
                fileName: `${track.title || 'script'}.txt`,
            });
            return;
        }

        this.showToastSheet('提示', '当前音轨暂无台本可导出。');
    }

    _openExportSheet({ title, content, fileName }) {
        const safeName = fileName.replace(/[\\/:*?"<>|]/g, '_');
        this.openSheet((body) => {
            const t = document.createElement('div');
            t.className = 'st-otome-sheet-title';
            t.textContent = title;

            const ta = document.createElement('textarea');
            ta.className = 'st-otome-textarea';
            ta.readOnly = true;
            ta.value = content;

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';

            const dlBtn = document.createElement('button');
            dlBtn.type = 'button';
            dlBtn.className = 'is-primary st-otome-touch-btn';
            dlBtn.textContent = '📥 下载文件';
            dlBtn.addEventListener('click', () => {
                const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = safeName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 2500);
            });

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'st-otome-touch-btn';
            copyBtn.textContent = '📋 复制文本';
            copyBtn.addEventListener('click', async () => {
                let copied = false;
                try {
                    await navigator.clipboard?.writeText(content);
                    copied = true;
                } catch {
                    ta.select();
                    copied = document.execCommand?.('copy') || false;
                }
                copyBtn.textContent = copied ? '✓ 已复制' : '请手动长按复制';
                setTimeout(() => { copyBtn.textContent = '📋 复制文本'; }, 1800);
            });

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'st-otome-touch-btn';
            closeBtn.textContent = '关闭';
            closeBtn.addEventListener('click', () => this.closeSheet());

            acts.append(dlBtn, copyBtn, closeBtn);
            body.append(t, ta, acts);
        });
    }

    async _applyScriptToTargetTrack(raw, format) {
        const targetId = this._pendingScriptTrackId || player.currentTrack?.id;
        if (!targetId) return;

        let target = player.currentTrack?.id === targetId ? player.currentTrack : null;
        if (!target) {
            target = this.selectedAlbumTracks.find((t) => t.id === targetId);
        }
        if (!target) return;

        target.scriptRaw = raw;
        target.scriptFormat = format;
        await updateTrackMeta(target);

        if (player.currentTrack?.id === target.id) {
            this._loadCurrentTrackScript();
        }
        if (this.activeTab === 'library') {
            this.renderTracks();
        }
    }

    /* ==================== 控件同步与设置 ==================== */

    _syncPlayerControls(state) {
        const { track, album, isPlaying, currentTime, duration, playbackRate, loopMode, abStart, abEnd, abActive, sleepMode, sleepRemainingSec } = state;

        this.refs.hdrTrack.textContent = track ? track.title : '未选择音轨';
        this.refs.hdrAlbum.textContent = album ? album.name : '请在媒体库导入本地音声';

        if (album?.coverDataUrl) {
            this.refs.miniCover.src = album.coverDataUrl;
            this.refs.miniCover.style.display = 'block';
        } else {
            this.refs.miniCover.style.display = 'none';
        }

        this.refs.btnPlay.innerHTML = isPlaying
            ? '<i class="fa-solid fa-pause"></i>'
            : '<i class="fa-solid fa-play"></i>';

        if (!this.isSeeking) {
            this.refs.seekBar.max = duration > 0 ? duration : 100;
            this.refs.seekBar.value = Math.min(duration || 0, currentTime || 0);
            this.refs.curTime.textContent = formatTime(currentTime);
        }
        this.refs.durTime.textContent = formatTime(duration);

        this.refs.btnRate.textContent = `${playbackRate}x`;
        this.refs.btnLoop.textContent = LOOP_LABELS[loopMode] || '顺播';

        this.refs.btnSetA.textContent = abStart !== null ? `A ${formatTime(abStart)}` : '设A';
        this.refs.btnSetA.classList.toggle('is-active', abStart !== null);
        this.refs.btnSetB.textContent = abEnd !== null ? `B ${formatTime(abEnd)}` : '设B';
        this.refs.btnSetB.classList.toggle('is-active', abActive);
        this.refs.btnClearAB.classList.toggle('is-active', abStart !== null || abEnd !== null);

        this.refs.btnSleep.classList.toggle('is-active', Boolean(sleepMode));
        if (sleepMode === 'minutes' && sleepRemainingSec !== null) {
            this.refs.btnSleep.title = `睡眠定时剩余 ${formatTime(sleepRemainingSec)}`;
        } else if (sleepMode === 'track-end') {
            this.refs.btnSleep.title = '播完当前音轨后停止';
        } else {
            this.refs.btnSleep.title = '睡眠定时';
        }
    }

    _syncLangButton() {
        const mode = this.getSettings().bilingualMode || 'bilingual';
        this.refs.btnLang.textContent = BILINGUAL_LABELS[mode] || '双语';
    }

    _applyFontSize() {
        const size = this.getSettings().fontSize || 16;
        this.refs.scriptScroll.style.setProperty('--st-otome-font-size', `${size}px`);
    }

    _changeFontSize(delta) {
        const s = this.getSettings();
        s.fontSize = Math.min(24, Math.max(13, (s.fontSize || 16) + delta));
        this.saveSettings();
        this._applyFontSize();
    }

    /* ==================== 外观配色与中日独立字体收藏 Sheet ==================== */

    _buildFontCard(slot, titleText, presetOptions) {
        const savedList = this._getSavedFonts();
        const curVal = this._getFontSelection(slot);

        const card = document.createElement('div');
        card.className = 'st-otome-font-card';

        const head = document.createElement('div');
        head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:700;';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = titleText;
        const countSpan = document.createElement('span');
        countSpan.style.cssText = 'font-weight:400;opacity:0.74;font-size:11.5px;';
        countSpan.textContent = savedList.length > 0 ? `已收藏 ${savedList.length} 款` : '可导入/外链收藏';
        head.append(titleSpan, countSpan);
        card.appendChild(head);

        const sel = document.createElement('select');
        sel.className = 'st-otome-select';

        const presetGroup = document.createElement('optgroup');
        presetGroup.label = '内置预设';
        for (const optDef of presetOptions) {
            const opt = document.createElement('option');
            opt.value = `preset:${optDef.value}`;
            opt.textContent = optDef.label;
            presetGroup.appendChild(opt);
        }
        sel.appendChild(presetGroup);

        if (savedList.length > 0) {
            const savedGroup = document.createElement('optgroup');
            savedGroup.label = '已保存字体（本地 / 外链）';
            for (const f of savedList) {
                const opt = document.createElement('option');
                opt.value = `saved:${f.id}`;
                opt.textContent = `${f.type === 'local' ? '📁' : '🔗'} ${f.name}`;
                savedGroup.appendChild(opt);
            }
            sel.appendChild(savedGroup);
        }

        sel.value = curVal;
        sel.addEventListener('change', async () => {
            this._setFontSelection(slot, sel.value);
            this.saveSettings();
            await this.onAppearanceChange();
            this._openAppearanceSheet();
        });
        card.appendChild(sel);

        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';

        const localBtn = document.createElement('button');
        localBtn.type = 'button';
        localBtn.className = 'st-otome-chip-btn st-otome-touch-btn';
        localBtn.style.flex = '1';
        localBtn.style.padding = '7px 6px';
        localBtn.textContent = '📁 导入新字体';
        localBtn.addEventListener('click', () => {
            this._pendingFontSlot = slot;
            this.refs.fontInput.click();
        });

        const urlBtn = document.createElement('button');
        urlBtn.type = 'button';
        urlBtn.className = 'st-otome-chip-btn st-otome-touch-btn';
        urlBtn.style.flex = '1';
        urlBtn.style.padding = '7px 6px';
        urlBtn.textContent = '🔗 添加外链';
        urlBtn.addEventListener('click', () => this._openFontUrlSheet(slot));

        btnRow.append(localBtn, urlBtn);

        if (curVal.startsWith('saved:')) {
            const selectedId = curVal.slice(6);
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'st-otome-chip-btn st-otome-touch-btn';
            delBtn.style.padding = '7px 10px';
            delBtn.textContent = '🗑 删除';
            delBtn.title = '从收藏下拉框删除此字体';
            delBtn.addEventListener('click', async () => {
                const s = this.getSettings();
                const entry = (s.savedFonts || []).find((f) => f.id === selectedId);
                s.savedFonts = (s.savedFonts || []).filter((f) => f.id !== selectedId);
                if (entry?.type === 'local') {
                    await deleteCustomFontBlob(entry.id).catch(() => {});
                }
                if (this._getFontSelection('ja') === curVal) this._setFontSelection('ja', 'preset:inherit');
                if (this._getFontSelection('zh') === curVal) this._setFontSelection('zh', 'preset:inherit');
                this.saveSettings();
                await this.onAppearanceChange();
                this._openAppearanceSheet();
            });
            btnRow.appendChild(delBtn);
        }

        card.appendChild(btnRow);
        return card;
    }

    _openAppearanceSheet() {
        this.openSheet((body) => {
            const s = this.getSettings();
            if (!s.customStyle) s.customStyle = {};
            const cs = s.customStyle;

            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = '🎨 外观配色、浮窗透明度与中日字体';
            body.appendChild(title);

            const presetGrid = document.createElement('div');
            presetGrid.className = 'st-otome-preset-grid';
            const presetEntries = [
                { key: 'auto', label: '跟随酒馆' },
                ...Object.entries(THEME_PRESETS).map(([key, v]) => ({ key, label: v.label })),
                { key: 'custom', label: '自定义' },
            ];

            const presetBtns = [];
            for (const p of presetEntries) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `st-otome-chip-btn st-otome-touch-btn ${(s.themePreset || 'auto') === p.key ? 'is-active' : ''}`;
                b.style.padding = '7px 4px';
                b.textContent = p.label;
                b.addEventListener('click', () => {
                    s.themePreset = p.key;
                    if (THEME_PRESETS[p.key]) {
                        Object.assign(cs, THEME_PRESETS[p.key]);
                    }
                    this.saveSettings();
                    this.onAppearanceChange();
                    this._openAppearanceSheet();
                });
                presetBtns.push(b);
                presetGrid.appendChild(b);
            }
            body.appendChild(presetGrid);

            const markCustom = () => {
                s.themePreset = 'custom';
                presetBtns.forEach((b, idx) => b.classList.toggle('is-active', presetEntries[idx].key === 'custom'));
                this.saveSettings();
                this.onAppearanceChange();
            };

            const makeColorRow = (label, key, fallback) => {
                const row = document.createElement('div');
                row.className = 'st-otome-appearance-row';
                const span = document.createElement('span');
                span.textContent = label;
                const input = document.createElement('input');
                input.type = 'color';
                input.className = 'st-otome-color-input';
                input.value = cs[key] || fallback;
                input.addEventListener('input', () => {
                    cs[key] = input.value;
                    markCustom();
                });
                row.append(span, input);
                return row;
            };

            body.appendChild(makeColorRow('底色（浮窗与弹窗色系）', 'bgColor', '#161722'));
            body.appendChild(makeColorRow('高亮台词 / 强调色', 'accentColor', '#c084fc'));
            body.appendChild(makeColorRow('正文主字色', 'textColor', '#f2f2f7'));
            body.appendChild(makeColorRow('译文 / 副字色', 'subColor', '#c4c4d4'));

            const makeRangeRow = (label, val, min, max, step, unit, onInput) => {
                const wrap = document.createElement('div');
                wrap.className = 'st-otome-range-row';

                const head = document.createElement('div');
                head.className = 'st-otome-range-head';
                const lbl = document.createElement('span');
                lbl.textContent = label;
                const valEl = document.createElement('strong');
                valEl.textContent = `${val}${unit}`;
                head.append(lbl, valEl);

                const range = document.createElement('input');
                range.type = 'range';
                range.className = 'st-otome-range';
                range.min = String(min);
                range.max = String(max);
                range.step = String(step);
                range.value = String(val);
                range.addEventListener('input', () => {
                    valEl.textContent = `${range.value}${unit}`;
                    onInput(Number(range.value));
                });

                wrap.append(head, range);
                return wrap;
            };

            body.appendChild(makeRangeRow(
                '浮窗背景不透明度（仅影响浮窗）',
                Math.round((cs.floatBgOpacity ?? 0.9) * 100),
                0, 100, 1, '%',
                (v) => {
                    cs.floatBgOpacity = v / 100;
                    this.saveSettings();
                    this.onAppearanceChange();
                },
            ));

            body.appendChild(makeRangeRow(
                '浮窗边框不透明度（0% 可隐藏边框）',
                Math.round((cs.floatBorderOpacity ?? 0.45) * 100),
                0, 100, 1, '%',
                (v) => {
                    cs.floatBorderOpacity = v / 100;
                    this.saveSettings();
                    this.onAppearanceChange();
                },
            ));

            body.appendChild(makeRangeRow(
                '浮窗台词字号',
                cs.floatFontSize ?? 13,
                11, 18, 1, 'px',
                (v) => {
                    cs.floatFontSize = v;
                    this.saveSettings();
                    this.onAppearanceChange();
                },
            ));

            body.appendChild(this._buildFontCard('ja', '🇯🇵 日文台词字体', FONT_OPTIONS_JA));
            body.appendChild(this._buildFontCard('zh', '🇨🇳 中文译文字体', FONT_OPTIONS_ZH));

            const toggleRow = document.createElement('div');
            toggleRow.className = 'st-otome-appearance-row';
            const spinBtn = document.createElement('button');
            spinBtn.type = 'button';
            spinBtn.className = `st-otome-chip-btn st-otome-touch-btn ${s.spinCover !== false ? 'is-active' : ''}`;
            spinBtn.textContent = s.spinCover !== false ? '💿 封面旋转: 开' : '💿 封面旋转: 关';
            spinBtn.addEventListener('click', () => {
                s.spinCover = s.spinCover === false;
                spinBtn.classList.toggle('is-active', s.spinCover);
                spinBtn.textContent = s.spinCover ? '💿 封面旋转: 开' : '💿 封面旋转: 关';
                this.saveSettings();
                this.onAppearanceChange();
            });

            const linesBtn = document.createElement('button');
            linesBtn.type = 'button';
            linesBtn.className = 'st-otome-chip-btn st-otome-touch-btn is-active';
            const curLines = cs.floatMaxLines || 2;
            linesBtn.textContent = `浮词最多 ${curLines} 行`;
            linesBtn.addEventListener('click', () => {
                cs.floatMaxLines = (cs.floatMaxLines || 2) === 2 ? 1 : 2;
                linesBtn.textContent = `浮词最多 ${cs.floatMaxLines} 行`;
                this.saveSettings();
                this.onAppearanceChange();
            });
            toggleRow.append(spinBtn, linesBtn);
            body.appendChild(toggleRow);

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';
            const done = document.createElement('button');
            done.type = 'button';
            done.className = 'is-primary st-otome-touch-btn';
            done.textContent = '完成';
            done.addEventListener('click', () => this.closeSheet());
            acts.appendChild(done);
            body.appendChild(acts);
        });
    }

    _openFontUrlSheet(slot = 'ja') {
        const langLabel = slot === 'zh' ? '中文译文' : '日文台词';

        this.openSheet((body) => {
            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = `🔗 添加${langLabel}外链字体（自动收藏）`;

            const hint = document.createElement('div');
            hint.style.cssText = 'font-size:12px;opacity:0.8;line-height:1.45;';
            hint.textContent = '支持字体直链（.woff2/.ttf/.otf）或 Google Fonts / 网字计划等 CSS 样式链接，添加后可在下拉框随时切换。';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'st-otome-input';
            nameInput.placeholder = '显示名称（选填，例如：霞鹜文楷）';

            const urlInput = document.createElement('input');
            urlInput.type = 'url';
            urlInput.className = 'st-otome-input';
            urlInput.placeholder = 'https://... (.woff2 / .ttf 或 CSS 链接)';

            const famInput = document.createElement('input');
            famInput.type = 'text';
            famInput.className = 'st-otome-input';
            famInput.placeholder = '字体名 font-family（仅 CSS 链接自动识别不到时选填）';

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';

            const back = document.createElement('button');
            back.type = 'button';
            back.className = 'st-otome-touch-btn';
            back.textContent = '返回';
            back.addEventListener('click', () => this._openAppearanceSheet());

            const apply = document.createElement('button');
            apply.type = 'button';
            apply.className = 'is-primary st-otome-touch-btn';
            apply.textContent = '收藏并应用';
            apply.addEventListener('click', async () => {
                const url = urlInput.value.trim();
                if (!url) return;
                const family = famInput.value.trim();
                const autoName = nameInput.value.trim()
                    || family
                    || url.split('/').pop()?.split('?')[0]?.replace(/\.[^.]+$/, '')
                    || '外链字体';

                const fontId = generateId('fnt');
                this._getSavedFonts().push({
                    id: fontId,
                    name: autoName.slice(0, 32),
                    type: 'url',
                    url,
                    family,
                });
                this._setFontSelection(slot, `saved:${fontId}`);
                this.saveSettings();
                await this.onAppearanceChange();
                this._openAppearanceSheet();
            });

            acts.append(back, apply);
            body.append(title, hint, nameInput, urlInput, famInput, acts);
        });
    }

    /* ==================== 其他内嵌 Bottom Sheets ==================== */

    openSheet(renderFn) {
        this.refs.sheetBody.innerHTML = '';
        renderFn(this.refs.sheetBody);
        this.sheetBackdrop.classList.remove('is-hidden');
    }

    closeSheet() {
        this.sheetBackdrop.classList.add('is-hidden');
        this.refs.sheetBody.innerHTML = '';
    }

    showToastSheet(title, msg) {
        this.openSheet((body) => {
            const t = document.createElement('div');
            t.className = 'st-otome-sheet-title';
            t.textContent = title;
            const p = document.createElement('div');
            p.style.lineHeight = '1.5';
            p.textContent = msg;
            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';
            const ok = document.createElement('button');
            ok.type = 'button';
            ok.className = 'is-primary st-otome-touch-btn';
            ok.textContent = '知道了';
            ok.addEventListener('click', () => this.closeSheet());
            acts.appendChild(ok);
            body.append(t, p, acts);
        });
    }

    _openSleepSheet() {
        this.openSheet((body) => {
            const state = player.getState();
            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = state.sleepMode === 'minutes'
                ? `🌙 睡眠定时（剩余 ${formatTime(state.sleepRemainingSec)}）`
                : state.sleepMode === 'track-end'
                    ? '🌙 睡眠定时（播完当前轨暂停）'
                    : '🌙 设置睡眠定时（最后 5 秒音量渐弱）';

            const grid = document.createElement('div');
            grid.className = 'st-otome-sleep-grid';

            const options = [
                { label: '15 分钟', fn: () => player.setSleepTimerMinutes(15) },
                { label: '30 分钟', fn: () => player.setSleepTimerMinutes(30) },
                { label: '45 分钟', fn: () => player.setSleepTimerMinutes(45) },
                { label: '60 分钟', fn: () => player.setSleepTimerMinutes(60) },
                { label: '播完本轨', fn: () => player.setSleepAtTrackEnd() },
                { label: '关闭定时', fn: () => player.cancelSleepTimer() },
            ];

            for (const opt of options) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'st-otome-chip-btn st-otome-touch-btn';
                b.style.padding = '10px 6px';
                b.textContent = opt.label;
                b.addEventListener('click', () => {
                    opt.fn();
                    this.closeSheet();
                });
                grid.appendChild(b);
            }

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'st-otome-touch-btn';
            cancel.textContent = '关闭';
            cancel.addEventListener('click', () => this.closeSheet());
            acts.appendChild(cancel);

            body.append(title, grid, acts);
        });
    }

    _openPasteScriptSheet(track) {
        this._pendingScriptTrackId = track.id;
        this.openSheet((body) => {
            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = `粘贴台本 - ${track.title}`;

            const ta = document.createElement('textarea');
            ta.className = 'st-otome-textarea';
            ta.placeholder = '粘贴 LRC / SRT / VTT / TXT 内容（支持 时间起~时间止 汉化格式与双语）';
            ta.value = track.scriptRaw || '';

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';

            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'st-otome-touch-btn';
            cancel.textContent = '取消';
            cancel.addEventListener('click', () => this.closeSheet());

            const save = document.createElement('button');
            save.type = 'button';
            save.className = 'is-primary st-otome-touch-btn';
            save.textContent = '保存台本';
            save.addEventListener('click', async () => {
                const raw = ta.value;
                const fmt = detectScriptFormat('', raw);
                await this._applyScriptToTargetTrack(raw, fmt);
                this.closeSheet();
            });

            acts.append(cancel, save);
            body.append(title, ta, acts);
        });
    }

    _openAlbumSheet(existingAlbum) {
        let pendingCoverDataUrl = existingAlbum?.coverDataUrl || null;
        this.openSheet((body) => {
            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = existingAlbum ? '编辑专辑' : '新建专辑';

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'st-otome-input';
            input.placeholder = '输入专辑 / 碟片名称';
            input.value = existingAlbum?.name || '';

            const coverRow = document.createElement('div');
            coverRow.style.cssText = 'display:flex;align-items:center;gap:10px;';

            const preview = document.createElement('img');
            preview.style.cssText = 'width:52px;height:52px;border-radius:8px;object-fit:cover;background:rgba(128,128,128,0.2);';
            if (pendingCoverDataUrl) preview.src = pendingCoverDataUrl;
            else preview.style.display = 'none';

            const pickCoverBtn = document.createElement('button');
            pickCoverBtn.type = 'button';
            pickCoverBtn.className = 'st-otome-pill-btn st-otome-touch-btn';
            pickCoverBtn.textContent = '🖼 上传封面（自动压缩）';
            pickCoverBtn.addEventListener('click', () => {
                const ci = this.refs.coverInput;
                ci.onchange = async (e) => {
                    const file = e.target.files?.[0];
                    ci.value = '';
                    if (!file) return;
                    pendingCoverDataUrl = await compressCoverImage(file, 240);
                    preview.src = pendingCoverDataUrl;
                    preview.style.display = 'block';
                };
                ci.click();
            });

            coverRow.append(preview, pickCoverBtn);

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';

            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'st-otome-touch-btn';
            cancel.textContent = '取消';
            cancel.addEventListener('click', () => this.closeSheet());

            const save = document.createElement('button');
            save.type = 'button';
            save.className = 'is-primary st-otome-touch-btn';
            save.textContent = '保存';
            save.addEventListener('click', async () => {
                const name = input.value.trim();
                if (!name) return;
                const album = existingAlbum
                    ? { ...existingAlbum, name, coverDataUrl: pendingCoverDataUrl }
                    : {
                        id: generateId('album'),
                        name,
                        coverDataUrl: pendingCoverDataUrl,
                        sortOrder: this.albums.length,
                        createdAt: Date.now(),
                    };
                await saveAlbum(album);
                this.selectedAlbumId = album.id;
                await this.refreshLibrary();
                this.closeSheet();
            });

            acts.append(cancel, save);
            body.append(title, input, coverRow, acts);
        });
    }

    _confirmDeleteSelectedAlbum() {
        const album = this._getSelectedAlbum();
        if (!album) return;
        this.openSheet((body) => {
            const title = document.createElement('div');
            title.className = 'st-otome-sheet-title';
            title.textContent = '确认删除专辑';

            const p = document.createElement('div');
            p.textContent = `确定删除「${album.name}」及其中全部音轨与台本吗？该操作不可恢复。`;

            const acts = document.createElement('div');
            acts.className = 'st-otome-sheet-actions';

            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'st-otome-touch-btn';
            cancel.textContent = '取消';
            cancel.addEventListener('click', () => this.closeSheet());

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'is-primary st-otome-touch-btn';
            del.textContent = '确认删除';
            del.addEventListener('click', async () => {
                if (player.currentAlbum?.id === album.id) {
                    player.unloadCurrentTrack();
                }
                await deleteAlbum(album.id);
                this.selectedAlbumId = null;
                await this.refreshLibrary();
                this.closeSheet();
            });

            acts.append(cancel, del);
            body.append(title, p, acts);
        });
    }
}
