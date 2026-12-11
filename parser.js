/**
 * 台本解析与导出模块
 * 支持 .lrc / .srt / .vtt / .txt（含 `时间起~时间止` 汉化格式），支持双语识别与导出标准 LRC。
 */

const KANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/;

// 匹配行首的时间段：`00:12~00:18`、`0:12～0:18`、`[00:12-00:18]`、`01:02:15~01:02:20` 等（可选同行后续台词）
const TIME_RANGE_LINE_REGEX = /^\s*[\[(（【]?\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*(?:[~～\-－—–→]|-->)+\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*[\])）】]?(?:\s+(.*))?$/;

export function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatLrcTag(seconds) {
    const safe = Math.max(0, Number(seconds) || 0);
    let totalCs = Math.round(safe * 100);
    const cs = totalCs % 100;
    totalCs = Math.floor(totalCs / 100);
    const s = totalCs % 60;
    const m = Math.floor(totalCs / 60);
    return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

export function detectScriptFormat(fileName = '', rawText = '') {
    const ext = fileName.split('.').pop()?.toLowerCase();
    if (ext === 'lrc' || ext === 'srt' || ext === 'vtt') {
        return ext;
    }
    const trimmed = (rawText || '').trim();
    if (/^WEBVTT\b/i.test(trimmed)) return 'vtt';
    if (/\d{1,2}:\d{2}:\d{2}[.,]\d{2,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[.,]\d{2,3}/.test(trimmed)) {
        return trimmed.includes(',') ? 'srt' : 'vtt';
    }
    if (/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(trimmed)) return 'lrc';

    // 即使文件后缀是 .txt，若内容包含两行以上 `时间起~时间止` 则按时间段台本识别
    const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
    let rangeCount = 0;
    for (const line of lines) {
        if (TIME_RANGE_LINE_REGEX.test(line)) {
            rangeCount++;
            if (rangeCount >= 1) return 'range-txt';
        }
    }
    return 'txt';
}

function assignLanguages(partA, partB) {
    const a = (partA || '').trim();
    const b = (partB || '').trim();
    if (!a && !b) return { isBilingual: false, ja: '', zh: '', primary: '', secondary: '' };
    if (!b) return { isBilingual: false, ja: a, zh: a, primary: a, secondary: '' };
    if (!a) return { isBilingual: false, ja: b, zh: b, primary: b, secondary: '' };

    const aHasKana = KANA_REGEX.test(a);
    const bHasKana = KANA_REGEX.test(b);

    if (aHasKana && !bHasKana) {
        return { isBilingual: true, ja: a, zh: b, primary: a, secondary: b };
    }
    if (bHasKana && !aHasKana) {
        return { isBilingual: true, ja: b, zh: a, primary: b, secondary: a };
    }
    return { isBilingual: true, ja: a, zh: b, primary: a, secondary: b };
}

function splitInlineBilingual(text) {
    const clean = (text || '').trim();
    if (!clean) return assignLanguages('', '');

    const sepPatterns = [/\s+\/\/\s+/, /\s+\/\s+/, /\s*／\s*/, /\s*[|｜]\s*/];
    for (const pat of sepPatterns) {
        const parts = clean.split(pat).map((s) => s.trim()).filter(Boolean);
        if (parts.length === 2) {
            return assignLanguages(parts[0], parts[1]);
        }
    }

    const slashIdx = clean.indexOf('/');
    if (slashIdx > 0 && slashIdx < clean.length - 1) {
        const left = clean.slice(0, slashIdx).trim();
        const right = clean.slice(slashIdx + 1).trim();
        if (left && right && (KANA_REGEX.test(left) || KANA_REGEX.test(right))) {
            return assignLanguages(left, right);
        }
    }

    return assignLanguages(clean, '');
}

function buildCueFromLines(time, endTime, textLines, { smartMergeSameLang = false } = {}) {
    const lines = textLines.map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    if (lines.length >= 2) {
        if (smartMergeSameLang) {
            const hasKana = lines.some((l) => KANA_REGEX.test(l));
            const hasNonKana = lines.some((l) => !KANA_REGEX.test(l));
            if (hasKana && hasNonKana) {
                const jaPart = lines.filter((l) => KANA_REGEX.test(l)).join(' ');
                const zhPart = lines.filter((l) => !KANA_REGEX.test(l)).join(' ');
                return { time, endTime, ...assignLanguages(jaPart, zhPart) };
            }
            // 同语言多行（例如纯中文两行分段）保持合并，避免在仅看中文/日文时丢失其中一行
            const merged = lines.join(' ');
            return { time, endTime, ...splitInlineBilingual(merged) };
        }
        const lang = assignLanguages(lines[0], lines.slice(1).join(' '));
        return { time, endTime, ...lang };
    }
    const lang = splitInlineBilingual(lines[0]);
    return { time, endTime, ...lang };
}

function parseTimestampToSeconds(ts) {
    const normalized = ts.trim().replace(',', '.');
    const parts = normalized.split(':');
    if (parts.length === 3) {
        return (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
    }
    if (parts.length === 2) {
        return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
    }
    return 0;
}

function parseLrc(rawText) {
    const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
    let offsetSec = 0;
    const rawEntries = [];

    const tagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const offsetRegex = /^\[offset:\s*([+-]?\d+)\s*\]$/i;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        const offMatch = trimmed.match(offsetRegex);
        if (offMatch) {
            offsetSec = (Number(offMatch[1]) || 0) / 1000;
            continue;
        }

        const tags = [];
        let match;
        tagRegex.lastIndex = 0;
        while ((match = tagRegex.exec(trimmed)) !== null) {
            const min = Number(match[1]) || 0;
            const sec = Number(match[2]) || 0;
            const fracStr = match[3] || '0';
            const frac = fracStr.length === 3 ? Number(fracStr) / 1000 : Number(fracStr) / Math.pow(10, fracStr.length);
            tags.push(min * 60 + sec + frac);
        }

        if (tags.length === 0) continue;
        const content = trimmed.replace(tagRegex, '').trim();
        if (!content) continue;

        for (const t of tags) {
            rawEntries.push({
                time: Math.max(0, t + offsetSec),
                text: content,
            });
        }
    }

    rawEntries.sort((a, b) => a.time - b.time);

    const cues = [];
    for (let i = 0; i < rawEntries.length; i++) {
        const curr = rawEntries[i];
        const next = rawEntries[i + 1];
        if (next && Math.abs(next.time - curr.time) <= 0.08) {
            const cue = buildCueFromLines(curr.time, null, [curr.text, next.text]);
            if (cue) cues.push(cue);
            i++;
        } else {
            const cue = buildCueFromLines(curr.time, null, [curr.text]);
            if (cue) cues.push(cue);
        }
    }
    return cues;
}

function parseSrtOrVtt(rawText) {
    const cleaned = rawText
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .replace(/^WEBVTT[^\n]*\n+/i, '');

    const blocks = cleaned.split(/\n{2,}/);
    const cues = [];
    const arrowRegex = /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})/;

    for (const block of blocks) {
        const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0) continue;
        if (/^(NOTE|STYLE|REGION)\b/i.test(lines[0])) continue;

        const timeLineIdx = lines.findIndex((l) => arrowRegex.test(l));
        if (timeLineIdx === -1) continue;

        const match = lines[timeLineIdx].match(arrowRegex);
        const start = parseTimestampToSeconds(match[1]);
        const end = parseTimestampToSeconds(match[2]);

        const textLines = lines
            .slice(timeLineIdx + 1)
            .map((l) => l.replace(/<[^>]+>/g, '').trim())
            .filter(Boolean);

        const cue = buildCueFromLines(start, end, textLines, { smartMergeSameLang: true });
        if (cue) cues.push(cue);
    }

    cues.sort((a, b) => a.time - b.time);
    return cues;
}

