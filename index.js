/**
 * SillyTavern 乙抓播放器 & 滚动台本扩展入口
 * 功能：黑胶旋转封面 + 悬浮球/贴顶双态浮窗 + 抽屉自动避让 + 中日独立字体（预设/本地/外链）
 */
import { getCustomFontBlob } from './db.js';
import { formatTime, parseScript } from './parser.js';
import { player } from './player.js';
import { OtomePlayerUI, THEME_PRESETS } from './ui.js';

const EXTENSION_KEY = 'st_otome_player';
const KANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/;

const DEFAULT_FONT_SLOT = {
    source: 'preset', // 'preset' | 'local' | 'url'
    preset: 'inherit',
    fileName: '',
    url: '',
    family: '',
};

const DEFAULT_SETTINGS = {
    showCapsule: true,
    showFloatLyrics: true,
    displayMode: 'orb', // 'orb' | 'top'
    spinCover: true,
    autoCollapseSec: 5,
    resumePlayback: true,
    bilingualMode: 'bilingual', // 'bilingual' | 'zh' | 'ja'
    fontSize: 16,
    capsulePos: null,
    themePreset: 'auto',
    customStyle: {
        bgColor: '#161722',
        floatBgOpacity: 0.9,
        floatBorderOpacity: 0.45,
        textColor: '#f2f2f7',
        subColor: '#c4c4d4',
        accentColor: '#c084fc',
        floatFontSize: 13,
        floatMaxLines: 2,
        fontJa: { ...DEFAULT_FONT_SLOT },
        fontZh: { ...DEFAULT_FONT_SLOT },
    },
};

const MODE_ORDER = ['orb', 'top'];
const MODE_LABELS = {
    orb: '悬浮球',
    top: '贴顶',
};

const fontLoadCache = {
    ja: { sig: '', family: 'inherit' },
    zh: { sig: '', family: 'inherit' },
};

function getContextSafe() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function getSettings() {
    const ctx = getContextSafe();
    if (!ctx) {
        return {
            ...DEFAULT_SETTINGS,
            customStyle: {
                ...DEFAULT_SETTINGS.customStyle,
                fontJa: { ...DEFAULT_FONT_SLOT },
                fontZh: { ...DEFAULT_FONT_SLOT },
            },
        };
    }
    if (!ctx.extensionSettings[EXTENSION_KEY]) {
        ctx.extensionSettings[EXTENSION_KEY] = {
            ...DEFAULT_SETTINGS,
            customStyle: {
                ...DEFAULT_SETTINGS.customStyle,
                fontJa: { ...DEFAULT_FONT_SLOT },
                fontZh: { ...DEFAULT_FONT_SLOT },
            },
        };
    }
    const target = ctx.extensionSettings[EXTENSION_KEY];
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (target[k] === undefined) {
            target[k] = k === 'customStyle' ? { ...DEFAULT_SETTINGS.customStyle } : v;
        }
    }
    if (!target.customStyle || typeof target.customStyle !== 'object') {
        target.customStyle = { ...DEFAULT_SETTINGS.customStyle };
    } else {
        for (const [ck, cv] of Object.entries(DEFAULT_SETTINGS.customStyle)) {
            if (target.customStyle[ck] === undefined) {
                target.customStyle[ck] = (ck === 'fontJa' || ck === 'fontZh') ? { ...DEFAULT_FONT_SLOT } : cv;
            }
        }
    }
    for (const slotKey of ['fontJa', 'fontZh']) {
        if (!target.customStyle[slotKey] || typeof target.customStyle[slotKey] !== 'object') {
            target.customStyle[slotKey] = { ...DEFAULT_FONT_SLOT };
        } else {
            for (const [fk, fv] of Object.entries(DEFAULT_FONT_SLOT)) {
                if (target.customStyle[slotKey][fk] === undefined) target.customStyle[slotKey][fk] = fv;
            }
        }
    }
    if (!MODE_ORDER.includes(target.displayMode)) {
        target.displayMode = 'orb';
    }
    return target;
}

