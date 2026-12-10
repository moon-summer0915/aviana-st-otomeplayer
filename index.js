/**
 * SillyTavern 乙抓播放器 & 滚动台本扩展入口
 * 含：悬浮控制胶囊 + 实时浮窗台词 + 扩展设置同步
 */
import { parseScript } from './parser.js';
import { player } from './player.js';
import { OtomePlayerUI } from './ui.js';

const EXTENSION_KEY = 'st_otome_player';

const DEFAULT_SETTINGS = {
    showCapsule: true,
    showFloatLyrics: true,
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

function createFloatingCapsule({ ui, onToggleLyrics, onHide }) {
    const capsule = document.createElement('div');
    capsule.id = 'st_otome_capsule';
    capsule.className = 'st-otome-capsule';

    for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
        capsule.addEventListener(evt, (e) => e.stopPropagation());
    }

    capsule.innerHTML = `
        <div class="st-otome-capsule-bar">
            <button type="button" class="st-otome-capsule-main st-otome-touch-btn" title="打开播放器">
                <span class="st-otome-capsule-icon"><i class="fa-solid fa-headphones"></i></span>
                <span class="st-otome-capsule-text">乙抓播放器</span>
            </button>
            <button type="button" class="st-otome-capsule-btn st-otome-touch-btn" data-cap="lyrics" title="开关浮窗台词">
                <i class="fa-solid fa-comment-dots"></i>
            </button>
            <button type="button" class="st-otome-capsule-btn st-otome-touch-btn" data-cap="play" title="播放/暂停">
                <i class="fa-solid fa-play"></i>
            </button>
            <button type="button" class="st-otome-capsule-btn st-otome-touch-btn" data-cap="hide" title="隐藏悬浮窗">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        <div class="st-otome-float-lyrics st-otome-touch-btn" data-ref="floatLyrics"></div>
    `;

    const mainBtn = capsule.querySelector('.st-otome-capsule-main');
    const textEl = capsule.querySelector('.st-otome-capsule-text');
    const lyricsBtn = capsule.querySelector('[data-cap="lyrics"]');
    const playBtn = capsule.querySelector('[data-cap="play"]');
    const hideBtn = capsule.querySelector('[data-cap="hide"]');
    const floatLyricsEl = capsule.querySelector('[data-ref="floatLyrics"]');

    const applyPosition = () => {
        const pos = getSettings().capsulePos;
        if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
            const maxLeft = Math.max(8, window.innerWidth - 180);
            const maxTop = Math.max(8, window.innerHeight - 90);
            capsule.style.right = 'auto';
            capsule.style.bottom = 'auto';
            capsule.style.left = `${Math.min(maxLeft, Math.max(8, pos.left))}px`;
            capsule.style.top = `${Math.min(maxTop, Math.max(8, pos.top))}px`;
        } else {
            capsule.style.left = '';
            capsule.style.top = '';
            capsule.style.right = '';
            capsule.style.bottom = '';
        }
    };
    applyPosition();

    // 手机触控拖拽（不误触点击）
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    capsule.addEventListener('pointerdown', (e) => {
        if (e.target.closest('[data-cap]')) return;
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
        const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + dx));
        const nextTop = Math.min(maxTop, Math.max(8, origTop + dy));

        capsule.style.right = 'auto';
        capsule.style.bottom = 'auto';
        capsule.style.left = `${nextLeft}px`;
        capsule.style.top = `${nextTop}px`;
    });

    const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
            const rect = capsule.getBoundingClientRect();
            const s = getSettings();
            s.capsulePos = { left: Math.round(rect.left), top: Math.round(rect.top) };
            saveSettings();
            setTimeout(() => { moved = false; }, 60);
        }
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

    mainBtn.addEventListener('click', () => {
        if (moved) return;
        ui.open();
    });

    floatLyricsEl.addEventListener('click', () => {
        if (moved) return;
        ui.open(player.currentTrack ? 'player' : 'library');
    });

    lyricsBtn.addEventListener('click', () => {
        onToggleLyrics();
    });

    playBtn.addEventListener('click', () => {
        if (!player.currentTrack) {
            ui.open('library');
            return;
        }
        player.togglePlay();
    });

    hideBtn.addEventListener('click', () => {
        onHide();
    });

    // 浮窗台词解析缓存与刷新
    let cachedScriptKey = '';
    let cachedParsed = { timed: false, cues: [], plainLines: [] };
    let lastRenderSig = '';

    const renderFloatingLyrics = (force = false) => {
        const state = player.getState();
        const s = getSettings();
        const showLyrics = Boolean(s.showFloatLyrics);
        const langMode = s.bilingualMode || 'bilingual';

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

    player.subscribe((_type, state) => {
        capsule.classList.toggle('is-playing', state.isPlaying);
        textEl.textContent = state.track ? state.track.title : '乙抓播放器';
        playBtn.innerHTML = state.isPlaying
            ? '<i class="fa-solid fa-pause"></i>'
            : '<i class="fa-solid fa-play"></i>';
        renderFloatingLyrics(false);
    });

    ui.dialog.addEventListener('close', () => {
        renderFloatingLyrics(true);
    });

    document.body.appendChild(capsule);
    renderFloatingLyrics(true);

    return {
        capsule,
        applyPosition,
        renderFloatingLyrics,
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
    const langSelect = document.querySelector('#st_otome_default_bilingual');
    const resetPosBtn = document.querySelector('#st_otome_reset_capsule_btn');

    const syncAllFromSettings = () => {
        const s = getSettings();
        player.resumeEnabled = Boolean(s.resumePlayback);

        capsuleCtrl.capsule.classList.toggle('is-hidden', !s.showCapsule);
        capsuleCtrl.applyPosition();
        capsuleCtrl.renderFloatingLyrics(true);

        if (capsuleToggle) capsuleToggle.checked = Boolean(s.showCapsule);
        if (floatLyricsToggle) floatLyricsToggle.checked = Boolean(s.showFloatLyrics);
        if (resumeToggle) resumeToggle.checked = Boolean(s.resumePlayback);
        if (langSelect) langSelect.value = s.bilingualMode || 'bilingual';
    };

    syncAllFromSettings();

    openBtn?.addEventListener('click', () => ui.open());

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

    langSelect?.addEventListener('change', () => {
        getSettings().bilingualMode = langSelect.value;
        saveSettings();
        ui._syncLangButton?.();
        ui.renderScript?.();
        capsuleCtrl.renderFloatingLyrics(true);
    });

    resetPosBtn?.addEventListener('click', () => {
        const s = getSettings();
        s.capsulePos = null;
        s.showCapsule = true;
        s.showFloatLyrics = true;
        saveSettings();
        syncAllFromSettings();
    });

    // 在酒馆输入栏左侧魔法棒扩展菜单中也增加快捷入口
    const wandMenu = document.querySelector('#extensionsMenu');
    if (wandMenu && !document.querySelector('#st_otome_wand_item')) {
        const item = document.createElement('div');
        item.id = 'st_otome_wand_item';
        item.className = 'list-group-item flex-container flexGap5 interactable st-otome-touch-btn';
        item.innerHTML = '<i class="fa-solid fa-headphones"></i><span>乙抓播放器</span>';
        item.addEventListener('click', () => ui.open());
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
        onToggleLyrics: () => {
            const s = getSettings();
            s.showFloatLyrics = !s.showFloatLyrics;
            saveSettings();
            syncAll();
        },
        onHide: () => {
            getSettings().showCapsule = false;
            saveSettings();
            syncAll();
        },
    });

    syncAll = await mountExtensionSettings({ ui, capsuleCtrl });

    const ctx = getContextSafe();
    if (ctx?.eventSource && ctx?.event_types?.APP_READY) {
        ctx.eventSource.on(ctx.event_types.APP_READY, () => syncAll());
    }
    console.log('[ST-OtomePlayer] initialized');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
