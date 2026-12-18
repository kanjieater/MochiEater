import { describe, expect, it } from 'vitest';
import { isYouTubeMedia, parseYouTubeLogNote, parseYouTubeUrl } from '../../../src/media/youtube';

describe('youtube media helpers', () => {
    it('identifies YouTube media by content_type or title', () => {
        expect(isYouTubeMedia({ title: 'YouTube', content_type: 'Unknown' })).toBe(true);
        expect(isYouTubeMedia({ title: 'Anything', content_type: 'Youtube Video' })).toBe(true);
        expect(isYouTubeMedia({ title: 'Anime Show', content_type: 'Anime' })).toBe(false);
    });

    it('parses watch, shorts, and youtu.be URLs and rejects invalid ones', () => {
        expect(parseYouTubeUrl('https://www.youtube.com/watch?v=BH_n_DbOX6I&t=12s')).toEqual({
            videoId: 'BH_n_DbOX6I',
            url: 'https://www.youtube.com/watch?v=BH_n_DbOX6I',
            isShort: false,
        });
        expect(parseYouTubeUrl('https://www.youtube.com/shorts/p3U2GZwUA14')).toEqual({
            videoId: 'p3U2GZwUA14',
            url: 'https://www.youtube.com/shorts/p3U2GZwUA14',
            isShort: true,
        });
        expect(parseYouTubeUrl('https://youtu.be/8TSvw628sE4')).toEqual({
            videoId: '8TSvw628sE4',
            url: 'https://www.youtube.com/watch?v=8TSvw628sE4',
            isShort: false,
        });
        expect(parseYouTubeUrl('https://evil-youtube.com/watch?v=BH_n_DbOX6I')).toBeNull();
        expect(parseYouTubeUrl('https://www.youtube.com/shorts/')).toBeNull();
        expect(parseYouTubeUrl('https://www.youtube.com/watch?v=short')).toBeNull();
    });

    it('extracts title, thumbnail, canonical URL, and extra notes from log notes', () => {
        const parsed = parseYouTubeLogNote(
            '初心者向けキャラクターイラスト | はじめてのCLIP STUDIO PAINT — https://www.youtube.com/watch?v=BH_n_DbOX6I',
        );
        expect(parsed).toEqual({
            videoId: 'BH_n_DbOX6I',
            url: 'https://www.youtube.com/watch?v=BH_n_DbOX6I',
            thumbnailUrl: 'https://i.ytimg.com/vi/BH_n_DbOX6I/mqdefault.jpg',
            fallbackThumbnailUrl: 'https://i.ytimg.com/vi/BH_n_DbOX6I/hqdefault.jpg',
            title: '初心者向けキャラクターイラスト | はじめてのCLIP STUDIO PAINT',
            isShort: false,
            extraNotes: '',
        });

        const bareUrl = parseYouTubeLogNote('https://www.youtube.com/watch?v=dr6bu5tChKU');
        expect(bareUrl?.title).toBe('https://www.youtube.com/watch?v=dr6bu5tChKU');
        expect(bareUrl?.videoId).toBe('dr6bu5tChKU');

        const shortNote = parseYouTubeLogNote('ワコム ｜基本のキ:01 — https://www.youtube.com/shorts/YdLmCwIBHGE');
        expect(shortNote?.isShort).toBe(true);
        expect(shortNote?.title).toBe('ワコム ｜基本のキ:01');

        expect(parseYouTubeLogNote('YouTube (2 videos)')).toBeNull();
        expect(parseYouTubeLogNote('')).toBeNull();
    });
});
