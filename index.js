/**
 * SillyTavern 乙抓播放器 & 滚动台本扩展入口
 */
import { player } from './player.js';
import { OtomePlayerUI } from './ui.js';

const EXTENSION_KEY = 'st_otome_player';

const DEFAULT_SETTINGS = {
    showCapsule: true,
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

function createFloatingCapsule({ ui, onHide }) {
    const capsule = document.createElement('div');
    capsule.id = 'st_otome_capsule';
    capsule.className = 'st-otome-capsule';

    for (const evt of ['pointerdown', 'touchstart', 'mousedown', 'click']) {
        capsule.addEventListener(evt, (e) => e.stopPropagation());
    }

    capsule.innerHTML = `
        <button type="button" class="st-otome-capsule-main st-otome-touch-btn" title="打开播放器">
            <span class="st-otome-capsule-icon"><i class="fa-solid fa-headphones"></i></span>
            <span class="st-otome-capsule-text">乙抓播放器</span>
        </button>
        <button type="button" class="st-otome-capsule-btn st-otome-touch-btn" data-cap="play" title="播放/暂停">
            <i class="fa-solid fa-play"></i>
        </button>
        <button type="button" class="st-otome-capsule-btn st-otome-touch-btn" data-cap="hide" title="隐藏悬浮胶囊">
            <i class="fa-solid fa-xmark"></i>
        </button>
    `;

    const mainBtn = capsule.querySelector('.st-otome-capsule-main');
    const textEl = capsule.querySelector('.st-otome-capsule-text');
    const playBtn = capsule.querySelector('[data-cap="play"]');
    const hideBtn = capsule.querySelector('[data-cap="hide"]');

    // 恢复上次拖拽位置
    const pos = getSettings().capsulePos;
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
        capsule.style.right = 'auto';
        capsule.style.bottom = 'auto';
        capsule.style.left = `${Math.min(window.innerWidth - 90, Math.max(8, pos.left))}px`;
        capsule.style.top = `${Math.min(window.innerHeight - 48, Math.max(8, pos.top))}px`;
    }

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

    // 与播放器状态同步
    player.subscribe((_type, state) => {
        capsule.classList.toggle('is-playing', state.isPlaying);
        textEl.textContent = state.track ? state.track.title : '乙抓播放器';
        playBtn.innerHTML = state.isPlaying
            ? '<i class="fa-solid fa-pause"></i>'
            : '<i class="fa-solid fa-play"></i>';
    });

    document.body.appendChild(capsule);
    return capsule;
}

async function mountExtensionSettings({ ui, capsule }) {
    const htmlUrl = new URL('./settings.html', import.meta.url);
    const html = await fetch(htmlUrl).then((r) => r.text());

    const container = document.querySelector('#extensions_settings2')
        || document.querySelector('#extensions_settings');
    if (container && !document.querySelector('#st_otome_settings')) {
        container.insertAdjacentHTML('beforeend', html);
    }

    const s = getSettings();
    player.resumeEnabled = Boolean(s.resumePlayback);

    const openBtn = document.querySelector('#st_otome_open_btn');
    const capsuleToggle = document.querySelector('#st_otome_capsule_toggle');
    const resumeToggle = document.querySelector('#st_otome_resume_toggle');
    const langSelect = document.querySelector('#st_otome_default_bilingual');

    const syncCapsuleVisibility = () => {
        const show = Boolean(getSettings().showCapsule);
        capsule.classList.toggle('is-hidden', !show);
        if (capsuleToggle) capsuleToggle.checked = show;
    };

    syncCapsuleVisibility();

    openBtn?.addEventListener('click', () => ui.open());

    if (capsuleToggle) {
        capsuleToggle.checked = Boolean(s.showCapsule);
        capsuleToggle.addEventListener('change', () => {
            getSettings().showCapsule = capsuleToggle.checked;
            saveSettings();
            syncCapsuleVisibility();
        });
    }

    if (resumeToggle) {
        resumeToggle.checked = Boolean(s.resumePlayback);
        resumeToggle.addEventListener('change', () => {
            const val = resumeToggle.checked;
            getSettings().resumePlayback = val;
            player.resumeEnabled = val;
            saveSettings();
        });
    }

    if (langSelect) {
        langSelect.value = s.bilingualMode || 'bilingual';
        langSelect.addEventListener('change', () => {
            getSettings().bilingualMode = langSelect.value;
            saveSettings();
            ui._syncLangButton?.();
            ui.renderScript?.();
        });
    }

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

    return syncCapsuleVisibility;
}

async function init() {
    const ui = new OtomePlayerUI({
        getSettings,
        saveSettings,
    });

    let syncCapsule = () => {};
    const capsule = createFloatingCapsule({
        ui,
        onHide: () => {
            getSettings().showCapsule = false;
            saveSettings();
            syncCapsule();
        },
    });

    syncCapsule = await mountExtensionSettings({ ui, capsule });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}