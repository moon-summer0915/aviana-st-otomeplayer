/**
 * SillyTavern 乙抓播放器 & 滚动台本扩展入口
 * 支持：停靠输入栏上方不遮挡 / 自由拖拽悬浮 / 迷你封面圆球 + 实时台词 + 完整切轨进度控制
 */
import { formatTime, parseScript } from './parser.js';
import { player } from './player.js';
import { OtomePlayerUI } from './ui.js';

const EXTENSION_KEY = 'st_otome_player';

const DEFAULT_SETTINGS = {
    showCapsule: true,
    showFloatLyrics: true,
    capsuleMode: 'dock', // 'dock' | 'float'
    capsuleMinimized: false,
    resumePlayback: true,
    bilingualMode: 'bilingual', // 'bilingual' | 'zh' | 'ja'
    fontSize: 16,
    capsulePos: null, // { left, top }
};

function getContextSafe() {
    return globalThis.SillyTavern?.getContext?.() || null;
}

function getSettings() {
    const ctx = getContextSafe();
    if (!ctx) return { ...DEFAULT_SETTINGS };
    if (!ctx.extensionSettings[EXTENSION_KEY]) {
        ctx.extensionSettings[EXTENSION_KEY] = { ...DEFAULT_SETTINGS };
    }
    const target = ctx.extensionSettings[EXTENSION_KEY];
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (target[k] === undefined) target[k] = v;
    }
    return target;
}

function saveSettings() {
    const ctx = getContextSafe();
    ctx?.saveSettingsDebounced?.();
}

/**
 * 自动判断当前酒馆主题明暗度，生成高对比、不透字的底色变量
 */
function syncThemeContrast(capsuleEl, dialogEl) {
    try {
        const bodyColor = getComputedStyle(document.body).color || 'rgb(240, 240, 245)';
        const match = bodyColor.match(/\d+/g);
        const r = Number(match?.[0] ?? 240);
        const g = Number(match?.[1] ?? 240);
        const b = Number(match?.[2] ?? 245);
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
        const isLightTheme = luminance < 140;

        if (isLightTheme) {
            capsuleEl.style.setProperty('--st-otome-surface', 'rgba(250, 248, 243, 0.96)');
            capsuleEl.style.setProperty('--st-otome-surface-text', '#1e2028');
            capsuleEl.style.setProperty('--st-otome-surface-border', 'rgba(130, 110, 75, 0.42)');
            capsuleEl.style.setProperty('--st-otome-accent', '#9a6b16');
            dialogEl?.style.setProperty('--st-otome-dialog-bg', 'rgba(249, 247, 242, 0.98)');
        } else {
            capsuleEl.style.setProperty('--st-otome-surface', 'rgba(22, 23, 32, 0.95)');
            capsuleEl.style.setProperty('--st-otome-surface-text', '#f2f2f7');
            capsuleEl.style.setProperty('--st-otome-surface-border', 'rgba(192, 132, 252, 0.42)');
            capsuleEl.style.setProperty('--st-otome-accent', 'var(--SmartThemeQuoteColor, #c084fc)');
            dialogEl?.style.setProperty('--st-otome-dialog-bg', 'rgba(22, 23, 32, 0.97)');
        }
    } catch {
        // ignore style compute error
    }
}

