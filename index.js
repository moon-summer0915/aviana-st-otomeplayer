/**
 * SillyTavern 乙抓播放器 & 滚动台本扩展入口
 * 悬浮封面球 + 侧边极简弹台词（不拦截点击）+ 点球展开操作面板
 */
import { formatTime, parseScript } from './parser.js';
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

/**
 * 自动判断当前酒馆主题明暗度，生成高对比、不透字的底色变量
 */
function syncThemeContrast(rootEl, dialogEl) {
    try {
        const bodyColor = getComputedStyle(document.body).color || 'rgb(240, 240, 245)';
        const match = bodyColor.match(/\d+/g);
        const r = Number(match?.[0] ?? 240);
        const g = Number(match?.[1] ?? 240);
        const b = Number(match?.[2] ?? 245);
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
        const isLightTheme = luminance < 140;

        if (isLightTheme) {
            rootEl.style.setProperty('--st-otome-surface', 'rgba(250, 248, 243, 0.94)');
            rootEl.style.setProperty('--st-otome-surface-text', '#1e2028');
            rootEl.style.setProperty('--st-otome-surface-border', 'rgba(130, 110, 75, 0.42)');
            rootEl.style.setProperty('--st-otome-accent', '#9a6b16');
            dialogEl?.style.setProperty('--st-otome-dialog-bg', 'rgba(249, 247, 242, 0.98)');
        } else {
            rootEl.style.setProperty('--st-otome-surface', 'rgba(22, 23, 32, 0.94)');
            rootEl.style.setProperty('--st-otome-surface-text', '#f2f2f7');
            rootEl.style.setProperty('--st-otome-surface-border', 'rgba(192, 132, 252, 0.42)');
            rootEl.style.setProperty('--st-otome-accent', 'var(--SmartThemeQuoteColor, #c084fc)');
            dialogEl?.style.setProperty('--st-otome-dialog-bg', 'rgba(22, 23, 32, 0.97)');
        }
    } catch {
        // ignore
    }
}