function parseTimeRangeTxt(rawText) {
    const lines = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const cues = [];
    let current = null;

    const flush = () => {
        if (!current) return;
        const cue = buildCueFromLines(current.start, current.end, current.lines, { smartMergeSameLang: true });
        if (cue) cues.push(cue);
        current = null;
    };

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        const m = line.match(TIME_RANGE_LINE_REGEX);
        if (m) {
            flush();
            current = {
                start: parseTimestampToSeconds(m[1]),
                end: parseTimestampToSeconds(m[2]),
                lines: m[3] ? [m[3].trim()] : [],
            };
        } else if (current) {
            current.lines.push(line);
        }
    }
    flush();

    cues.sort((a, b) => a.time - b.time);
    return cues;
}

/**
 * 解析台本主入口
 * 返回 { format, timed, cues, plainLines }
 */
export function parseScript(rawText = '', format = 'txt') {
    const text = (rawText || '').trim();
    if (!text) {
        return { format: 'txt', timed: false, cues: [], plainLines: [] };
    }

    // 即便传入 format === 'txt'，也用内容再次探测，确保带有时间段的 .txt 也能自动识别
    const effectiveFormat = (!format || format === 'txt')
        ? detectScriptFormat('', text)
        : format;

    if (effectiveFormat === 'lrc') {
        const cues = parseLrc(text);
        if (cues.length > 0) {
            return { format: 'lrc', timed: true, cues, plainLines: [] };
        }
    }

    if (effectiveFormat === 'srt' || effectiveFormat === 'vtt') {
        const cues = parseSrtOrVtt(text);
        if (cues.length > 0) {
            return { format: effectiveFormat, timed: true, cues, plainLines: [] };
        }
    }

    if (effectiveFormat === 'range-txt') {
        const cues = parseTimeRangeTxt(text);
        if (cues.length > 0) {
            return { format: 'range-txt', timed: true, cues, plainLines: [] };
        }
    }

    const plainLines = text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => l.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, '').trim())
        .filter(Boolean);

    return {
        format: 'txt',
        timed: false,
        cues: [],
        plainLines,
    };
}

/**
 * 将纯文本拆分为打轴草稿行（自动识别是否已含双语分隔）
 */
export function prepareTimingLines(rawText = '') {
    const lines = rawText
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => l.replace(/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*/, '').trim())
        .filter((l) => l && !TIME_RANGE_LINE_REGEX.test(l));

    return lines.map((line) => {
        const lang = splitInlineBilingual(line);
        return {
            time: null,
            raw: line,
            ...lang,
        };
    });
}

/**
 * 将打轴完成后的条目或已解析 cues 导出为标准 LRC 字符串
 */
export function exportToLrc(items = []) {
    const valid = items
        .filter((item) => Number.isFinite(item.time) && item.time >= 0)
        .sort((a, b) => a.time - b.time);

    return valid
        .map((item) => {
            const tag = formatLrcTag(item.time);
            const rawContent = item.isBilingual
                ? `${item.ja} / ${item.zh}`
                : (item.primary || item.raw || '');
            const cleanContent = rawContent.replace(/\r?\n+/g, ' ').trim();
            return `${tag}${cleanContent}`;
        })
        .join('\n');
}
