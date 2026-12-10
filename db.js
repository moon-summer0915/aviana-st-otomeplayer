/**
 * IndexedDB 持久化与临时直连存储模块
 * 严格分离音轨元数据与音频二进制 Blob，并分别存储日文/中文自定义字体。
 */

const DB_NAME = 'ST_OtomePlayer_DB';
const DB_VERSION = 1;

const STORE_ALBUMS = 'albums';
const STORE_TRACKS = 'tracks';
const STORE_BLOBS = 'audioBlobs';

/** 临时直连音轨仅存内存，刷新/关闭即释放，不写入 IndexedDB */
const tempTracksMap = new Map();
const tempBlobsMap = new Map();

let dbPromise = null;

function getFontKey(slot = 'ja') {
    return slot === 'zh' ? '__custom_font_blob___zh' : '__custom_font_blob___ja';
}

export function generateId(prefix = 'id') {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}_${crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(STORE_ALBUMS)) {
                db.createObjectStore(STORE_ALBUMS, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(STORE_TRACKS)) {
                const trackStore = db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
                trackStore.createIndex('albumId', 'albumId', { unique: false });
            }
            if (!db.objectStoreNames.contains(STORE_BLOBS)) {
                db.createObjectStore(STORE_BLOBS, { keyPath: 'trackId' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            dbPromise = null;
            reject(req.error || new Error('无法打开 IndexedDB'));
        };
    });
    return dbPromise;
}

function reqToPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function txDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务已中止'));
    });
}

/**
 * 使用 Canvas 将封面图等比压缩至最长边不超过 maxSize（默认 240px）
 */
export async function compressCoverImage(file, maxSize = 240) {
    const objectUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('封面图片解析失败'));
            el.src = objectUrl;
        });

        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        return canvas.toDataURL('image/jpeg', 0.82);
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

/* ==================== 专辑操作 ==================== */

export async function getAllAlbums() {
    const db = await openDB();
    const tx = db.transaction(STORE_ALBUMS, 'readonly');
    const list = await reqToPromise(tx.objectStore(STORE_ALBUMS).getAll());
    list.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
    return list;
}

export async function ensureDefaultAlbum() {
    const albums = await getAllAlbums();
    if (albums.length > 0) return albums;
    const defaultAlbum = {
        id: generateId('album'),
        name: '默认音声碟片',
        coverDataUrl: null,
        sortOrder: 0,
        createdAt: Date.now(),
    };
    await saveAlbum(defaultAlbum);
    return [defaultAlbum];
}

export async function saveAlbum(album) {
    const db = await openDB();
    const tx = db.transaction(STORE_ALBUMS, 'readwrite');
    tx.objectStore(STORE_ALBUMS).put(album);
    await txDone(tx);
    return album;
}

