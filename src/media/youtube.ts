import type { Media } from '../api';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()]+/gi;

export interface YouTubeVideoInfo {
    videoId: string;
    url: string;
    thumbnailUrl: string;
    fallbackThumbnailUrl: string;
    title: string;
    isShort: boolean;
    extraNotes: string;
}

export function isYouTubeMedia(media: Pick<Media, 'title' | 'content_type'>): boolean {
    const contentType = (media.content_type || '').trim().toLowerCase();
    if (contentType === 'youtube video') return true;
    return media.title.trim().toLowerCase() === 'youtube';
}

const TRAILING_URL_PUNCTUATION = new Set([')', ',', '.', ';', '!', '?']);
const OUTER_SEPARATORS = new Set([' ', '\t', '\n', '\r', '-', '–', '—', '|', ':', '•']);

function trimTrailingChars(text: string, chars: Set<string>): string {
    let end = text.length;
    while (end > 0 && chars.has(text[end - 1])) {
        end -= 1;
    }
    return text.slice(0, end);
}

export function parseYouTubeUrl(rawUrl: string): { videoId: string; url: string; isShort: boolean } | null {
    const trimmed = trimTrailingChars(rawUrl.trim(), TRAILING_URL_PUNCTUATION);
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (!YOUTUBE_HOSTS.has(host)) {
        return null;
    }

    if (host === 'youtu.be') {
        const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
        if (VIDEO_ID_RE.test(seg)) {
            return {
                videoId: seg,
                url: `https://www.youtube.com/watch?v=${seg}`,
                isShort: false,
            };
        }
        return null;
    }

    const shortsMatch = /^\/shorts\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(parsed.pathname);
    if (shortsMatch) {
        const videoId = shortsMatch[1];
        return {
            videoId,
            url: `https://www.youtube.com/shorts/${videoId}`,
            isShort: true,
        };
    }

    if (parsed.pathname === '/watch') {
        const videoId = parsed.searchParams.get('v') || '';
        if (VIDEO_ID_RE.test(videoId)) {
            return {
                videoId,
                url: `https://www.youtube.com/watch?v=${videoId}`,
                isShort: false,
            };
        }
    }

    return null;
}

function stripOuterSeparators(text: string): string {
    let start = 0;
    let end = text.length;
    while (start < end && OUTER_SEPARATORS.has(text[start])) {
        start += 1;
    }
    while (end > start && OUTER_SEPARATORS.has(text[end - 1])) {
        end -= 1;
    }
    return text.slice(start, end).trim();
}

export function parseYouTubeLogNote(notes: string | null | undefined): YouTubeVideoInfo | null {
    const raw = (notes || '').trim();
    if (!raw) return null;

    URL_IN_TEXT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = URL_IN_TEXT_RE.exec(raw)) !== null) {
        const candidate = match[0];
        const parsed = parseYouTubeUrl(candidate);
        if (!parsed) continue;

        const before = stripOuterSeparators(raw.slice(0, match.index));
        const after = stripOuterSeparators(raw.slice(match.index + candidate.length));
        const title = before || after || parsed.url;
        const extraNotes = before && after ? after : '';

        return {
            videoId: parsed.videoId,
            url: parsed.url,
            thumbnailUrl: `https://i.ytimg.com/vi/${parsed.videoId}/mqdefault.jpg`,
            fallbackThumbnailUrl: `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg`,
            title,
            isShort: parsed.isShort,
            extraNotes,
        };
    }

    return null;
}