function saveSettings() {
    const ctx = getContextSafe();
    ctx?.saveSettingsDebounced?.();
}

function hexToRgba(hex, alpha = 0.9) {
    const clean = String(hex || '#161722').replace('#', '');
    const full = clean.length === 3
        ? clean.split('').map((c) => c + c).join('')
        : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha))})`;
}

function replaceDocumentFontFace(face) {
    for (const existing of Array.from(document.fonts)) {
        if (existing.family === face.family) {
            document.fonts.delete(existing);
        }
    }
    document.fonts.add(face);
}

async function resolveSlotFont(slot, cfg) {
    const source = cfg?.source || 'preset';
    const sig = `${source}:${cfg?.preset || ''}:${cfg?.fileName || ''}:${cfg?.url || ''}:${cfg?.family || ''}`;
    if (fontLoadCache[slot].sig === sig) {
        return fontLoadCache[slot].family;
    }

    const linkId = `st_otome_font_css_${slot}`;
    const removeCssLink = () => {
        const old = document.getElementById(linkId);
        if (old) old.remove();
    };

    if (source === 'local') {
        removeCssLink();
        const record = await getCustomFontBlob(slot).catch(() => null);
        if (!record?.blob) {
            fontLoadCache[slot] = { sig, family: 'inherit' };
            return 'inherit';
        }
        const faceName = slot === 'zh' ? 'ST_Otome_Local_ZH' : 'ST_Otome_Local_JA';
        const objectUrl = URL.createObjectURL(record.blob);
        try {
            const face = new FontFace(faceName, `url("${objectUrl}")`);
            await face.load();
            replaceDocumentFontFace(face);
            const fam = `'${faceName}', sans-serif`;
            fontLoadCache[slot] = { sig, family: fam };
            return fam;
        } catch (err) {
            console.warn(`[ST-OtomePlayer] local font (${slot}) load failed:`, err);
            return 'inherit';
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    if (source === 'url' && cfg?.url) {
        const url = cfg.url.trim();
        if (/\.(woff2?|ttf|otf|ttc)(\?.*)?$/i.test(url)) {
            removeCssLink();
            const faceName = slot === 'zh' ? 'ST_Otome_Remote_ZH' : 'ST_Otome_Remote_JA';
            try {
                const face = new FontFace(faceName, `url("${url}")`);
                await face.load();
                replaceDocumentFontFace(face);
                const fam = `'${faceName}', sans-serif`;
                fontLoadCache[slot] = { sig, family: fam };
                return fam;
            } catch (err) {
                console.warn(`[ST-OtomePlayer] remote font file (${slot}) load failed:`, err);
                return 'inherit';
            }
        }

        // CSS 样式外链（如 Google Fonts / 网字计划）
        let link = document.getElementById(linkId);
        if (!link) {
            link = document.createElement('link');
            link.id = linkId;
            link.rel = 'stylesheet';
            document.head.appendChild(link);
        }
        if (link.href !== url) {
            await new Promise((resolve) => {
                link.onload = () => resolve();
                link.onerror = () => resolve();
                link.href = url;
            });
        }

        let detectedFamily = (cfg.family || '').trim().replace(/^['"]|['"]$/g, '');
        if (!detectedFamily) {
            try {
                const rules = Array.from(link.sheet?.cssRules || []);
                for (const rule of rules) {
                    const ff = rule.style?.fontFamily;
                    if (ff) {
                        detectedFamily = ff.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
                        if (detectedFamily) break;
                    }
                }
            } catch {
                // 跨域 CSS 无法直接读取 cssRules
            }
        }
        if (!detectedFamily) {
            try {
                const cssText = await fetch(url).then((r) => (r.ok ? r.text() : ''));
                const m = cssText.match(/font-family\s*:\s*['"]?([^;'"}]+)/i);
                if (m?.[1]) detectedFamily = m[1].trim();
            } catch {
                // ignore CORS fetch failure
            }
        }

        const fam = detectedFamily ? `'${detectedFamily}', sans-serif` : 'inherit';
        fontLoadCache[slot] = { sig, family: fam };
        return fam;
    }

    removeCssLink();
    const presetFam = cfg?.preset || 'inherit';
    fontLoadCache[slot] = { sig, family: presetFam };
    return presetFam;
}

async function applyAppearanceVars(rootEl, dialogEl) {
    const s = getSettings();
    const cs = s.customStyle || DEFAULT_SETTINGS.customStyle;
    const presetKey = s.themePreset || 'auto';

    let palette = null;
    if (presetKey === 'auto') {
        let isLightTheme = false;
        try {
            const bodyColor = getComputedStyle(document.body).color || 'rgb(240, 240, 245)';
            const m = bodyColor.match(/\d+/g);
            const lum = 0.299 * Number(m?.[0] ?? 240) + 0.587 * Number(m?.[1] ?? 240) + 0.114 * Number(m?.[2] ?? 245);
            isLightTheme = lum < 140;
        } catch {
            isLightTheme = false;
        }
        palette = isLightTheme
            ? {
                bgColor: '#faf8f3',
                textColor: '#1e2028',
                subColor: '#5c5549',
                accentColor: '#9a6b16',
            }
            : {
                bgColor: '#161720',
                textColor: '#f2f2f7',
                subColor: '#c4c4d4',
                accentColor: '#c084fc',
            };
    } else if (THEME_PRESETS[presetKey]) {
        palette = THEME_PRESETS[presetKey];
    } else {
        palette = cs;
    }

    const floatBgAlpha = Number(cs.floatBgOpacity ?? 0.9);
    const floatBorderAlpha = Number(cs.floatBorderOpacity ?? 0.45);

    const floatSurface = hexToRgba(palette.bgColor, floatBgAlpha);
    const panelSurface = hexToRgba(palette.bgColor, Math.max(0.93, floatBgAlpha));
    const dialogSurface = hexToRgba(palette.bgColor, 0.98);
    const floatBorder = hexToRgba(palette.accentColor, floatBorderAlpha);
    const dialogBorder = hexToRgba(palette.accentColor, 0.36);

    const floatSize = `${cs.floatFontSize ?? 13}px`;
    const floatLines = String(cs.floatMaxLines || 2);

    rootEl.style.setProperty('--st-otome-surface', floatSurface);
    rootEl.style.setProperty('--st-otome-panel-surface', panelSurface);
    rootEl.style.setProperty('--st-otome-surface-text', palette.textColor || '#f2f2f7');
    rootEl.style.setProperty('--st-otome-surface-sub', palette.subColor || '#c4c4d4');
    rootEl.style.setProperty('--st-otome-surface-border', floatBorder);
    rootEl.style.setProperty('--st-otome-accent', palette.accentColor || '#c084fc');
    rootEl.style.setProperty('--st-otome-float-font-size', floatSize);
    rootEl.style.setProperty('--st-otome-float-lines', floatLines);
    rootEl.style.setProperty('--st-otome-float-blur', floatBgAlpha <= 0.05 ? 'none' : 'blur(10px)');
    rootEl.style.setProperty('--st-otome-float-shadow', floatBgAlpha <= 0.05 ? 'none' : '0 4px 16px rgba(0, 0, 0, 0.24)');
    rootEl.classList.toggle('is-spin-enabled', s.spinCover !== false);

    if (dialogEl) {
        dialogEl.style.setProperty('--st-otome-dialog-surface', dialogSurface);
        dialogEl.style.setProperty('--st-otome-dialog-border', dialogBorder);
        dialogEl.style.setProperty('--st-otome-surface-text', palette.textColor || '#f2f2f7');
        dialogEl.style.setProperty('--st-otome-surface-sub', palette.subColor || '#c4c4d4');
        dialogEl.style.setProperty('--st-otome-accent', palette.accentColor || '#c084fc');
    }

    // 异步加载并应用独立日文 / 中文字体
    const [jaFam, zhFam] = await Promise.all([
        resolveSlotFont('ja', cs.fontJa),
        resolveSlotFont('zh', cs.fontZh),
    ]);
    for (const el of [rootEl, dialogEl]) {
        if (!el) continue;
        el.style.setProperty('--st-otome-font-ja', jaFam);
        el.style.setProperty('--st-otome-font-zh', zhFam);
    }
}

function createFloatingWidget({ ui, onStateChange }) {
    const root = document.createElement('div');
    root.id = 'st_otome_capsule';
    root.className = 'st-otome-orb-root is-mode-orb is-align-right';

    for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
        root.addEventListener(evt, (e) => e.stopPropagation());
    }

    root.innerHTML = `
        <button type="button" class="st-otome-orb-btn st-otome-touch-btn" data-orb="toggle" title="点击展开控制 / 悬浮球可拖动">
            <img class="st-otome-orb-img" data-ref="orbImg" alt="" style="display:none;" />
            <span class="st-otome-orb-spindle"></span>
            <span class="st-otome-orb-fallback" data-ref="orbFallback">
                <i class="fa-solid fa-headphones"></i>
            </span>
            <span class="st-otome-orb-badge" data-ref="orbBadge">
                <i class="fa-solid fa-play"></i>
            </span>
        </button>

        <div class="st-otome-orb-lyric-pop" data-ref="sideLyrics"></div>

        <div class="st-otome-orb-panel" data-ref="orbPanel">
            <div class="st-otome-panel-head">
                <div class="st-otome-panel-title" data-ref="panelTitle">乙抓播放器</div>
                <div class="st-otome-panel-time" data-ref="panelTime">00:00 / 00:00</div>
            </div>

            <div class="st-otome-panel-lyrics" data-ref="panelLyrics"></div>

            <div class="st-otome-cap-controls">
                <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-orb="prev" title="上一轨">
                    <i class="fa-solid fa-backward-step"></i>
                </button>
                <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-orb="back5" title="后退 5 秒">
                    ↺5s
                </button>
                <button type="button" class="st-otome-cap-ctrl-btn is-primary st-otome-touch-btn" data-orb="play" title="播放/暂停">
                    <i class="fa-solid fa-play"></i>
                </button>
                <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-orb="fwd5" title="前进 5 秒">
                    5s↻
                </button>
                <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-orb="next" title="下一轨">
                    <i class="fa-solid fa-forward-step"></i>
                </button>
            </div>

            <div class="st-otome-panel-foot">
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="mode" title="切换显示形态">
                    <i class="fa-solid fa-arrows-up-down-left-right"></i>
                    <span data-ref="modeLabel">悬浮球</span>
                </button>
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="lyrics">
                    <i class="fa-solid fa-comment-dots"></i>
                    <span>台词</span>
                </button>
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="open">
                    <i class="fa-solid fa-expand"></i>
                    <span>全屏</span>
                </button>
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="hide" title="隐藏浮窗">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
    `;

    const q = (sel) => root.querySelector(sel);
    const orbBtn = q('[data-orb="toggle"]');
    const orbImg = q('[data-ref="orbImg"]');
    const orbFallback = q('[data-ref="orbFallback"]');
    const orbBadge = q('[data-ref="orbBadge"]');
    const sideLyricsEl = q('[data-ref="sideLyrics"]');
    const orbPanelEl = q('[data-ref="orbPanel"]');
    const panelTitle = q('[data-ref="panelTitle"]');
    const panelTime = q('[data-ref="panelTime"]');
    const panelLyricsEl = q('[data-ref="panelLyrics"]');
    const modeLabelEl = q('[data-ref="modeLabel"]');

    const prevBtn = q('[data-orb="prev"]');
    const back5Btn = q('[data-orb="back5"]');
    const playBtn = q('[data-orb="play"]');
    const fwd5Btn = q('[data-orb="fwd5"]');
    const nextBtn = q('[data-orb="next"]');
    const modeBtn = q('[data-orb="mode"]');
    const lyricsBtn = q('[data-orb="lyrics"]');
    const openBtn = q('[data-orb="open"]');
    const hideBtn = q('[data-orb="hide"]');

    let expanded = false;
    let collapseTimer = null;

    const clearCollapseTimer = () => {
        if (collapseTimer) {
            clearTimeout(collapseTimer);
            collapseTimer = null;
        }
    };

    const resetCollapseTimer = () => {
        clearCollapseTimer();
        if (!expanded) return;
        const sec = Number(getSettings().autoCollapseSec ?? 5);
        if (sec > 0) {
            collapseTimer = setTimeout(() => {
                setExpanded(false);
            }, sec * 1000);
        }
    };

    const setExpanded = (val) => {
        expanded = Boolean(val);
        root.classList.toggle('is-expanded', expanded);
        if (expanded) {
            resetCollapseTimer();
        } else {
            clearCollapseTimer();
        }
    };

    orbPanelEl.addEventListener('pointerdown', () => resetCollapseTimer(), { passive: true });
    orbPanelEl.addEventListener('click', () => resetCollapseTimer());

    const updateAlignment = () => {
        const rect = root.getBoundingClientRect();
        const centerX = rect.width ? (rect.left + rect.width / 2) : (window.innerWidth - 33);
        const centerY = rect.height ? (rect.top + rect.height / 2) : 133;

        const isRight = centerX > window.innerWidth * 0.5;
        root.classList.toggle('is-align-right', isRight);
        root.classList.toggle('is-align-left', !isRight);
        root.classList.toggle('is-align-bottom', centerY > window.innerHeight * 0.55);
    };

    const applyLayoutAndPosition = () => {
        const s = getSettings();
        const mode = MODE_ORDER.includes(s.displayMode) ? s.displayMode : 'orb';

        root.classList.toggle('is-hidden', !s.showCapsule);
        root.classList.toggle('is-mode-orb', mode === 'orb');
        root.classList.toggle('is-mode-top', mode === 'top');
        modeLabelEl.textContent = MODE_LABELS[mode];

        root.style.left = '';
        root.style.right = '';
        root.style.top = '';
        root.style.bottom = '';

        if (mode === 'orb') {
            if (s.capsulePos && Number.isFinite(s.capsulePos.left) && Number.isFinite(s.capsulePos.top)) {
                const maxLeft = Math.max(8, window.innerWidth - 54);
                const maxTop = Math.max(48, window.innerHeight - 62);
                root.style.right = 'auto';
                root.style.bottom = 'auto';
                root.style.left = `${Math.min(maxLeft, Math.max(8, s.capsulePos.left))}px`;
                root.style.top = `${Math.min(maxTop, Math.max(48, s.capsulePos.top))}px`;
            } else {
                root.style.right = '10px';
                root.style.top = '110px';
            }
            updateAlignment();
        } else if (mode === 'top') {
            const topAnchor = document.querySelector('#top-settings-holder') || document.querySelector('#top-bar');
            const rect = topAnchor?.getBoundingClientRect();
            const topPx = (rect && rect.height > 10 && rect.bottom > 10 && rect.bottom < window.innerHeight * 0.35)
                ? Math.round(rect.bottom + 4)
                : 48;
            root.style.top = `${topPx}px`;
            root.style.left = '10px';
            root.style.right = '10px';
        }

        return applyAppearanceVars(root, ui.dialog);
    };

    // 自由拖拽封面球（仅 orb 模式）
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    orbBtn.addEventListener('pointerdown', (e) => {
        if ((getSettings().displayMode || 'orb') !== 'orb') return;
        dragging = true;
        moved = false;
        const rect = root.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
    });

    window.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 6) return;
        moved = true;

        const maxLeft = Math.max(8, window.innerWidth - 54);
        const maxTop = Math.max(48, window.innerHeight - 62);
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = `${Math.min(maxLeft, Math.max(8, origLeft + dx))}px`;
        root.style.top = `${Math.min(maxTop, Math.max(48, origTop + dy))}px`;
        updateAlignment();
    });

    const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
            const rect = root.getBoundingClientRect();
            getSettings().capsulePos = { left: Math.round(rect.left), top: Math.round(rect.top) };
            saveSettings();
            updateAlignment();
            setTimeout(() => { moved = false; }, 60);
        }
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => applyLayoutAndPosition());

    orbBtn.addEventListener('click', () => {
        if (moved) return;
        if ((getSettings().displayMode || 'orb') === 'orb') updateAlignment();
        setExpanded(!expanded);
    });

    sideLyricsEl.addEventListener('click', () => {
        if ((getSettings().displayMode || 'orb') === 'orb') return;
        setExpanded(!expanded);
    });

    window.addEventListener('pointerdown', (e) => {
        if (expanded && !root.contains(e.target)) {
            setExpanded(false);
        }
    }, { passive: true });

    prevBtn.addEventListener('click', () => {
        if (!player.currentTrack) return ui.open('library');
        player.prevTrack();
    });
    back5Btn.addEventListener('click', () => {
        if (!player.currentTrack) return;
        player.seekBy(-5);
    });
    playBtn.addEventListener('click', () => {
        if (!player.currentTrack) {
            setExpanded(false);
            return ui.open('library');
        }
        player.togglePlay();
    });
    fwd5Btn.addEventListener('click', () => {
        if (!player.currentTrack) return;
        player.seekBy(5);
    });
    nextBtn.addEventListener('click', () => {
        if (!player.currentTrack) return;
        player.nextTrack();
    });

    modeBtn.addEventListener('click', () => {
        const s = getSettings();
        const idx = MODE_ORDER.indexOf(s.displayMode || 'orb');
        s.displayMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
        saveSettings();
        onStateChange();
        resetCollapseTimer();
    });

    lyricsBtn.addEventListener('click', () => {
        const s = getSettings();
        s.showFloatLyrics = !s.showFloatLyrics;
        saveSettings();
        onStateChange();
    });

    openBtn.addEventListener('click', () => {
        setExpanded(false);
        ui.open(player.currentTrack ? 'player' : 'library');
    });

    hideBtn.addEventListener('click', () => {
        setExpanded(false);
        getSettings().showCapsule = false;
        saveSettings();
        onStateChange();
    });

    let cachedScriptKey = '';
    let cachedParsed = { timed: false, cues: [], plainLines: [] };
    let lastRenderSig = '';

    const writeSubtitleContent = (container, content) => {
        container.innerHTML = '';
        if (content.hint) {
            const hint = document.createElement('div');
            hint.className = 'st-otome-float-hint';
            hint.textContent = content.hint;
            container.appendChild(hint);
            return;
        }
        const mainDiv = document.createElement('div');
        mainDiv.className = `st-otome-float-main ${content.mainLang === 'zh' ? 'st-otome-lang-zh' : 'st-otome-lang-ja'}`;
        mainDiv.textContent = content.main;
        container.appendChild(mainDiv);

        if (content.sub) {
            const subDiv = document.createElement('div');
            subDiv.className = 'st-otome-float-sub st-otome-lang-zh';
            subDiv.textContent = content.sub;
            container.appendChild(subDiv);
        }
    };

    const renderFloatingState = (force = false) => {
        const state = player.getState();
        const s = getSettings();
        const showLyrics = Boolean(s.showFloatLyrics);
        const langMode = s.bilingualMode || 'bilingual';

        root.classList.toggle('is-playing', state.isPlaying);
        panelTitle.textContent = state.track ? state.track.title : '未选择音轨';
        panelTime.textContent = `${formatTime(state.currentTime)} / ${formatTime(state.duration)}`;

        const playIconHtml = state.isPlaying
            ? '<i class="fa-solid fa-pause"></i>'
            : '<i class="fa-solid fa-play"></i>';
        playBtn.innerHTML = playIconHtml;
        orbBadge.innerHTML = playIconHtml;

        const coverUrl = state.album?.coverDataUrl || '';
        root.classList.toggle('has-cover', Boolean(coverUrl));
        if (coverUrl) {
            if (orbImg.src !== coverUrl) orbImg.src = coverUrl;
            orbImg.style.display = 'block';
            orbFallback.style.display = 'none';
        } else {
            orbImg.style.display = 'none';
            orbFallback.style.display = 'inline';
        }

        sideLyricsEl.classList.toggle('is-hidden', !showLyrics);
        lyricsBtn.classList.toggle('is-active', showLyrics);

        const track = state.track;
        let content = null;
        let sig = '';

        if (!track) {
            sig = 'no-track';
            content = { hint: '点击封面选曲' };
        } else {
            const scriptKey = `${track.id}:${track.updatedAt || 0}`;
            if (scriptKey !== cachedScriptKey) {
                cachedScriptKey = scriptKey;
                cachedParsed = track.scriptRaw
                    ? parseScript(track.scriptRaw, track.scriptFormat)
                    : { timed: false, cues: [], plainLines: [] };
                force = true;
            }

            if (!cachedParsed.timed) {
                const hasPlain = cachedParsed.plainLines.length > 0;
                sig = hasPlain ? `plain:${scriptKey}` : `empty:${scriptKey}`;
                content = { hint: hasPlain ? '纯文本台本 · 点封面打开' : '暂无台本 · 点封面导入' };
            } else {
                const cues = cachedParsed.cues;
                let idx = -1;
                for (let i = 0; i < cues.length; i++) {
                    if (state.currentTime >= cues[i].time - 0.12) {
                        idx = i;
                    } else {
                        break;
                    }
                }
                sig = `cue:${scriptKey}:${idx}:${langMode}`;
                if (idx < 0) {
                    content = { hint: '♪ ...' };
                } else {
                    const cue = cues[idx];
                    const main = cue.isBilingual
                        ? (langMode === 'zh' ? cue.zh : cue.ja)
                        : cue.primary;
                    const mainLang = cue.isBilingual
                        ? (langMode === 'zh' ? 'zh' : 'ja')
                        : (KANA_REGEX.test(cue.primary) ? 'ja' : 'zh');
                    const sub = (cue.isBilingual && langMode === 'bilingual' && cue.zh) ? cue.zh : '';
                    content = { main, mainLang, sub };
                }
            }
        }

        if (!force && lastRenderSig === sig) return;
        lastRenderSig = sig;

        writeSubtitleContent(panelLyricsEl, content);
        if (showLyrics) {
            writeSubtitleContent(sideLyricsEl, content);
        }
    };

    player.subscribe(() => renderFloatingState(false));
    ui.dialog.addEventListener('close', () => {
        applyLayoutAndPosition();
        renderFloatingState(true);
    });

    document.body.appendChild(root);
    applyLayoutAndPosition();
    renderFloatingState(true);

    return {
        root,
        applyLayoutAndPosition,
        renderFloatingState,
    };
}

async function mountExtensionSettings({ ui, widgetCtrl }) {
    const htmlUrl = new URL('./settings.html', import.meta.url);
    const html = await fetch(htmlUrl).then((r) => r.text());

    const container = document.querySelector('#extensions_settings2')
        || document.querySelector('#extensions_settings');
    if (container && !document.querySelector('#st_otome_settings')) {
        container.insertAdjacentHTML('beforeend', html);
    }

    const openBtn = document.querySelector('#st_otome_open_btn');
    const appearanceBtn = document.querySelector('#st_otome_appearance_btn');
    const capsuleToggle = document.querySelector('#st_otome_capsule_toggle');
    const floatLyricsToggle = document.querySelector('#st_otome_float_lyrics_toggle');
    const resumeToggle = document.querySelector('#st_otome_resume_toggle');
    const modeSelect = document.querySelector('#st_otome_display_mode');
    const langSelect = document.querySelector('#st_otome_default_bilingual');
    const resetPosBtn = document.querySelector('#st_otome_reset_capsule_btn');

    const syncAllFromSettings = async () => {
        const s = getSettings();
        player.resumeEnabled = Boolean(s.resumePlayback);

        if (capsuleToggle) capsuleToggle.checked = Boolean(s.showCapsule);
        if (floatLyricsToggle) floatLyricsToggle.checked = Boolean(s.showFloatLyrics);
        if (resumeToggle) resumeToggle.checked = Boolean(s.resumePlayback);
        if (modeSelect) modeSelect.value = MODE_ORDER.includes(s.displayMode) ? s.displayMode : 'orb';
        if (langSelect) langSelect.value = s.bilingualMode || 'bilingual';

        widgetCtrl.renderFloatingState(true);
        await widgetCtrl.applyLayoutAndPosition();
    };

    await syncAllFromSettings();

    openBtn?.addEventListener('click', () => {
        applyAppearanceVars(widgetCtrl.root, ui.dialog);
        ui.open();
    });

    appearanceBtn?.addEventListener('click', async () => {
        await applyAppearanceVars(widgetCtrl.root, ui.dialog);
        await ui.open();
        ui.openAppearance();
    });

    capsuleToggle?.addEventListener('change', () => {
        getSettings().showCapsule = capsuleToggle.checked;
        saveSettings();
        syncAllFromSettings();
    });

    floatLyricsToggle?.addEventListener('change', () => {
        getSettings().showFloatLyrics = floatLyricsToggle.checked;
        saveSettings();
        syncAllFromSettings();
    });

    resumeToggle?.addEventListener('change', () => {
        const val = resumeToggle.checked;
        getSettings().resumePlayback = val;
        player.resumeEnabled = val;
        saveSettings();
    });

    modeSelect?.addEventListener('change', () => {
        getSettings().displayMode = modeSelect.value;
        saveSettings();
        syncAllFromSettings();
    });

    langSelect?.addEventListener('change', () => {
        getSettings().bilingualMode = langSelect.value;
        saveSettings();
        ui._syncLangButton?.();
        ui.renderScript?.();
        widgetCtrl.renderFloatingState(true);
    });

    resetPosBtn?.addEventListener('click', () => {
        const s = getSettings();
        s.capsulePos = null;
        s.showCapsule = true;
        s.showFloatLyrics = true;
        saveSettings();
        syncAllFromSettings();
    });

    const wandMenu = document.querySelector('#extensionsMenu');
    if (wandMenu && !document.querySelector('#st_otome_wand_item')) {
        const item = document.createElement('div');
        item.id = 'st_otome_wand_item';
        item.className = 'list-group-item flex-container flexGap5 interactable st-otome-touch-btn';
        item.innerHTML = '<i class="fa-solid fa-headphones"></i><span>乙抓播放器</span>';
        item.addEventListener('click', () => {
            applyAppearanceVars(widgetCtrl.root, ui.dialog);
            ui.open();
        });
        wandMenu.appendChild(item);
    }

    return syncAllFromSettings;
}

async function init() {
    let syncAll = async () => {};

    const ui = new OtomePlayerUI({
        getSettings,
        saveSettings,
        onAppearanceChange: () => syncAll(),
    });

    const widgetCtrl = createFloatingWidget({
        ui,
        onStateChange: () => syncAll(),
    });

    syncAll = await mountExtensionSettings({ ui, widgetCtrl });

    const ctx = getContextSafe();
    if (ctx?.eventSource && ctx?.event_types?.APP_READY) {
        ctx.eventSource.on(ctx.event_types.APP_READY, () => {
            syncAll();
            setTimeout(() => syncAll(), 300);
        });
    }
    if (ctx?.eventSource && ctx?.event_types?.SETTINGS_UPDATED) {
        ctx.eventSource.on(ctx.event_types.SETTINGS_UPDATED, () => {
            applyAppearanceVars(widgetCtrl.root, ui.dialog);
        });
    }
    console.log('[ST-OtomePlayer] initialized');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