function createFloatingCapsule({ ui, onStateChange }) {
    const capsule = document.createElement('div');
    capsule.id = 'st_otome_capsule';
    capsule.className = 'st-otome-capsule is-docked';

    for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
        capsule.addEventListener(evt, (e) => e.stopPropagation());
    }

    capsule.innerHTML = `
        <div class="st-otome-cap-top">
            <button type="button" class="st-otome-cap-cover-wrap st-otome-touch-btn" data-cap="cover" title="封面 / 展开">
                <img class="st-otome-cap-cover" data-ref="capCover" alt="" style="display:none;" />
                <span class="st-otome-cap-cover-fallback" data-ref="capCoverFallback">
                    <i class="fa-solid fa-headphones"></i>
                </span>
            </button>

            <div class="st-otome-cap-info st-otome-touch-btn" data-cap="open">
                <div class="st-otome-cap-title-row">
                    <span class="st-otome-capsule-text" data-ref="capTitle">乙抓播放器</span>
                    <span class="st-otome-cap-time" data-ref="capTime">00:00 / 00:00</span>
                </div>
                <div class="st-otome-float-lyrics" data-ref="floatLyrics"></div>
            </div>

            <div class="st-otome-cap-side-btns">
                <button type="button" class="st-otome-cap-mini-icon st-otome-touch-btn" data-cap="mode" title="切换停靠/悬浮">
                    <i class="fa-solid fa-thumbtack"></i>
                </button>
                <button type="button" class="st-otome-cap-mini-icon st-otome-touch-btn" data-cap="minimize" title="缩成迷你封面球">
                    <i class="fa-solid fa-compress"></i>
                </button>
                <button type="button" class="st-otome-cap-mini-icon st-otome-touch-btn" data-cap="hide" title="隐藏">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>

        <div class="st-otome-cap-controls">
            <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-cap="prev" title="上一轨">
                <i class="fa-solid fa-backward-step"></i>
            </button>
            <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-cap="back5" title="后退 5 秒">
                ↺5s
            </button>
            <button type="button" class="st-otome-cap-ctrl-btn is-primary st-otome-touch-btn" data-cap="play" title="播放/暂停">
                <i class="fa-solid fa-play"></i>
            </button>
            <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-cap="fwd5" title="前进 5 秒">
                5s↻
            </button>
            <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-cap="next" title="下一轨">
                <i class="fa-solid fa-forward-step"></i>
            </button>
            <button type="button" class="st-otome-cap-ctrl-btn st-otome-touch-btn" data-cap="lyrics" title="开关台词">
                <i class="fa-solid fa-comment-dots"></i>
            </button>
        </div>
    `;

    const q = (sel) => capsule.querySelector(sel);
    const coverBtn = q('[data-cap="cover"]');
    const capCover = q('[data-ref="capCover"]');
    const capCoverFallback = q('[data-ref="capCoverFallback"]');
    const infoArea = q('[data-cap="open"]');
    const titleEl = q('[data-ref="capTitle"]');
    const timeEl = q('[data-ref="capTime"]');
    const floatLyricsEl = q('[data-ref="floatLyrics"]');
    const modeBtn = q('[data-cap="mode"]');
    const minBtn = q('[data-cap="minimize"]');
    const hideBtn = q('[data-cap="hide"]');
    const prevBtn = q('[data-cap="prev"]');
    const back5Btn = q('[data-cap="back5"]');
    const playBtn = q('[data-cap="play"]');
    const fwd5Btn = q('[data-cap="fwd5"]');
    const nextBtn = q('[data-cap="next"]');
    const lyricsBtn = q('[data-cap="lyrics"]');

    const mountAndPosition = () => {
        const s = getSettings();
        const isMin = Boolean(s.capsuleMinimized);
        const wantDock = !isMin && (s.capsuleMode || 'dock') === 'dock';

        capsule.classList.toggle('is-hidden', !s.showCapsule);
        capsule.classList.toggle('is-minimized', isMin);

        const sheld = document.querySelector('#sheld');
        const formSheld = document.querySelector('#form_sheld');
        const canDock = Boolean(sheld && formSheld && formSheld.parentElement === sheld);

        if (wantDock && canDock) {
            capsule.classList.add('is-docked');
            capsule.classList.remove('is-floating');
            capsule.style.left = '';
            capsule.style.top = '';
            capsule.style.right = '';
            capsule.style.bottom = '';
            if (capsule.parentElement !== sheld || capsule.nextElementSibling !== formSheld) {
                sheld.insertBefore(capsule, formSheld);
            }
            modeBtn.innerHTML = '<i class="fa-solid fa-thumbtack"></i>';
            modeBtn.title = '当前：停靠不遮挡（点此切为自由悬浮）';
        } else {
            capsule.classList.remove('is-docked');
            capsule.classList.toggle('is-floating', !isMin);
            if (capsule.parentElement !== document.body) {
                document.body.appendChild(capsule);
            }
            if (!isMin && s.capsulePos && Number.isFinite(s.capsulePos.left) && Number.isFinite(s.capsulePos.top)) {
                const maxLeft = Math.max(8, window.innerWidth - 200);
                const maxTop = Math.max(8, window.innerHeight - 100);
                capsule.style.right = 'auto';
                capsule.style.bottom = 'auto';
                capsule.style.left = `${Math.min(maxLeft, Math.max(8, s.capsulePos.left))}px`;
                capsule.style.top = `${Math.min(maxTop, Math.max(8, s.capsulePos.top))}px`;
            } else {
                capsule.style.left = '';
                capsule.style.top = '';
                capsule.style.right = '';
                capsule.style.bottom = '';
            }
            modeBtn.innerHTML = '<i class="fa-solid fa-up-down-left-right"></i>';
            modeBtn.title = '当前：自由悬浮（点此切为停靠不遮挡）';
        }

        syncThemeContrast(capsule, ui.dialog);
    };

    // 自由悬浮态支持手机拖拽
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    capsule.addEventListener('pointerdown', (e) => {
        if (!capsule.classList.contains('is-floating')) return;
        if (e.target.closest('.st-otome-cap-ctrl-btn') || e.target.closest('.st-otome-cap-mini-icon')) return;
        dragging = true;
        moved = false;
        const rect = capsule.getBoundingClientRect();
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

        const maxLeft = Math.max(8, window.innerWidth - capsule.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - capsule.offsetHeight - 8);
        capsule.style.right = 'auto';
        capsule.style.bottom = 'auto';
        capsule.style.left = `${Math.min(maxLeft, Math.max(8, origLeft + dx))}px`;
        capsule.style.top = `${Math.min(maxTop, Math.max(8, origTop + dy))}px`;
    });

    const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
            const rect = capsule.getBoundingClientRect();
            getSettings().capsulePos = { left: Math.round(rect.left), top: Math.round(rect.top) };
            saveSettings();
            setTimeout(() => { moved = false; }, 60);
        }
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    // 按钮事件
    coverBtn.addEventListener('click', () => {
        if (moved) return;
        const s = getSettings();
        if (s.capsuleMinimized) {
            s.capsuleMinimized = false;
            saveSettings();
            onStateChange();
            return;
        }
        ui.open(player.currentTrack ? 'player' : 'library');
    });

    infoArea.addEventListener('click', () => {
        if (moved) return;
        ui.open(player.currentTrack ? 'player' : 'library');
    });

    modeBtn.addEventListener('click', () => {
        const s = getSettings();
        s.capsuleMode = s.capsuleMode === 'dock' ? 'float' : 'dock';
        saveSettings();
        onStateChange();
    });

    minBtn.addEventListener('click', () => {
        getSettings().capsuleMinimized = true;
        saveSettings();
        onStateChange();
    });

    hideBtn.addEventListener('click', () => {
        getSettings().showCapsule = false;
        saveSettings();
        onStateChange();
    });

    prevBtn.addEventListener('click', () => {
        if (!player.currentTrack) return ui.open('library');
        player.prevTrack();
    });
    back5Btn.addEventListener('click', () => {
        if (!player.currentTrack) return;
        player.seekBy(-5);
    });
    playBtn.addEventListener('click', () => {
        if (!player.currentTrack) return ui.open('library');
        player.togglePlay();
    });
    fwd5Btn.addEventListener('click', () => {
        if (!player.currentTrack) return;
        player.seekBy(5);
    });
    nextBtn.addEventListener('click', () => {
        if (!player.currentTrack) return ui.open('library');
        player.nextTrack();
    });
    lyricsBtn.addEventListener('click', () => {
        const s = getSettings();
        s.showFloatLyrics = !s.showFloatLyrics;
        saveSettings();
        onStateChange();
    });

    // 浮窗台词解析缓存与刷新
    let cachedScriptKey = '';
    let cachedParsed = { timed: false, cues: [], plainLines: [] };
    let lastRenderSig = '';

    const renderFloatingState = (force = false) => {
        const state = player.getState();
        const s = getSettings();
        const showLyrics = Boolean(s.showFloatLyrics);
        const langMode = s.bilingualMode || 'bilingual';

        capsule.classList.toggle('is-playing', state.isPlaying);
        titleEl.textContent = state.track ? state.track.title : '乙抓播放器';
        timeEl.textContent = `${formatTime(state.currentTime)} / ${formatTime(state.duration)}`;
        playBtn.innerHTML = state.isPlaying
            ? '<i class="fa-solid fa-pause"></i>'
            : '<i class="fa-solid fa-play"></i>';

        // 同步小封面
        const coverUrl = state.album?.coverDataUrl || '';
        if (coverUrl) {
            if (capCover.src !== coverUrl) capCover.src = coverUrl;
            capCover.style.display = 'block';
            capCoverFallback.style.display = 'none';
        } else {
            capCover.style.display = 'none';
            capCoverFallback.style.display = 'inline';
        }

        floatLyricsEl.classList.toggle('is-hidden', !showLyrics);
        lyricsBtn.classList.toggle('is-active', showLyrics);
        if (!showLyrics) return;

        const track = state.track;
        if (!track) {
            const sig = 'no-track';
            if (!force && lastRenderSig === sig) return;
            lastRenderSig = sig;
            floatLyricsEl.innerHTML = '';
            const hint = document.createElement('div');
            hint.className = 'st-otome-float-hint';
            hint.textContent = '未播放 · 点此选择本地音声';
            floatLyricsEl.appendChild(hint);
            return;
        }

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
            const sig = hasPlain ? `plain:${scriptKey}` : `empty:${scriptKey}`;
            if (!force && lastRenderSig === sig) return;
            lastRenderSig = sig;
            floatLyricsEl.innerHTML = '';
            const hint = document.createElement('div');
            hint.className = 'st-otome-float-hint';
            hint.textContent = hasPlain ? '纯文本台本 · 点此展开阅读' : '暂无台本 · 点此导入台本';
            floatLyricsEl.appendChild(hint);
            return;
        }

        const cues = cachedParsed.cues;
        let idx = -1;
        for (let i = 0; i < cues.length; i++) {
            if (state.currentTime >= cues[i].time - 0.12) {
                idx = i;
            } else {
                break;
            }
        }

        const sig = `cue:${scriptKey}:${idx}:${langMode}`;
        if (!force && lastRenderSig === sig) return;
        lastRenderSig = sig;

        floatLyricsEl.innerHTML = '';
        if (idx < 0) {
            const hint = document.createElement('div');
            hint.className = 'st-otome-float-hint';
            hint.textContent = '（等待台词开始...）';
            floatLyricsEl.appendChild(hint);
            return;
        }

        const cue = cues[idx];
        const mainDiv = document.createElement('div');
        mainDiv.className = 'st-otome-float-main';
        mainDiv.textContent = cue.isBilingual
            ? (langMode === 'zh' ? cue.zh : cue.ja)
            : cue.primary;
        floatLyricsEl.appendChild(mainDiv);

        if (cue.isBilingual && langMode === 'bilingual' && cue.zh) {
            const subDiv = document.createElement('div');
            subDiv.className = 'st-otome-float-sub';
            subDiv.textContent = cue.zh;
            floatLyricsEl.appendChild(subDiv);
        }
    };

    player.subscribe(() => renderFloatingState(false));
    ui.dialog.addEventListener('close', () => renderFloatingState(true));

    mountAndPosition();
    renderFloatingState(true);

    return {
        capsule,
        mountAndPosition,
        renderFloatingState,
    };
}