function createFloatingOrb({ ui, onStateChange }) {
    const root = document.createElement('div');
    root.id = 'st_otome_capsule';
    root.className = 'st-otome-orb-root is-align-right';

    for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
        root.addEventListener(evt, (e) => e.stopPropagation());
    }

    root.innerHTML = `
        <button type="button" class="st-otome-orb-btn st-otome-touch-btn" data-orb="toggle" title="点击展开控制 / 拖动移动">
            <img class="st-otome-orb-img" data-ref="orbImg" alt="" style="display:none;" />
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
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="lyrics">
                    <i class="fa-solid fa-comment-dots"></i>
                    <span>边栏台词</span>
                </button>
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="open">
                    <i class="fa-solid fa-expand"></i>
                    <span>全屏台本</span>
                </button>
                <button type="button" class="st-otome-panel-foot-btn st-otome-touch-btn" data-orb="hide" title="隐藏悬浮球">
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
    const panelTitle = q('[data-ref="panelTitle"]');
    const panelTime = q('[data-ref="panelTime"]');
    const panelLyricsEl = q('[data-ref="panelLyrics"]');

    const prevBtn = q('[data-orb="prev"]');
    const back5Btn = q('[data-orb="back5"]');
    const playBtn = q('[data-orb="play"]');
    const fwd5Btn = q('[data-orb="fwd5"]');
    const nextBtn = q('[data-orb="next"]');
    const lyricsBtn = q('[data-orb="lyrics"]');
    const openBtn = q('[data-orb="open"]');
    const hideBtn = q('[data-orb="hide"]');

    let expanded = false;

    const setExpanded = (val) => {
        expanded = Boolean(val);
        root.classList.toggle('is-expanded', expanded);
    };

    const updateAlignment = () => {
        const rect = root.getBoundingClientRect();
        const centerX = rect.width ? (rect.left + rect.width / 2) : (window.innerWidth - 33);
        const centerY = rect.height ? (rect.top + rect.height / 2) : 133;

        const isRight = centerX > window.innerWidth * 0.5;
        root.classList.toggle('is-align-right', isRight);
        root.classList.toggle('is-align-left', !isRight);
        root.classList.toggle('is-align-bottom', centerY > window.innerHeight * 0.55);
    };

    const applyPosition = () => {
        const s = getSettings();
        root.classList.toggle('is-hidden', !s.showCapsule);

        if (s.capsulePos && Number.isFinite(s.capsulePos.left) && Number.isFinite(s.capsulePos.top)) {
            const maxLeft = Math.max(8, window.innerWidth - 54);
            const maxTop = Math.max(48, window.innerHeight - 62);
            const clampedLeft = Math.min(maxLeft, Math.max(8, s.capsulePos.left));
            const clampedTop = Math.min(maxTop, Math.max(48, s.capsulePos.top));
            root.style.right = 'auto';
            root.style.bottom = 'auto';
            root.style.left = `${clampedLeft}px`;
            root.style.top = `${clampedTop}px`;
        } else {
            root.style.left = '';
            root.style.bottom = '';
            root.style.right = '10px';
            root.style.top = '110px';
        }

        updateAlignment();
        syncThemeContrast(root, ui.dialog);
    };

    // 自由拖拽封面球
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    orbBtn.addEventListener('pointerdown', (e) => {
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
    window.addEventListener('resize', applyPosition);

    // 点球切换展开/收起
    orbBtn.addEventListener('click', () => {
        if (moved) return;
        updateAlignment();
        setExpanded(!expanded);
    });

    // 点球外空白处自动收起控制面板
    window.addEventListener('pointerdown', (e) => {
        if (expanded && !root.contains(e.target)) {
            setExpanded(false);
        }
    }, { passive: true });

    // 控制面板按钮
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
        if (!player.currentTrack) return ui.open('library');
        player.nextTrack();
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

    // 浮窗台词解析缓存与双端渲染（边栏弹出气泡 + 面板内预览）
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
        mainDiv.className = 'st-otome-float-main';
        mainDiv.textContent = content.main;
        container.appendChild(mainDiv);

        if (content.sub) {
            const subDiv = document.createElement('div');
            subDiv.className = 'st-otome-float-sub';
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

        // 同步小封面
        const coverUrl = state.album?.coverDataUrl || '';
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
            content = { hint: '点击封面球选曲' };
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
                content = { hint: hasPlain ? '纯文本台本 · 点球展开阅读' : '暂无台本 · 点球导入' };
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
                    const sub = (cue.isBilingual && langMode === 'bilingual' && cue.zh) ? cue.zh : '';
                    content = { main, sub };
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
    ui.dialog.addEventListener('close', () => renderFloatingState(true));

    document.body.appendChild(root);
    applyPosition();
    renderFloatingState(true);

    return {
        root,
        applyPosition,
        renderFloatingState,
    };
}

async function mountExtensionSettings({ ui, orbCtrl }) {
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

        orbCtrl.applyPosition();
        orbCtrl.renderFloatingState(true);

        if (capsuleToggle) capsuleToggle.checked = Boolean(s.showCapsule);
        if (floatLyricsToggle) floatLyricsToggle.checked = Boolean(s.showFloatLyrics);
        if (resumeToggle) resumeToggle.checked = Boolean(s.resumePlayback);
        if (langSelect) langSelect.value = s.bilingualMode || 'bilingual';
    };

    syncAllFromSettings();

    openBtn?.addEventListener('click', () => {
        syncThemeContrast(orbCtrl.root, ui.dialog);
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

    langSelect?.addEventListener('change', () => {
        getSettings().bilingualMode = langSelect.value;
        saveSettings();
        ui._syncLangButton?.();
        ui.renderScript?.();
        orbCtrl.renderFloatingState(true);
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
            syncThemeContrast(orbCtrl.root, ui.dialog);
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
    const orbCtrl = createFloatingOrb({
        ui,
        onStateChange: () => syncAll(),
    });

    syncAll = await mountExtensionSettings({ ui, orbCtrl });

    const ctx = getContextSafe();
    if (ctx?.eventSource && ctx?.event_types?.APP_READY) {
        ctx.eventSource.on(ctx.event_types.APP_READY, () => syncAll());
    }
    if (ctx?.eventSource && ctx?.event_types?.SETTINGS_UPDATED) {
        ctx.eventSource.on(ctx.event_types.SETTINGS_UPDATED, () => {
            syncThemeContrast(orbCtrl.root, ui.dialog);
        });
    }
    console.log('[ST-OtomePlayer] initialized');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
