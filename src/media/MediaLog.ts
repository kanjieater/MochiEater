import { Component } from '../component';
import { html, escapeHTML, escapeAttribute, rawHtml } from '../html';
import { ActivitySummary, deleteLog } from '../api';
import { formatLoggedDuration, formatLogDate } from '../time';
import { showLogActivityModal } from '../activity_modal';
import { customConfirm } from '../modal_base';
import { parseYouTubeLogNote, type YouTubeVideoInfo } from './youtube';

interface MediaLogState {
    logs: ActivitySummary[];
}

export class MediaLog extends Component<MediaLogState> {
    constructor(container: HTMLElement, logs: ActivitySummary[]) {
        super(container, { logs });
    }

    private buildYouTubeEntry(log: ActivitySummary, ytVideo: YouTubeVideoInfo, durationStr: string, charStr: string): HTMLElement {
        const metaParts = [formatLogDate(log)];
        if (durationStr) metaParts.push(durationStr);
        if (charStr) metaParts.push(charStr);
        const shortBadge = ytVideo.isShort
            ? '<span class="youtube-log-short-badge">Shorts</span>'
            : '';
        const extraNotesHtml = ytVideo.extraNotes
            ? `<span class="youtube-log-extra-notes">${escapeHTML(ytVideo.extraNotes)}</span>`
            : '';

        const entry = html`
            <div class="media-detail-log-item youtube-log-item" data-id="${log.id}" data-duration-minutes="${log.duration_minutes}" data-characters="${log.characters}" data-video-id="${escapeAttribute(ytVideo.videoId)}">
                <a class="youtube-log-thumb-link" href="${escapeAttribute(ytVideo.url)}" target="_blank" rel="noopener noreferrer" title="Watch on YouTube">
                    <img class="youtube-log-thumb-img" src="${escapeAttribute(ytVideo.thumbnailUrl)}" alt="${escapeAttribute(ytVideo.title)}" loading="lazy" />
                    ${rawHtml(shortBadge)}
                </a>
                <div class="youtube-log-body">
                    <a class="youtube-log-title-link" href="${escapeAttribute(ytVideo.url)}" target="_blank" rel="noopener noreferrer" title="${escapeAttribute(ytVideo.title)}">
                        <span>${escapeHTML(ytVideo.title)}</span>
                        <svg class="youtube-log-ext-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
                    </a>
                    <span class="youtube-log-meta">${rawHtml(metaParts.join(' · '))}</span>
                    ${rawHtml(extraNotesHtml)}
                </div>
                <div class="youtube-log-actions">
                    <button class="btn btn-ghost btn-sm edit-log-btn" title="Edit Log" style="padding: 2px 6px;">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    </button>
                    <button class="btn btn-ghost btn-sm delete-log-btn" title="Delete Log" style="padding: 2px 6px; color: var(--accent-red);">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                    </button>
                </div>
            </div>
        `;

        const imgEl = entry.querySelector<HTMLImageElement>('.youtube-log-thumb-img');
        imgEl?.addEventListener('error', () => {
            if (imgEl.dataset.fallbackApplied) return;
            imgEl.dataset.fallbackApplied = '1';
            imgEl.src = ytVideo.fallbackThumbnailUrl;
        });

        return entry;
    }

    private buildStandardEntry(log: ActivitySummary, durationStr: string, charStr: string): HTMLElement {
        const separator = (durationStr && charStr) ? ' | ' : '';
        const notesStr = log.notes?.trim()
            ? rawHtml(`<span style="color: var(--text-secondary); font-size: 0.8rem; white-space: pre-wrap;">${escapeHTML(log.notes)}</span>`)
            : '';

        return html`
            <div class="media-detail-log-item" data-id="${log.id}" data-duration-minutes="${log.duration_minutes}" data-characters="${log.characters}" style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem; border-bottom: 1px solid var(--border-color); font-size: 0.9rem;">
                <div style="display: flex; flex-direction: column; gap: 0.2rem;">
                    <span><span style="color: var(--text-secondary);">Activity:</span> ${durationStr}${separator}${charStr}</span>
                    <span style="color: var(--text-secondary); font-size: 0.8rem;">${formatLogDate(log)}</span>
                    ${notesStr}
                </div>
                <div style="display: flex; gap: 0.5rem;">
                    <button class="btn btn-ghost btn-sm edit-log-btn" title="Edit Log" style="padding: 2px 6px;">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    </button>
                    <button class="btn btn-ghost btn-sm delete-log-btn" title="Delete Log" style="padding: 2px 6px; color: var(--accent-red);">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                    </button>
                </div>
            </div>
        `;
    }

    render() {
        this.clear();

        if (this.state.logs.length === 0) {
            this.container.innerHTML = '<div style="color: var(--text-secondary);">No activity logs found for this media.</div>';
            return;
        }

        const list = html`<div style="display: flex; flex-direction: column; gap: 0.5rem; flex: 1; overflow-y: auto;"></div>`;

        this.state.logs.forEach(log => {
            const durationStr = log.duration_minutes > 0 ? formatLoggedDuration(log.duration_minutes, true) : '';
            const charStr = log.characters > 0 ? `${escapeHTML(log.characters.toLocaleString())} chars` : '';
            const ytVideo = parseYouTubeLogNote(log.notes);
            const entry = ytVideo
                ? this.buildYouTubeEntry(log, ytVideo, durationStr, charStr)
                : this.buildStandardEntry(log, durationStr, charStr);

            entry.querySelector('.edit-log-btn')?.addEventListener('click', async (e) => {
                e.stopPropagation();
                const success = await showLogActivityModal(log.media_id, log);
                if (success) {
                    this.container.dispatchEvent(new CustomEvent('activity-updated', { bubbles: true }));
                }
            });

            entry.querySelector('.delete-log-btn')?.addEventListener('click', async (e) => {
                e.stopPropagation();
                const confirmed = await customConfirm('Delete Log', 'Are you sure you want to permanently delete this activity log?');
                if (confirmed) {
                    await deleteLog(log.id);
                    this.container.dispatchEvent(new CustomEvent('activity-updated', { bubbles: true }));
                }
            });

            list.appendChild(entry);
        });

        this.container.appendChild(list);
    }
}
