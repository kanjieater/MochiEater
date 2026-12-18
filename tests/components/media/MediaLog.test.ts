import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaLog } from '../../../src/media/MediaLog';
import * as api from '../../../src/api';
import { showLogActivityModal } from '../../../src/activity_modal';
import { customConfirm } from '../../../src/modal_base';

vi.mock('../../../src/api', () => ({
    deleteLog: vi.fn(),
}));

vi.mock('../../../src/activity_modal', () => ({
    showLogActivityModal: vi.fn(),
}));

vi.mock('../../../src/modal_base', () => ({
    customConfirm: vi.fn(),
}));

describe('MediaLog', () => {
    let container: HTMLElement;

    beforeEach(() => {
        container = document.createElement('div');
        vi.clearAllMocks();
    });

    it('renders an empty state when there are no logs', () => {
        new MediaLog(container, []).render();
        expect(container.textContent).toContain('No activity logs found for this media.');
    });

    it('renders duration, characters, and dispatches activity-updated after edit success', async () => {
        const dispatchSpy = vi.fn();
        container.addEventListener('activity-updated', dispatchSpy);
        vi.mocked(showLogActivityModal).mockResolvedValue(true);

        const logs = [{
            id: 1,
            title: 'Test Media',
            media_id: 1,
            activity_type: 'Reading',
            language: 'Japanese',
            date: '2024-03-01',
            duration_minutes: 30,
            characters: 1200,
        }] as unknown as api.ActivitySummary[];

        new MediaLog(container, logs).render();

        expect(container.textContent).toContain('30 Minutes');
        expect(container.textContent).toContain('1,200 chars');
        expect(container.textContent).toContain('|');
        const item = container.querySelector('.media-detail-log-item') as HTMLElement;
        expect(item.dataset.durationMinutes).toBe('30');
        expect(item.dataset.characters).toBe('1200');

        (container.querySelector('.edit-log-btn') as HTMLButtonElement).click();

        await vi.waitFor(() => {
            expect(showLogActivityModal).toHaveBeenCalledWith(logs[0].media_id, logs[0]);
            expect(dispatchSpy).toHaveBeenCalled();
        });
    });

    it('deletes a log after confirmation and dispatches activity-updated', async () => {
        const dispatchSpy = vi.fn();
        container.addEventListener('activity-updated', dispatchSpy);
        vi.mocked(customConfirm).mockResolvedValue(true);

        const logs = [{
            id: 5,
            title: 'Delete Me',
            media_id: 1,
            activity_type: 'Reading',
            language: 'Japanese',
            date: '2024-03-01',
            duration_minutes: 0,
            characters: 0,
        }] as unknown as api.ActivitySummary[];

        new MediaLog(container, logs).render();
        (container.querySelector('.delete-log-btn') as HTMLButtonElement).click();

        await vi.waitFor(() => {
            expect(customConfirm).toHaveBeenCalled();
            expect(api.deleteLog).toHaveBeenCalledWith(5);
            expect(dispatchSpy).toHaveBeenCalled();
        });
    });

    it('does not delete a log when confirmation is cancelled', async () => {
        vi.mocked(customConfirm).mockResolvedValue(false);

        const logs = [{
            id: 7,
            title: 'Keep Me',
            media_id: 1,
            activity_type: 'Reading',
            language: 'Japanese',
            date: '2024-03-01',
            duration_minutes: 12,
            characters: 0,
        }] as unknown as api.ActivitySummary[];

        new MediaLog(container, logs).render();
        (container.querySelector('.delete-log-btn') as HTMLButtonElement).click();

        await vi.waitFor(() => expect(customConfirm).toHaveBeenCalled());
        expect(api.deleteLog).not.toHaveBeenCalled();
    });

    it('renders thumbnail, clickable title link, and Shorts badge for YouTube video logs', () => {
        const logs = [{
            id: 11,
            title: 'YouTube',
            media_id: 100,
            activity_type: 'Watching',
            language: 'Japanese',
            date: '2026-12-17',
            duration_minutes: 12,
            characters: 0,
            notes: '初心者向けキャラクターイラスト — https://www.youtube.com/watch?v=BH_n_DbOX6I',
        }, {
            id: 12,
            title: 'YouTube',
            media_id: 100,
            activity_type: 'Watching',
            language: 'Japanese',
            date: '2026-12-15',
            duration_minutes: 1,
            characters: 0,
            notes: 'ワコム ｜基本のキ:01 — https://www.youtube.com/shorts/YdLmCwIBHGE',
        }] as unknown as api.ActivitySummary[];

        new MediaLog(container, logs).render();

        const items = container.querySelectorAll('.youtube-log-item');
        expect(items.length).toBe(2);

        const firstThumb = items[0].querySelector<HTMLImageElement>('.youtube-log-thumb-img');
        expect(firstThumb?.src).toBe('https://i.ytimg.com/vi/BH_n_DbOX6I/mqdefault.jpg');
        const firstLink = items[0].querySelector<HTMLAnchorElement>('.youtube-log-title-link');
        expect(firstLink?.href).toBe('https://www.youtube.com/watch?v=BH_n_DbOX6I');
        expect(firstLink?.textContent).toContain('初心者向けキャラクターイラスト');
        expect(items[0].querySelector('.youtube-log-short-badge')).toBeNull();

        // Thumbnail fallback on error
        firstThumb?.dispatchEvent(new Event('error'));
        expect(firstThumb?.src).toBe('https://i.ytimg.com/vi/BH_n_DbOX6I/hqdefault.jpg');

        const secondLink = items[1].querySelector<HTMLAnchorElement>('.youtube-log-title-link');
        expect(secondLink?.href).toBe('https://www.youtube.com/shorts/YdLmCwIBHGE');
        expect(items[1].querySelector('.youtube-log-short-badge')?.textContent).toBe('Shorts');
    });
});