async function mountExtensionSettings({ ui, capsuleCtrl }) {
    const htmlUrl = new URL('./settings.html', import.meta.url);
    const html = await fetch(htmlUrl).then((r) => r.text());

    const container = document.querySelector('#extensions_settings2')
        || document.querySelector('#extensions_settings');
    if (container && !document.querySelector('#st_otome_settings')) {
        container.insertAdjacentHTML('beforeend', html);
    }

    const openBtn = document.querySelector('#st_otome_open_btn');
    const capsuleToggle = document.querySelector('#st_otome_capsule_toggle');
    const floatLyricsToggle = document.querySelector('#st_otome_float_lyrics_toggle');
    const resumeToggle = document.querySelector('#st_otome_resume_toggle');
    const modeSelect = document.querySelector('#st_otome_capsule_mode');
    const langSelect = document.querySelector('#st_otome_default_bilingual');
    const resetPosBtn = document.querySelector('#st_otome_reset_capsule_btn');

    const syncAllFromSettings = () => {
        const s = getSettings();
        player.resumeEnabled = Boolean(s.resumePlayback);

        capsuleCtrl.mountAndPosition();
        capsuleCtrl.renderFloatingState(true);

        if (capsuleToggle) capsuleToggle.checked = Boolean(s.showCapsule);
        if (floatLyricsToggle) floatLyricsToggle.checked = Boolean(s.showFloatLyrics);
        if (resumeToggle) resumeToggle.checked = Boolean(s.resumePlayback);
        if (modeSelect) modeSelect.value = s.capsuleMode || 'dock';
        if (langSelect) langSelect.value = s.bilingualMode || 'bilingual';
    };

    syncAllFromSettings();

    openBtn?.addEventListener('click', () => {
        syncThemeContrast(capsuleCtrl.capsule, ui.dialog);
        ui.open();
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
        getSettings().capsuleMode = modeSelect.value;
        getSettings().capsuleMinimized = false;
        saveSettings();
        syncAllFromSettings();
    });

    langSelect?.addEventListener('change', () => {
        getSettings().bilingualMode = langSelect.value;
        saveSettings();
        ui._syncLangButton?.();
        ui.renderScript?.();
        capsuleCtrl.renderFloatingState(true);
    });

    resetPosBtn?.addEventListener('click', () => {
        const s = getSettings();
        s.capsulePos = null;
        s.capsuleMinimized = false;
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
            syncThemeContrast(capsuleCtrl.capsule, ui.dialog);
            ui.open();
        });
        wandMenu.appendChild(item);
    }

    return syncAllFromSettings;
}

async function init() {
    const ui = new OtomePlayerUI({
        getSettings,
        saveSettings,
    });

    let syncAll = () => {};
    const capsuleCtrl = createFloatingCapsule({
        ui,
        onStateChange: () => syncAll(),
    });

    syncAll = await mountExtensionSettings({ ui, capsuleCtrl });

    const ctx = getContextSafe();
    if (ctx?.eventSource && ctx?.event_types?.APP_READY) {
        ctx.eventSource.on(ctx.event_types.APP_READY, () => syncAll());
    }
    if (ctx?.eventSource && ctx?.event_types?.SETTINGS_UPDATED) {
        ctx.eventSource.on(ctx.event_types.SETTINGS_UPDATED, () => {
            syncThemeContrast(capsuleCtrl.capsule, ui.dialog);
        });
    }
    console.log('[ST-OtomePlayer] initialized');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
