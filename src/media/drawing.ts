import { escapeAttribute, escapeHTML } from '../html';
import { createCancelableOverlay, customAlert } from '../modal_base';
import {
    bulkDeleteMonthlyLogs,
    createMonthlyLog,
    updateMonthlyLog,
    uploadMonthlyLogThumbnail,
    type MonthlyLogRow,
} from '../monthly/monthly_api';
import {
    DURATION_INPUT_PLACEHOLDER,
    DURATION_INPUT_TOOLTIP,
    wireDurationInput,
} from '../time';
import type { ActivitySummary } from '../types';
import { notifyLocalDataChanged } from './media_actions';
import { Logger } from '../logger';

export type DrawingMedium = 'analog' | 'digital';
export type DrawingMediumChoice = 'analog' | 'digital-clip-studio' | 'digital';

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

function getTodayIso(): string {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function isMobileTouchViewport(): boolean {
    if (document.body.dataset.runtime === 'mobile-app') return true;
    if (typeof globalThis.matchMedia !== 'function') return false;
    return globalThis.matchMedia('(pointer: coarse)').matches
        || globalThis.matchMedia('(max-width: 768px)').matches;
}

export function isClipStudioSignature(title?: string | null, notes?: string | null): boolean {
    const lowTitle = (title ?? '').trim().toLowerCase();
    const lowNotes = (notes ?? '').trim().toLowerCase();
    return (
        lowNotes.includes('session span') ||
        lowNotes.includes('clip studio') ||
        lowTitle.includes('clip studio')
    );
}

export function parseDrawingTags(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): string[] {
    const parsed: string[] = [];
    for (const part of (rawTags ?? '').split(',')) {
        const cleaned = part.trim().toLowerCase();
        if (cleaned && !parsed.includes(cleaned)) {
            parsed.push(cleaned);
        }
    }
    if (parsed.length > 0) {
        return parsed;
    }
    return isClipStudioSignature(title, notes) ? ['digital', 'clip-studio'] : ['analog'];
}

export function getDrawingMedium(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): DrawingMedium {
    const tags = parseDrawingTags(rawTags, notes, title);
    if (tags.includes('digital') || tags.includes('clip-studio')) {
        return 'digital';
    }
    return 'analog';
}

export function isClipStudioDrawing(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): boolean {
    const tags = parseDrawingTags(rawTags, notes, title);
    return tags.includes('clip-studio');
}

export function tagsForMediumChoice(choice: DrawingMediumChoice, existingRawTags?: string | null): string {
    const baseTags = choice === 'digital-clip-studio'
        ? ['digital', 'clip-studio']
        : choice === 'digital'
            ? ['digital']
            : ['analog'];
    const extras: string[] = [];
    for (const part of (existingRawTags ?? '').split(',')) {
        const cleaned = part.trim().toLowerCase();
        if (
            cleaned &&
            cleaned !== 'analog' &&
            cleaned !== 'digital' &&
            cleaned !== 'clip-studio' &&
            !extras.includes(cleaned)
        ) {
            extras.push(cleaned);
        }
    }
    return [...baseTags, ...extras].join(',');
}

export function mediumChoiceFromTags(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): DrawingMediumChoice {
    const tags = parseDrawingTags(rawTags, notes, title);
    if (tags.includes('clip-studio')) return 'digital-clip-studio';
    if (tags.includes('digital')) return 'digital';
    return 'analog';
}

export function formatDrawingTagsLabel(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): string {
    const medium = getDrawingMedium(rawTags, notes, title);
    if (medium === 'digital') {
        return isClipStudioDrawing(rawTags, notes, title) ? 'Digital · Clip Studio' : 'Digital';
    }
    return 'Analog';
}

export function renderDrawingTagBadgesHtml(
    rawTags?: string | null,
    notes?: string | null,
    title?: string | null,
): string {
    const tags = parseDrawingTags(rawTags, notes, title);
    const medium = getDrawingMedium(rawTags, notes, title);
    const badges: string[] = [];
    if (medium === 'digital') {
        badges.push('<span class="drawing-tag-badge is-digital">Digital</span>');
        if (tags.includes('clip-studio')) {
            badges.push('<span class="drawing-tag-badge is-clip-studio">Clip Studio</span>');
        }
    } else {
        badges.push('<span class="drawing-tag-badge is-analog">Analog</span>');
    }
    for (const extra of tags) {
        if (extra === 'analog' || extra === 'digital' || extra === 'clip-studio') continue;
        badges.push(`<span class="drawing-tag-badge is-custom">${escapeHTML(extra)}</span>`);
    }
    return `<span class="drawing-tag-badges">${badges.join('')}</span>`;
}

export interface DrawingLogModalOptions {
    editLog?: ActivitySummary | MonthlyLogRow;
    defaultDate?: string;
}

function getEditableTitle(log: ActivitySummary | MonthlyLogRow): string {
    if ('project_name' in log && log.project_name && log.project_name.trim()) {
        return log.project_name.trim();
    }
    if (log.title && log.title !== '[Art]') {
        return log.title.trim();
    }
    return '';
}

export async function showDrawingLogModal(options: DrawingLogModalOptions = {}): Promise<boolean> {
    const { editLog, defaultDate } = options;
    const isEdit = Boolean(editLog);
    const initialDate = editLog?.date?.slice(0, 10) || defaultDate || getTodayIso();
    const initialTitle = editLog ? getEditableTitle(editLog) : '';
    const initialDuration = editLog && editLog.duration_minutes > 0 ? String(editLog.duration_minutes) : '';
    const initialNotes = editLog?.notes ?? '';
    const initialMedium: DrawingMediumChoice = editLog
        ? mediumChoiceFromTags(editLog.tags, editLog.notes, initialTitle)
        : 'analog';
    const existingThumbUrl = editLog?.thumbnail_filename
        ? `/api/covers/file/${encodeURIComponent(editLog.thumbnail_filename)}`
        : null;

    return new Promise((resolve) => {
        let previewObjectUrl: string | null = null;
        let selectedFile: File | null = null;
        let selectedMedium: DrawingMediumChoice = initialMedium;
        let savedLogId: number | null = editLog?.id ?? null;
        let createdOrphanLogId: number | null = null;

        const revokePreview = () => {
            if (previewObjectUrl) {
                URL.revokeObjectURL(previewObjectUrl);
                previewObjectUrl = null;
            }
        };

        const cleanupOrphan = () => {
            if (createdOrphanLogId !== null) {
                const orphanId = createdOrphanLogId;
                createdOrphanLogId = null;
                void bulkDeleteMonthlyLogs([orphanId]).catch(() => undefined);
            }
        };

        const baseHandle = createCancelableOverlay(() => {
            cleanupOrphan();
            document.removeEventListener('paste', onPaste);
            revokePreview();
            resolve(false);
        }, { closeOnEscape: true });
        const { overlay } = baseHandle;

        const finish = (committed: boolean) => {
            if (!committed) {
                cleanupOrphan();
            } else {
                createdOrphanLogId = null;
            }
            document.removeEventListener('paste', onPaste);
            revokePreview();
            baseHandle.cleanup();
            resolve(committed);
        };

        overlay.innerHTML = `
            <div class="modal-content drawing-modal-content">
                <div class="drawing-modal-header">
                    <h3>${isEdit ? 'Edit Drawing Entry' : 'Add Analog Drawing'}</h3>
                    <button type="button" class="btn btn-ghost btn-sm drawing-modal-close" id="drawing-modal-close" aria-label="Close">&times;</button>
                </div>
                <form id="drawing-log-form" class="drawing-modal-form">
                    <div class="drawing-photo-field">
                        <input type="file" id="drawing-photo-input" accept="image/*" style="display: none;" />
                        <div id="drawing-photo-dropzone" class="drawing-photo-dropzone ${existingThumbUrl ? 'has-preview' : ''}" role="button" tabindex="0" aria-label="Add or replace drawing picture">
                            <img id="drawing-photo-preview" class="drawing-photo-preview" ${existingThumbUrl ? `src="${escapeAttribute(existingThumbUrl)}"` : ''} alt="Drawing preview" style="${existingThumbUrl ? '' : 'display: none;'}" />
                            <div id="drawing-photo-empty" class="drawing-photo-empty" style="${existingThumbUrl ? 'display: none;' : ''}">
                                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <rect x="3" y="5" width="18" height="14" rx="2" ry="2"></rect>
                                    <circle cx="8.5" cy="10.5" r="1.5"></circle>
                                    <polyline points="21 15 16 10 5 19"></polyline>
                                </svg>
                                <span class="drawing-photo-cta">Tap to take photo or pick image</span>
                                <span class="drawing-photo-sub">Drop or paste an image here (optional)</span>
                            </div>
                        </div>
                        <div class="drawing-photo-actions" id="drawing-photo-actions" style="${existingThumbUrl ? '' : 'display: none;'}">
                            <button type="button" class="btn btn-ghost btn-sm" id="drawing-photo-change">Change photo</button>
                            <button type="button" class="btn btn-ghost btn-sm" id="drawing-photo-clear" style="display: none;">Clear new photo</button>
                        </div>
                    </div>

                    <div class="drawing-modal-row">
                        <div class="drawing-modal-field">
                            <label for="drawing-duration">Time</label>
                            <input
                                type="text"
                                id="drawing-duration"
                                inputmode="numeric"
                                autocomplete="off"
                                placeholder="${escapeAttribute(DURATION_INPUT_PLACEHOLDER)}"
                                title="${escapeAttribute(DURATION_INPUT_TOOLTIP)}"
                                value="${escapeAttribute(initialDuration)}"
                                required
                            />
                            <div id="drawing-duration-hint" class="duration-hint"></div>
                        </div>
                        <div class="drawing-modal-field">
                            <label for="drawing-date">Date</label>
                            <input type="date" id="drawing-date" value="${escapeAttribute(initialDate)}" required />
                        </div>
                    </div>

                    <div class="drawing-modal-field">
                        <label for="drawing-title">Title / Subject <span class="drawing-field-opt">(optional)</span></label>
                        <input
                            type="text"
                            id="drawing-title"
                            autocomplete="off"
                            placeholder="e.g. Sketchbook portrait, Gesture study..."
                            value="${escapeAttribute(initialTitle)}"
                        />
                    </div>

                    <div class="drawing-modal-field">
                        <label>Medium Tag</label>
                        <div class="drawing-medium-toggle" role="radiogroup" aria-label="Drawing medium">
                            <button type="button" class="drawing-medium-btn ${initialMedium === 'analog' ? 'is-active' : ''}" data-medium="analog">Analog</button>
                            <button type="button" class="drawing-medium-btn ${initialMedium === 'digital-clip-studio' ? 'is-active' : ''}" data-medium="digital-clip-studio">Digital · Clip Studio</button>
                            <button type="button" class="drawing-medium-btn ${initialMedium === 'digital' ? 'is-active' : ''}" data-medium="digital">Digital</button>
                        </div>
                    </div>

                    <div class="drawing-modal-field">
                        <label for="drawing-notes">Notes <span class="drawing-field-opt">(optional)</span></label>
                        <textarea id="drawing-notes" rows="2" placeholder="Paper, ink, pencil, study notes...">${escapeHTML(initialNotes)}</textarea>
                    </div>

                    <div class="drawing-modal-footer">
                        <button type="button" class="btn btn-ghost" id="drawing-cancel">Cancel</button>
                        <button type="submit" class="btn btn-primary" id="drawing-submit">${isEdit ? 'Save Drawing' : 'Add Drawing'}</button>
                    </div>
                </form>
            </div>
        `;

        const fileInput = overlay.querySelector<HTMLInputElement>('#drawing-photo-input')!;
        const dropzone = overlay.querySelector<HTMLElement>('#drawing-photo-dropzone')!;
        const previewImg = overlay.querySelector<HTMLImageElement>('#drawing-photo-preview')!;
        const emptyState = overlay.querySelector<HTMLElement>('#drawing-photo-empty')!;
        const photoActions = overlay.querySelector<HTMLElement>('#drawing-photo-actions')!;
        const changePhotoBtn = overlay.querySelector<HTMLButtonElement>('#drawing-photo-change')!;
        const clearPhotoBtn = overlay.querySelector<HTMLButtonElement>('#drawing-photo-clear')!;
        const durationInput = overlay.querySelector<HTMLInputElement>('#drawing-duration')!;
        const durationHint = overlay.querySelector<HTMLElement>('#drawing-duration-hint')!;
        const dateInput = overlay.querySelector<HTMLInputElement>('#drawing-date')!;
        const titleInput = overlay.querySelector<HTMLInputElement>('#drawing-title')!;
        const notesInput = overlay.querySelector<HTMLTextAreaElement>('#drawing-notes')!;
        const submitBtn = overlay.querySelector<HTMLButtonElement>('#drawing-submit')!;

        const setSelectedFile = (file: File | null) => {
            selectedFile = file;
            revokePreview();
            if (file) {
                previewObjectUrl = URL.createObjectURL(file);
                previewImg.src = previewObjectUrl;
                previewImg.style.display = '';
                emptyState.style.display = 'none';
                dropzone.classList.add('has-preview');
                photoActions.style.display = '';
                clearPhotoBtn.style.display = '';
            } else if (existingThumbUrl) {
                previewImg.src = existingThumbUrl;
                previewImg.style.display = '';
                emptyState.style.display = 'none';
                dropzone.classList.add('has-preview');
                photoActions.style.display = '';
                clearPhotoBtn.style.display = 'none';
            } else {
                previewImg.removeAttribute('src');
                previewImg.style.display = 'none';
                emptyState.style.display = '';
                dropzone.classList.remove('has-preview');
                photoActions.style.display = 'none';
                clearPhotoBtn.style.display = 'none';
            }
        };

        const openPicker = () => {
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            fileInput.click();
        };
        dropzone.addEventListener('click', openPicker);
        dropzone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openPicker();
            }
        });
        changePhotoBtn.addEventListener('click', openPicker);
        clearPhotoBtn.addEventListener('click', () => {
            fileInput.value = '';
            setSelectedFile(null);
        });
        fileInput.addEventListener('change', () => {
            const file = fileInput.files?.[0] ?? null;
            if (file) setSelectedFile(file);
        });

        dropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropzone.classList.add('is-dragover');
        });
        dropzone.addEventListener('dragleave', () => {
            dropzone.classList.remove('is-dragover');
        });
        dropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropzone.classList.remove('is-dragover');
            const file = e.dataTransfer?.files?.[0];
            if (file && file.type.startsWith('image/')) {
                setSelectedFile(file);
            }
        });

        const onPaste = (e: ClipboardEvent) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) {
                        setSelectedFile(file);
                        e.preventDefault();
                        break;
                    }
                }
            }
        };
        document.addEventListener('paste', onPaste);

        overlay.querySelectorAll<HTMLButtonElement>('.drawing-medium-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const choice = btn.dataset.medium as DrawingMediumChoice | undefined;
                if (!choice) return;
                selectedMedium = choice;
                overlay.querySelectorAll('.drawing-medium-btn').forEach((other) => {
                    other.classList.toggle('is-active', other === btn);
                });
            });
        });

        const { getDurationMinutes } = wireDurationInput(durationInput, durationHint, () => {
            const mins = getDurationMinutes();
            submitBtn.disabled = mins === null || mins <= 0;
        });

        // Initial validation state
        const initialMins = getDurationMinutes();
        submitBtn.disabled = initialMins === null || initialMins <= 0;

        overlay.querySelector('#drawing-cancel')?.addEventListener('click', () => finish(false));
        overlay.querySelector('#drawing-modal-close')?.addEventListener('click', () => finish(false));

        if (!isMobileTouchViewport()) {
            durationInput.focus();
        }

        const form = overlay.querySelector<HTMLFormElement>('#drawing-log-form')!;
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const durationMinutes = getDurationMinutes();
            const date = dateInput.value.trim();
            if (!date || durationMinutes === null || durationMinutes <= 0) {
                return;
            }
            const rawTitle = titleInput.value.trim();
            const defaultLabel = selectedMedium === 'analog'
                ? `Analog Sketch ${date}`
                : `Drawing ${date}`;
            const title = rawTitle || defaultLabel;
            const notes = notesInput.value.trim();
            const tags = tagsForMediumChoice(selectedMedium, editLog?.tags);

            submitBtn.disabled = true;
            const prevLabel = submitBtn.textContent;
            submitBtn.textContent = selectedFile ? 'Uploading...' : 'Saving...';

            try {
                let logId: number;
                if (savedLogId !== null) {
                    logId = savedLogId;
                    await updateMonthlyLog(logId, {
                        date,
                        title,
                        category: 'Art',
                        duration_minutes: durationMinutes,
                        notes,
                        tags,
                    });
                } else {
                    logId = await createMonthlyLog({
                        date,
                        title,
                        category: 'Art',
                        duration_minutes: durationMinutes,
                        notes,
                        tags,
                    });
                    savedLogId = logId;
                    createdOrphanLogId = logId;
                }

                if (selectedFile) {
                    await uploadMonthlyLogThumbnail(logId, selectedFile);
                }

                createdOrphanLogId = null;
                notifyLocalDataChanged();
                finish(true);
            } catch (err) {
                Logger.error('Failed to save drawing entry', err);
                submitBtn.disabled = false;
                submitBtn.textContent = prevLabel;
                await customAlert('Error', 'Failed to save drawing entry: ' + (err instanceof Error ? err.message : String(err)));
            }
        });
    });
}