export async function deleteAlbum(albumId) {
    for (const [id, track] of tempTracksMap.entries()) {
        if (track.albumId === albumId) {
            tempTracksMap.delete(id);
            tempBlobsMap.delete(id);
        }
    }

    const db = await openDB();
    const readTx = db.transaction(STORE_TRACKS, 'readonly');
    const idx = readTx.objectStore(STORE_TRACKS).index('albumId');
    const tracks = await reqToPromise(idx.getAll(albumId));

    const tx = db.transaction([STORE_ALBUMS, STORE_TRACKS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_ALBUMS).delete(albumId);
    const trackStore = tx.objectStore(STORE_TRACKS);
    const blobStore = tx.objectStore(STORE_BLOBS);
    for (const t of tracks) {
        trackStore.delete(t.id);
        blobStore.delete(t.id);
    }
    await txDone(tx);
}

/* ==================== 音轨操作 ==================== */

export async function getTracksByAlbum(albumId) {
    const db = await openDB();
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    const idx = tx.objectStore(STORE_TRACKS).index('albumId');
    const idbTracks = await reqToPromise(idx.getAll(albumId));

    const tempTracks = [];
    for (const t of tempTracksMap.values()) {
        if (t.albumId === albumId) tempTracks.push(t);
    }

    const merged = [...idbTracks, ...tempTracks];
    merged.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
    return merged;
}

export async function getAllTrackCountsByAlbum() {
    const db = await openDB();
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    const idbTracks = await reqToPromise(tx.objectStore(STORE_TRACKS).getAll());
    const counts = new Map();
    for (const t of idbTracks) {
        counts.set(t.albumId, (counts.get(t.albumId) || 0) + 1);
    }
    for (const t of tempTracksMap.values()) {
        counts.set(t.albumId, (counts.get(t.albumId) || 0) + 1);
    }
    return counts;
}

export async function importTrack({ albumId, file, title, sortOrder = 0, mode = 'idb' }) {
    const cleanTitle = title || file.name.replace(/\.[^.]+$/, '');
    const track = {
        id: generateId('trk'),
        albumId,
        title: cleanTitle,
        fileName: file.name,
        duration: 0,
        lastTime: 0,
        sortOrder,
        storageMode: mode,
        scriptRaw: '',
        scriptFormat: 'txt',
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };

    if (mode === 'temp') {
        tempTracksMap.set(track.id, track);
        tempBlobsMap.set(track.id, file);
        return track;
    }

    const db = await openDB();
    const tx = db.transaction([STORE_TRACKS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_TRACKS).put(track);
    tx.objectStore(STORE_BLOBS).put({
        trackId: track.id,
        blob: file,
        mimeType: file.type || 'audio/mpeg',
        size: file.size || 0,
    });
    await txDone(tx);
    return track;
}

export async function updateTrackMeta(track) {
    track.updatedAt = Date.now();
    if (track.storageMode === 'temp') {
        tempTracksMap.set(track.id, track);
        return track;
    }
    const db = await openDB();
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    tx.objectStore(STORE_TRACKS).put(track);
    await txDone(tx);
    return track;
}

export async function saveTrackOrders(tracks) {
    const idbList = [];
    for (let i = 0; i < tracks.length; i++) {
        tracks[i].sortOrder = i;
        if (tracks[i].storageMode === 'temp') {
            tempTracksMap.set(tracks[i].id, tracks[i]);
        } else {
            idbList.push(tracks[i]);
        }
    }
    if (idbList.length === 0) return;
    const db = await openDB();
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const store = tx.objectStore(STORE_TRACKS);
    for (const t of idbList) {
        store.put(t);
    }
    await txDone(tx);
}

export async function getAudioBlob(trackId) {
    if (tempBlobsMap.has(trackId)) {
        return tempBlobsMap.get(trackId);
    }
    const db = await openDB();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const record = await reqToPromise(tx.objectStore(STORE_BLOBS).get(trackId));
    return record?.blob || null;
}

export async function deleteTrack(track) {
    if (track.storageMode === 'temp') {
        tempTracksMap.delete(track.id);
        tempBlobsMap.delete(track.id);
        return;
    }
    const db = await openDB();
    const tx = db.transaction([STORE_TRACKS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_TRACKS).delete(track.id);
    tx.objectStore(STORE_BLOBS).delete(track.id);
    await txDone(tx);
}

/* ==================== 自定义字体 Blob 存储（分日文 / 中文槽位） ==================== */

export async function saveCustomFontBlob(file, slot = 'ja') {
    const key = getFontKey(slot);
    const db = await openDB();
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).put({
        trackId: key,
        blob: file,
        fileName: file.name,
        mimeType: file.type || 'font/woff2',
        size: file.size || 0,
    });
    await txDone(tx);
    return {
        fileName: file.name,
        size: file.size || 0,
    };
}

export async function getCustomFontBlob(slot = 'ja') {
    const key = getFontKey(slot);
    const db = await openDB();
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const record = await reqToPromise(tx.objectStore(STORE_BLOBS).get(key));
    return record?.blob ? record : null;
}

export async function deleteCustomFontBlob(slot = 'ja') {
    const key = getFontKey(slot);
    const db = await openDB();
    const tx = db.transaction(STORE_BLOBS, 'readwrite');
    tx.objectStore(STORE_BLOBS).delete(key);
    await txDone(tx);
}
