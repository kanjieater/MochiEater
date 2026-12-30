import {
    getAllMedia,
    getSetting,
    addLog,
    updateLog,
    addMedia,
    updateMedia,
    ActivitySummary,
    Media,
    ActivityCsvAnalysis,
    ActivityCsvConflictResolution,
} from './api';
import { ACTIVITY_TYPES, SETTING_KEYS } from './constants';
import { buildCalendar, normalizeWeekStartDay, supportsNativeMonthInput, YEAR_BLOCK_SIZE, type BuildCalendarOptions, type DatePicker } from './calendar';
import { customPrompt, customAlert, createCancelableOverlay } from './modal_base';
import { Logger } from './logger';
import { escapeHTML, escapeAttribute } from './html';
import {
    DURATION_INPUT_PLACEHOLDER,
    DURATION_INPUT_TOOLTIP,
    wireDurationInput,
    canonicalAnchor,
    formatLogDate,
    formatReducedDate,
    isContainedInBucket,
    isDateScope,
    logDateKey,
    precisionKeyLength,
    type DateAnchor,
    type DateKey,
    type DateScope,
} from './time';
import { COUNT_INPUT_PLACEHOLDER, readCount, wireDigitsOnlyInput } from './counts';
import {
    MISSING_INPUTS_ALERT_TITLE,
    describeMissingAmount,
    formatMissingInputsMessage,
    syncConfirmButton,
} from './log_entry_validation';
import {
    bulkDeleteMonthlyLogs,
    createMonthlyLog,
    listCategories,
    listTitleSuggestions,
    updateMonthlyLog,
    uploadMonthlyLogThumbnail,
    type Category,
    type TitleSuggestion,
} from './monthly/monthly_api';
import { notifyLocalDataChanged } from './media/media_actions';

type ActivityType = typeof ACTIVITY_TYPES[number];

const pad = (n: number) => n.toString().padStart(2, '0');
const getTodayStr = (): DateAnchor => {
    const today = new Date();
    return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}` as DateAnchor;
};

function isMobileTouchViewport(): boolean {
    if (document.body.dataset.runtime === 'mobile-app') return true;
    if (typeof globalThis.matchMedia !== 'function') return false;
    return globalThis.matchMedia('(pointer: coarse)').matches
        || globalThis.matchMedia('(max-width: 768px)').matches;
}

export async function showExportCsvModal(): Promise<{mode: 'all' | 'range', start?: string, end?: string} | null> {
    const weekStartDaySetting = await getSetting(SETTING_KEYS.WEEK_START_DAY);
    const weekStartDay = normalizeWeekStartDay(weekStartDaySetting);
    return new Promise((resolve) => {
        const { overlay, cleanup, dismiss } = createCancelableOverlay(() => resolve(null));

        const todayStr = getTodayStr();

        overlay.innerHTML = `
            <div class="modal-content" style="max-width: 90vw; width: max-content;">
                <h3>Export CSV</h3>
                <div style="margin-top: 1rem;">
                    <label style="display: flex; gap: 0.5rem; align-items: center; cursor: pointer;"><input type="radio" name="export-mode" value="all" checked /> All History</label>
                    <label style="display: flex; gap: 0.5rem; align-items: center; cursor: pointer; margin-top: 0.5rem;"><input type="radio" name="export-mode" value="range" /> Date Range</label>
                </div>
                <div id="export-range-inputs" style="display: none; align-items: flex-start; gap: 1.5rem; margin-top: 1rem; padding: 1rem; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-elevated);">
                    <div style="display: flex; flex-direction: column; gap: 0.5rem; align-items: center;"><label style="font-size: 0.85rem; color: var(--text-secondary);">Start Date</label><div id="cal-start-container"></div></div>
                    <div style="display: flex; flex-direction: column; gap: 0.5rem; align-items: center;"><label style="font-size: 0.85rem; color: var(--text-secondary);">End Date</label><div id="cal-end-container"></div></div>
                </div>
                <div style="display: flex; justify-content: flex-end; gap: 1rem; margin-top: 1.5rem;">
                    <button class="btn btn-ghost" id="export-cancel">Cancel</button>
                    <button class="btn btn-primary" id="export-confirm">Export</button>
                </div>
            </div>`;
        
        let selectedStart: string = todayStr;
        let selectedEnd: string = todayStr;
        buildCalendar(overlay.querySelector<HTMLElement>('#cal-start-container')!, todayStr, (d) => selectedStart = d, { weekStartDay });
        buildCalendar(overlay.querySelector<HTMLElement>('#cal-end-container')!, todayStr, (d) => selectedEnd = d, { weekStartDay });

        const modeRange = overlay.querySelector<HTMLInputElement>('input[value="range"]')!;
        const rangeInputs = overlay.querySelector<HTMLElement>('#export-range-inputs')!;
        overlay.querySelectorAll('input[name="export-mode"]').forEach(el => el.addEventListener('change', () => rangeInputs.style.display = modeRange.checked ? 'flex' : 'none'));
        
        overlay.querySelector('#export-cancel')!.addEventListener('click', dismiss);
        overlay.querySelector('#export-confirm')!.addEventListener('click', () => { 
            if (modeRange.checked) {
                const [start, end] = [selectedStart, selectedEnd].sort((a, b) => a.localeCompare(b));
                resolve({ mode: 'range', start, end });
            }
            else resolve({ mode: 'all' });
            cleanup();
        });
    });
}

export async function showActivityCsvConflictModal(
    analysis: ActivityCsvAnalysis,
): Promise<ActivityCsvConflictResolution[] | null> {
    const conflicts = analysis.groups.filter(group => group.existing_count > 0);
    if (conflicts.length === 0) return [];

    return new Promise((resolve) => {
        const { overlay, cleanup, dismiss } = createCancelableOverlay(() => resolve(null));
        const rowsHtml = conflicts.map((group, index) => {
            const content = group.content;
            const overlap = Math.min(group.existing_count, group.incoming_count);
            const durationUnit = content.duration === 1 ? 'minute' : 'minutes';
            const characterUnit = content.characters === 1 ? 'character' : 'characters';
            const metrics = [
                content.duration > 0 ? `${content.duration} ${durationUnit}` : '',
                content.characters > 0 ? `${content.characters.toLocaleString()} ${characterUnit}` : '',
            ].filter(Boolean).join(' and ');
            return `
                <div class="activity-csv-conflict" data-conflict-index="${index}" style="padding: 0.75rem; background: var(--bg-dark); border: 1px solid var(--border-color); border-radius: var(--radius-sm); display: flex; flex-direction: column; gap: 0.5rem;">
                    <div style="font-weight: 600;">${escapeHTML(content.log_name)}</div>
                    <div style="font-size: 0.8rem; color: var(--text-secondary);">
                        ${escapeHTML(formatReducedDate(content.date))} · ${escapeHTML(content.activity_type)} · ${escapeHTML(metrics)}
                        ${content.media_variant ? ` · Variant: ${escapeHTML(content.media_variant)}` : ''}
                    </div>
                    ${content.notes ? `<div style="font-size: 0.8rem; white-space: pre-wrap;">Notes: ${escapeHTML(content.notes)}</div>` : ''}
                    <div style="font-size: 0.8rem; color: var(--text-secondary);">
                        ${group.existing_count} matching ${group.existing_count === 1 ? 'activity' : 'activities'} already in the profile; ${group.incoming_count} in this CSV. Up to ${overlap} may overlap.
                    </div>
                    <div style="display: flex; flex-wrap: wrap; gap: 1rem;">
                        <label style="display: flex; align-items: center; gap: 0.3rem; cursor: pointer;">
                            <input type="radio" name="activity-conflict-${index}" value="skip_possible_overlaps" />
                            Skip ${overlap} possible ${overlap === 1 ? 'overlap' : 'overlaps'}
                        </label>
                        <label style="display: flex; align-items: center; gap: 0.3rem; cursor: pointer;">
                            <input type="radio" name="activity-conflict-${index}" value="import_all" />
                            Import all ${group.incoming_count} as separate ${group.incoming_count === 1 ? 'activity' : 'activities'}
                        </label>
                    </div>
                </div>`;
        }).join('');

        overlay.innerHTML = `
            <div class="modal-content" style="max-width: 720px; width: 92vw; max-height: 90vh; display: flex; flex-direction: column; gap: 1rem;">
                <h3>Possible Duplicate Activities</h3>
                <p style="color: var(--text-secondary); font-size: 0.9rem; margin: 0;">
                    These rows exactly match existing activity content. Identical activities can still be separate occurrences, so choose how to handle every group. Existing activities will never be changed or deleted.
                </p>
                <div style="display: flex; flex-wrap: wrap; gap: 0.5rem;">
                    <button type="button" class="btn btn-secondary" id="activity-conflict-skip-all">Skip all possible overlaps</button>
                    <button type="button" class="btn btn-secondary" id="activity-conflict-import-all">Import every CSV row separately</button>
                </div>
                <div style="display: flex; flex-direction: column; gap: 0.75rem; overflow-y: auto; padding-right: 0.25rem;">
                    ${rowsHtml}
                </div>
                <div style="display: flex; justify-content: flex-end; gap: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border-color);">
                    <button type="button" class="btn btn-ghost" id="activity-conflict-cancel">Cancel Import</button>
                    <button type="button" class="btn btn-primary" id="activity-conflict-confirm">Continue</button>
                </div>
            </div>`;

        const selectAll = (action: 'skip_possible_overlaps' | 'import_all') => {
            overlay.querySelectorAll<HTMLInputElement>(`input[value="${action}"]`).forEach(input => {
                input.checked = true;
            });
        };
        overlay.querySelector('#activity-conflict-skip-all')!.addEventListener('click', () => {
            selectAll('skip_possible_overlaps');
        });
        overlay.querySelector('#activity-conflict-import-all')!.addEventListener('click', () => {
            selectAll('import_all');
        });
        overlay.querySelector('#activity-conflict-cancel')!.addEventListener('click', dismiss);
        overlay.querySelector('#activity-conflict-confirm')!.addEventListener('click', async () => {
            const resolutions: ActivityCsvConflictResolution[] = [];
            for (let index = 0; index < conflicts.length; index += 1) {
                const selected = overlay.querySelector<HTMLInputElement>(
                    `input[name="activity-conflict-${index}"]:checked`,
                );
                if (!selected) {
                    await customAlert(
                        'Resolution Required',
                        'Choose how to handle every possible duplicate activity before continuing.',
                    );
                    return;
                }
                resolutions.push({
                    content: conflicts[index].content,
                    action: selected.value as ActivityCsvConflictResolution['action'],
                });
            }
            cleanup();
            resolve(resolutions);
        });
    });
}

export async function showLogActivityModal(prefillMediaId?: number, editLog?: ActivitySummary): Promise<boolean> {
    const canUseNativeCategories = !editLog && prefillMediaId === undefined;
    const [mediaList, weekStartDaySetting, rawCategories, titleSuggestions] = await Promise.all([
        getAllMedia(),
        getSetting(SETTING_KEYS.WEEK_START_DAY),
        canUseNativeCategories ? listCategories().catch(() => [] as Category[]) : Promise.resolve([] as Category[]),
        canUseNativeCategories ? listTitleSuggestions().catch(() => [] as TitleSuggestion[]) : Promise.resolve([] as TitleSuggestion[]),
    ]);
    const selectableCategories = rawCategories.filter(
        c => c.name.trim().length > 0 && c.name.trim().toLowerCase() !== 'unknown',
    );
    const hasCategoryPicker = canUseNativeCategories && selectableCategories.length > 0;
    const categoriesByName = new Map(selectableCategories.map(c => [c.name.trim().toLowerCase(), c]));
    const findCategory = (name: string | undefined | null): Category | null => {
        const key = name?.trim().toLowerCase();
        return key ? (categoriesByName.get(key) ?? null) : null;
    };
    const weekStartDay = normalizeWeekStartDay(weekStartDaySetting);
    return new Promise((resolve) => {
        let suggestionHideTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
        let selectedDrawingFile: File | null = null;
        let drawingPreviewUrl: string | null = null;
        let savedDrawingLogId: number | null = null;
        let onDrawingPaste: ((e: ClipboardEvent) => void) | null = null;

        const revokeDrawingPreview = () => {
            if (drawingPreviewUrl) {
                URL.revokeObjectURL(drawingPreviewUrl);
                drawingPreviewUrl = null;
            }
        };
        const cleanupExtra = () => {
            if (suggestionHideTimer) {
                globalThis.clearTimeout(suggestionHideTimer);
                suggestionHideTimer = null;
            }
            if (onDrawingPaste) {
                document.removeEventListener('paste', onDrawingPaste);
                onDrawingPaste = null;
            }
            revokeDrawingPreview();
        };
        const cleanupOrphanDrawingLog = () => {
            if (savedDrawingLogId !== null) {
                const orphanId = savedDrawingLogId;
                savedDrawingLogId = null;
                void bulkDeleteMonthlyLogs([orphanId]).catch(() => undefined);
            }
        };
        const baseHandle = createCancelableOverlay(() => {
            cleanupOrphanDrawingLog();
            cleanupExtra();
            resolve(false);
        }, { closeOnEscape: true });
        const { overlay } = baseHandle;
        const cleanup = () => {
            cleanupExtra();
            baseHandle.cleanup();
        };
        const dismiss = () => {
            cleanupExtra();
            baseHandle.dismiss();
        };
        const activeMedia = mediaList.filter(m => m.status !== 'Archived' && m.tracking_status === 'Ongoing');
        const mediaById = new Map(mediaList
            .filter((media): media is Media & { id: number } => typeof media.id === 'number')
            .map(media => [media.id, media]));
        const initialMediaId = editLog?.media_id ?? prefillMediaId;
        const initialMedia = typeof initialMediaId === 'number' ? mediaById.get(initialMediaId) : undefined;
        let selectedMediaId = initialMedia?.id ?? null;
        const escapedTitle = escapeHTML(initialMedia?.title ?? editLog?.title ?? '');

        const isActivityType = (activityType: string | undefined): activityType is ActivityType =>
            typeof activityType === 'string' && ACTIVITY_TYPES.includes(activityType as ActivityType);

        const getDefaultActivityType = (media: Media | undefined): ActivityType | undefined => {
            const defaultActivityType = media?.default_activity_type;
            return isActivityType(defaultActivityType) ? defaultActivityType : undefined;
        };

        // Determine the default activity type
        const defaultActivityType = editLog?.activity_type || getDefaultActivityType(initialMedia) || 'Reading';
        const initialScope: DateScope = editLog?.date_precision ?? 'day';
        const allowQuickDrawingPhoto = !editLog && prefillMediaId === undefined;
        let selectedCategory: Category | null = null;

        const categoryPlaceholderFor = (cat: Category | null): string => {
            if (!cat) return 'Search library or enter title...';
            const lower = cat.name.toLowerCase();
            if (lower === 'output') return 'e.g. italki, Tae, Discord call...';
            if (lower === 'writing') return 'e.g. Fuzukue, Journal, Essay...';
            if (lower === 'art') return 'e.g. Sketchbook study, Portrait...';
            if (lower === 'anki') return 'e.g. Reviews, Deck study...';
            return cat.is_media ? `Search or enter ${cat.name} title...` : `Enter ${cat.name} topic or project...`;
        };

        const inferCategoryFromMedia = (media: Media | undefined): Category | null => {
            if (!media || !hasCategoryPicker) return null;
            const byVariant = findCategory(media.variant);
            if (byVariant) return byVariant;
            const ct = (media.content_type || '').trim();
            const mappedFromContent: Record<string, string> = {
                'Visual Novel': 'VN',
                'Manga': 'Manga',
                'Novel': 'Book',
                'WebNovel': 'Book',
                'NonFiction': 'Book',
                'Videogame': 'Game',
                'Anime': 'Video',
                'Movie': 'Video',
                'Youtube Video': 'Video',
                'Livestream': 'Video',
                'Drama': 'Video',
                'Audio': 'Audio',
            };
            if (ct && mappedFromContent[ct]) {
                const hit = findCategory(mappedFromContent[ct]);
                if (hit) return hit;
            }
            const act = (media.default_activity_type || '').trim();
            const mappedFromActivity: Record<string, string> = {
                Reading: 'Book',
                Watching: 'Video',
                Playing: 'Game',
                Listening: 'Audio',
            };
            const byAct = findCategory(act);
            if (byAct) return byAct;
            if (act && mappedFromActivity[act]) {
                const hit = findCategory(mappedFromActivity[act]);
                if (hit) return hit;
            }
            return null;
        };

        overlay.innerHTML = `
            <div class="modal-content" style="width: 450px;">
                <h3 id="activity-modal-heading">${editLog ? 'Edit Activity' : 'Log Activity'}</h3>
                <form id="add-activity-form" style="margin-top: 1rem; display: flex; flex-direction: column; gap: 1rem;">
                    ${allowQuickDrawingPhoto ? `
                    <div id="activity-photo-row" class="activity-photo-row">
                        <input type="file" id="activity-photo-input" accept="image/*" style="display: none;" />
                        <button type="button" id="activity-photo-trigger" class="activity-photo-trigger">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <rect x="3" y="5" width="18" height="14" rx="2" ry="2"></rect>
                                <circle cx="8.5" cy="10.5" r="1.5"></circle>
                                <polyline points="21 15 16 10 5 19"></polyline>
                            </svg>
                            <span class="activity-photo-trigger-text">
                                <strong>Add Drawing Photo</strong>
                                <span>Auto-fills as Analog Drawing</span>
                            </span>
                        </button>
                        <div id="activity-photo-preview-wrap" class="activity-photo-preview-wrap" style="display: none;">
                            <img id="activity-photo-preview" class="activity-photo-preview" alt="Drawing preview" />
                            <div class="activity-photo-meta">
                                <div class="drawing-tag-badges">
                                    <span class="drawing-tag-badge is-analog">Analog</span>
                                    <span class="drawing-tag-badge is-custom">Drawings</span>
                                </div>
                                <div class="activity-photo-meta-actions">
                                    <button type="button" class="btn btn-ghost btn-sm" id="activity-photo-change">Change</button>
                                    <button type="button" class="btn btn-ghost btn-sm" id="activity-photo-remove">Remove</button>
                                </div>
                            </div>
                        </div>
                    </div>
                    ` : ''}
                    ${hasCategoryPicker ? `
                    <div id="activity-category-row" class="activity-category-row">
                        <label style="font-size: 0.85rem; color: var(--text-secondary);">Category</label>
                        <div id="activity-category-pills" class="activity-category-pills" role="radiogroup" aria-label="Activity category">
                            ${selectableCategories.map(c => `
                                <button type="button" class="activity-category-pill" data-category-name="${escapeAttribute(c.name)}" style="--cat-color: ${escapeAttribute(c.color)};" aria-pressed="false">
                                    <span class="activity-category-dot" aria-hidden="true"></span>
                                    <span>${escapeHTML(c.name)}</span>
                                </button>
                            `).join('')}
                        </div>
                    </div>
                    ` : ''}
                    <div id="activity-drawing-title-row" style="display: none; flex-direction: column; gap: 0.5rem;">
                        <label for="activity-drawing-title" style="font-size: 0.85rem; color: var(--text-secondary);">Drawing Title <span style="opacity: 0.7;">(optional)</span></label>
                        <input type="text" id="activity-drawing-title" autocomplete="off" placeholder="e.g. Sketchbook study (defaults to Analog Sketch)" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm);" />
                    </div>
                    <div id="activity-media-row" style="display: flex; flex-direction: column; gap: 0.5rem; position: relative; z-index: 2">
                        <label id="activity-media-label" for="activity-media" style="font-size: 0.85rem; color: var(--text-secondary);">Media Title</label>
                        <input type="text" id="activity-media" role="combobox" aria-autocomplete="list" aria-controls="activity-media-suggestions" aria-expanded="false" autocomplete="off" placeholder="${hasCategoryPicker ? 'Search library or pick a category above...' : ''}" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm);" value="${escapedTitle}" ${editLog ? 'disabled' : ''} required oninvalid="this.setCustomValidity('Media Title is required')" oninput="this.setCustomValidity('')" />
                        <div id="activity-media-variant" style="display: none; color: var(--text-secondary); font-size: 0.78rem;"></div>
                        <div id="activity-media-suggestions" role="listbox" style="display: none; margin-top: 0.35rem; max-height: 11rem; overflow-y: auto; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: color-mix(in srgb, var(--bg-card) 94%, black 6%); box-shadow: 0 14px 34px color-mix(in srgb, var(--tint-dark) 22%, transparent); position: absolute; top: 100%; left: 0; right: 0;"></div>
                    </div>
                    <div style="display: flex; gap: 1rem; width: 100%;">
                        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.5rem;">
                            <label style="font-size: 0.85rem; color: var(--text-secondary);">Duration</label>
                            <input type="text" id="activity-duration" inputmode="numeric" autocomplete="off" placeholder="${escapeAttribute(DURATION_INPUT_PLACEHOLDER)}" title="${escapeAttribute(DURATION_INPUT_TOOLTIP)}" value="${editLog ? String(editLog.duration_minutes) : ''}" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm); width: 100%;" />
                            <div id="activity-duration-hint" class="duration-hint"></div>
                        </div>
                        <div id="activity-characters-col" style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.5rem;">
                            <label style="font-size: 0.85rem; color: var(--text-secondary);">Characters</label>
                            <input type="text" id="activity-characters" inputmode="numeric" autocomplete="off" placeholder="${escapeAttribute(COUNT_INPUT_PLACEHOLDER)}" value="${editLog?.characters ? String(editLog.characters) : ''}" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm); width: 100%;" />
                        </div>
                        ${hasCategoryPicker ? `
                        <div id="activity-pages-col" style="display: none; flex: 1; min-width: 0; flex-direction: column; gap: 0.5rem;">
                            <label for="activity-pages" style="font-size: 0.85rem; color: var(--text-secondary);">Pages</label>
                            <input type="text" id="activity-pages" inputmode="numeric" autocomplete="off" placeholder="e.g. 24" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm); width: 100%;" />
                        </div>
                        ` : ''}
                    </div>
                    <div id="activity-type-scope-row" style="display: flex; gap: 1rem; width: 100%;">
                        <div id="activity-type-col" style="flex: 1; min-width: 0; display: ${hasCategoryPicker ? 'none' : 'flex'}; flex-direction: column; gap: 0.5rem;">
                            <span id="activity-type-label" style="font-size: 0.85rem; color: var(--text-secondary);">Activity Type</span>
                            <select id="activity-type" aria-labelledby="activity-type-label" style="width: 100%;">
                                ${ACTIVITY_TYPES.map(t => `<option value="${t}" ${t === defaultActivityType ? 'selected' : ''}>${t}</option>`).join('')}
                            </select>
                        </div>
                        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.5rem;">
                            <span id="activity-date-scope-label" style="font-size: 0.85rem; color: var(--text-secondary);">Date scope</span>
                            <select id="activity-date-scope" aria-labelledby="activity-date-scope-label" style="width: 100%;">
                                <option value="day" ${initialScope === 'day' ? 'selected' : ''}>Day</option>
                                <option value="month" ${initialScope === 'month' ? 'selected' : ''}>Month</option>
                                <option value="year" ${initialScope === 'year' ? 'selected' : ''}>Year</option>
                            </select>
                        </div>
                    </div>
                    <div class="activity-date-picker-row">
                        <div class="activity-date-row-heading">
                            <label id="activity-date-row-label" style="font-size: 0.85rem; color: var(--text-secondary);">Date</label>
                            <span id="activity-date-selection"></span>
                        </div>
                        <div id="activity-date-picker-content" style="display: flex; flex-direction: column; align-items: center; gap: 0.5rem;"></div>
                    </div>
                    <div style="display: flex; flex-direction: column; gap: 0.5rem;">
                        <label style="font-size: 0.85rem; color: var(--text-secondary);">Notes</label>
                        <textarea id="activity-notes" rows="3" placeholder="Optional notes or reminders…" style="background: var(--bg-dark); color: var(--text-primary); border: 1px solid var(--border-color); padding: 0.5rem; border-radius: var(--radius-sm); width: 100%; box-sizing: border-box; height: 4.5rem; resize: none; overflow-y: auto; font: inherit;">${escapeHTML(editLog?.notes || '')}</textarea>
                    </div>
                    <div style="display: flex; justify-content: flex-end; gap: 1rem; margin-top: 0.5rem;">
                        <button type="button" class="btn btn-ghost" id="activity-cancel">Cancel</button>
                        <button type="submit" class="btn btn-primary" id="activity-submit">${editLog ? 'Update Activity' : 'Log Activity'}</button>
                    </div>
                </form>
            </div>`;

        let scope: DateScope = initialScope;
        let selectedDate: DateAnchor = editLog?.date ? (editLog.date as DateAnchor) : getTodayStr();
        let lastPick: { scope: DateScope; value: DateAnchor } | null = null;
        let activeDatePicker: DatePicker | null = null;
        let hasUserPickedADate = editLog !== undefined;

        const pickerContent = overlay.querySelector<HTMLElement>('#activity-date-picker-content')!;
        const dateScopeSelect = overlay.querySelector<HTMLSelectElement>('#activity-date-scope')!;
        const dateRowLabel = overlay.querySelector<HTMLLabelElement>('#activity-date-row-label')!;
        const selectionSummary = overlay.querySelector<HTMLElement>('#activity-date-selection')!;

        const usesNativeMobileControl = (candidateScope: DateScope): boolean =>
            candidateScope === 'day' || (candidateScope === 'month' && supportsNativeMonthInput());

        const mountScopedCalendar = (
            container: HTMLElement,
            initialValue: DateKey,
            onSelect: (value: DateKey) => void,
            options: BuildCalendarOptions,
        ): DatePicker => buildCalendar(container, initialValue, (value) => onSelect(value as DateKey), options);

        const handlePick = (value: DateAnchor): void => {
            selectedDate = value;
            hasUserPickedADate = true;
            lastPick = { scope, value };
            renderSelectionSummary();
        };

        const isSelectionInView = (): boolean => {
            const viewAnchor = activeDatePicker?.getViewAnchor();
            if (!viewAnchor) return true;
            if (scope === 'year') {
                const blockOrigin = Number(viewAnchor.slice(0, 4));
                const selectedYear = Number(selectedDate.slice(0, 4));
                return selectedYear >= blockOrigin && selectedYear < blockOrigin + YEAR_BLOCK_SIZE;
            }
            const viewScope: DateScope = scope === 'day' ? 'month' : 'year';
            const viewKey = logDateKey({ date: viewAnchor, date_precision: viewScope });
            return isContainedInBucket({ date: selectedDate, date_precision: 'day' }, viewKey);
        };

        const renderSelectionSummary = (): void => {
            selectionSummary.textContent = `Selected: ${formatLogDate({ date: selectedDate, date_precision: scope })}`;
        };

        // Picks the anchor a scope switch lands on.
        // The selection and the visible period are separate.
        // A value the user picked always wins.
        const deriveAnchorForScope = (targetScope: DateScope): DateAnchor => {
            const viewAnchor = activeDatePicker?.getViewAnchor();
            const base = hasUserPickedADate || isSelectionInView() || !viewAnchor
                ? selectedDate
                : viewAnchor;

            const isNarrowing = precisionKeyLength(targetScope) > precisionKeyLength(scope);
            if (!isNarrowing || hasUserPickedADate) return canonicalAnchor(base, targetScope);

            const todayStr = getTodayStr();
            const basePeriodKey = logDateKey({ date: base, date_precision: scope });
            const containsToday = isContainedInBucket({ date: todayStr, date_precision: 'day' }, basePeriodKey);
            return canonicalAnchor(containsToday ? todayStr : base, targetScope);
        };

        const focusMountedPicker = (): void => {
            const mobileField = pickerContent.querySelector<HTMLElement>('#mobile-date-field');
            if (mobileField && globalThis.getComputedStyle(mobileField).display !== 'none') {
                pickerContent.querySelector<HTMLInputElement>('#mobile-date-input')?.focus();
                return;
            }
            activeDatePicker?.focus();
        };

        const mountDatePicker = (shouldFocus: boolean, viewAnchor?: DateAnchor): void => {
            const nextContent = document.createElement('div');
            let nextPicker: DatePicker;

            if (usesNativeMobileControl(scope)) {
                nextContent.innerHTML = `
                    <div id="mobile-date-field" style="display: none; flex-direction: column; gap: 0.5rem; width: 100%;">
                        <input id="mobile-date-input" type="${scope === 'day' ? 'date' : 'month'}" />
                    </div>
                    <div id="desktop-date-field" style="display: flex; flex-direction: column; gap: 0.5rem; align-items: center;">
                        <div id="activity-cal-container"></div>
                    </div>
                `;
                const mobileInput = nextContent.querySelector<HTMLInputElement>('#mobile-date-input')!;
                mobileInput.value = logDateKey({ date: selectedDate, date_precision: scope });
                nextPicker = mountScopedCalendar(
                    nextContent.querySelector<HTMLElement>('#activity-cal-container')!,
                    logDateKey({ date: selectedDate, date_precision: scope }),
                    (picked) => {
                        handlePick(canonicalAnchor(picked, scope));
                        mobileInput.value = picked;
                    },
                    { scope, weekStartDay, viewAnchor },
                );
                mobileInput.addEventListener('change', () => {
                    if (!mobileInput.value) return;
                    const picked = scope === 'day' ? (mobileInput.value as DateAnchor) : canonicalAnchor(mobileInput.value, 'month');
                    handlePick(picked);
                    nextPicker.setValue(logDateKey({ date: picked, date_precision: scope }));
                });
            } else {
                nextContent.innerHTML = '<div id="activity-cal-container"></div>';
                nextPicker = mountScopedCalendar(
                    nextContent.querySelector<HTMLElement>('#activity-cal-container')!,
                    logDateKey({ date: selectedDate, date_precision: scope }),
                    (picked) => handlePick(canonicalAnchor(picked, scope)),
                    { scope, weekStartDay, viewAnchor },
                );
            }

            activeDatePicker?.destroy();
            pickerContent.replaceChildren(...nextContent.childNodes);
            activeDatePicker = nextPicker;
            if (usesNativeMobileControl(scope)) {
                dateRowLabel.setAttribute('for', 'mobile-date-input');
            } else {
                dateRowLabel.removeAttribute('for');
            }

            renderSelectionSummary();
            if (shouldFocus) focusMountedPicker();
        };

        mountDatePicker(false);

        dateScopeSelect.addEventListener('change', () => {
            const nextScope = dateScopeSelect.value;
            if (!isDateScope(nextScope)) return;
            const focusWasInPicker = pickerContent.contains(document.activeElement);
            const nextValue = lastPick?.scope === nextScope
                ? lastPick.value
                : deriveAnchorForScope(nextScope);
            const nextViewAnchor = isSelectionInView() ? nextValue : activeDatePicker?.getViewAnchor();
            scope = nextScope;
            selectedDate = nextValue;
            mountDatePicker(focusWasInPicker, nextViewAnchor);
            syncCategoryFieldVisibility();
            syncSubmitButton();
        });

        const durationInput = overlay.querySelector<HTMLInputElement>('#activity-duration')!;
        const durationHint = overlay.querySelector<HTMLElement>('#activity-duration-hint')!;
        const submitButton = overlay.querySelector<HTMLButtonElement>('#activity-submit')!;
        const charactersInput = overlay.querySelector<HTMLInputElement>('#activity-characters')!;
        const pagesInput = overlay.querySelector<HTMLInputElement>('#activity-pages');
        const pagesCol = overlay.querySelector<HTMLElement>('#activity-pages-col');
        const categoryRow = overlay.querySelector<HTMLElement>('#activity-category-row');
        const activityTypeCol = overlay.querySelector<HTMLElement>('#activity-type-col');
        const mediaLabel = overlay.querySelector<HTMLLabelElement>('#activity-media-label')!;
        const titleInput = overlay.querySelector<HTMLInputElement>('#activity-media')!;
        const drawingTitleRow = overlay.querySelector<HTMLElement>('#activity-drawing-title-row')!;
        const drawingTitleInput = overlay.querySelector<HTMLInputElement>('#activity-drawing-title')!;
        const modalHeading = overlay.querySelector<HTMLElement>('#activity-modal-heading')!;
        const mediaRow = overlay.querySelector<HTMLElement>('#activity-media-row')!;
        const charactersCol = overlay.querySelector<HTMLElement>('#activity-characters-col')!;
        const typeScopeRow = overlay.querySelector<HTMLElement>('#activity-type-scope-row')!;

        const syncCategoryFieldVisibility = () => {
            if (!hasCategoryPicker || selectedDrawingFile) return;
            const isDayScope = scope === 'day';
            if (categoryRow) categoryRow.style.display = isDayScope ? 'flex' : 'none';
            if (activityTypeCol) activityTypeCol.style.display = isDayScope ? 'none' : 'flex';
            if (!isDayScope) {
                mediaLabel.textContent = 'Media Title';
                titleInput.placeholder = 'Search library or enter title...';
                charactersCol.style.display = 'flex';
                if (pagesCol) pagesCol.style.display = 'none';
                return;
            }
            const cat = selectedCategory;
            if (cat) {
                const lower = cat.name.toLowerCase();
                if (!cat.is_media) {
                    mediaLabel.textContent = lower === 'output'
                        ? 'Topic / Person / Project'
                        : (lower === 'art' ? 'Drawing Title' : `${cat.name} Topic / Project`);
                } else {
                    mediaLabel.textContent = `${cat.name} Title`;
                }
                titleInput.placeholder = categoryPlaceholderFor(cat);
                charactersCol.style.display = cat.tracks_chars ? 'flex' : 'none';
                if (pagesCol) pagesCol.style.display = cat.tracks_pages ? 'flex' : 'none';
            } else {
                mediaLabel.textContent = 'Media Title';
                titleInput.placeholder = 'Search library or pick a category above...';
                charactersCol.style.display = 'flex';
                if (pagesCol) pagesCol.style.display = 'none';
            }
        };

        const setSelectedCategory = (cat: Category | null) => {
            selectedCategory = cat;
            categoryRow?.classList.remove('is-attention');
            overlay.querySelectorAll<HTMLButtonElement>('.activity-category-pill').forEach(pill => {
                const isActive = cat !== null && pill.dataset.categoryName === cat.name;
                pill.classList.toggle('is-active', isActive);
                pill.setAttribute('aria-pressed', String(isActive));
            });
            syncCategoryFieldVisibility();
            syncSubmitButton();
        };

        const listMissingInputs = (): string[] => {
            const missingInputs: string[] = [];
            if (selectedDrawingFile) {
                const dur = getDurationMinutes();
                if (dur === null || dur <= 0) missingInputs.push('a duration');
                return missingInputs;
            }
            if (!titleInput.value.trim() && !editLog) missingInputs.push('a media title');
            const isDayCategoryMode = hasCategoryPicker && scope === 'day';
            const pagesTracked = Boolean(isDayCategoryMode && selectedCategory?.tracks_pages);
            const charsTracked = Boolean(!isDayCategoryMode || !selectedCategory || selectedCategory.tracks_chars);
            const pagesVal = pagesTracked && pagesInput ? readCount(pagesInput) : 0;
            const charsVal = charsTracked ? readCount(charactersInput) : 0;
            const durVal = getDurationMinutes();
            if (pagesVal > 0 && durVal !== null) {
                return missingInputs;
            }
            const missingAmount = describeMissingAmount(durVal, charsVal);
            if (missingAmount) missingInputs.push(missingAmount);
            return missingInputs;
        };
        const syncSubmitButton = () => syncConfirmButton(submitButton, listMissingInputs());
        const { getDurationMinutes } = wireDurationInput(durationInput, durationHint, syncSubmitButton);
        wireDigitsOnlyInput(charactersInput);
        charactersInput.addEventListener('input', syncSubmitButton);
        if (pagesInput) {
            wireDigitsOnlyInput(pagesInput);
            pagesInput.addEventListener('input', syncSubmitButton);
        }
        titleInput.addEventListener('input', syncSubmitButton);
        syncSubmitButton();

        if (hasCategoryPicker) {
            overlay.querySelectorAll<HTMLButtonElement>('.activity-category-pill').forEach(pill => {
                pill.addEventListener('click', () => {
                    const name = pill.dataset.categoryName ?? '';
                    const cat = findCategory(name);
                    if (selectedCategory?.name === cat?.name) {
                        setSelectedCategory(null);
                    } else {
                        setSelectedCategory(cat);
                        if (cat && !cat.is_media) {
                            selectedMediaId = null;
                            syncSelectedMediaContext(undefined, false);
                        }
                    }
                });
            });
        }

        if (allowQuickDrawingPhoto) {
            const photoRow = overlay.querySelector<HTMLElement>('#activity-photo-row')!;
            const photoInput = overlay.querySelector<HTMLInputElement>('#activity-photo-input')!;
            const photoTrigger = overlay.querySelector<HTMLButtonElement>('#activity-photo-trigger')!;
            const photoPreviewWrap = overlay.querySelector<HTMLElement>('#activity-photo-preview-wrap')!;
            const photoPreviewImg = overlay.querySelector<HTMLImageElement>('#activity-photo-preview')!;
            const photoChangeBtn = overlay.querySelector<HTMLButtonElement>('#activity-photo-change')!;
            const photoRemoveBtn = overlay.querySelector<HTMLButtonElement>('#activity-photo-remove')!;

            const setDrawingPhoto = (file: File | null) => {
                selectedDrawingFile = file;
                revokeDrawingPreview();
                const isDrawingMode = file !== null;
                if (file) {
                    drawingPreviewUrl = URL.createObjectURL(file);
                    photoPreviewImg.src = drawingPreviewUrl;
                    photoTrigger.style.display = 'none';
                    photoPreviewWrap.style.display = 'flex';
                } else {
                    photoPreviewImg.removeAttribute('src');
                    photoTrigger.style.display = '';
                    photoPreviewWrap.style.display = 'none';
                }

                if (file && !drawingTitleInput.value.trim() && titleInput.value.trim()) {
                    drawingTitleInput.value = titleInput.value.trim();
                }

                if (categoryRow) categoryRow.style.display = isDrawingMode ? 'none' : 'flex';
                drawingTitleRow.style.display = isDrawingMode ? 'flex' : 'none';
                mediaRow.style.display = isDrawingMode ? 'none' : 'flex';
                charactersCol.style.display = isDrawingMode ? 'none' : 'flex';
                if (pagesCol) pagesCol.style.display = 'none';
                typeScopeRow.style.display = isDrawingMode ? 'none' : 'flex';
                titleInput.required = !isDrawingMode;
                modalHeading.textContent = isDrawingMode ? 'Log Analog Drawing' : 'Log Activity';
                submitButton.textContent = isDrawingMode ? 'Log Analog Drawing' : 'Log Activity';
                if (!isDrawingMode) {
                    syncCategoryFieldVisibility();
                }
                syncSubmitButton();

                if (isDrawingMode && !isMobileTouchViewport()) {
                    durationInput.focus();
                }
            };

            const openPhotoPicker = () => {
                if (document.activeElement instanceof HTMLElement) {
                    document.activeElement.blur();
                }
                hideSuggestions();
                photoInput.click();
            };
            photoTrigger.addEventListener('click', openPhotoPicker);
            photoChangeBtn.addEventListener('click', openPhotoPicker);
            photoRemoveBtn.addEventListener('click', () => {
                cleanupOrphanDrawingLog();
                photoInput.value = '';
                setDrawingPhoto(null);
            });
            photoInput.addEventListener('change', () => {
                const file = photoInput.files?.[0] ?? null;
                if (file) setDrawingPhoto(file);
            });

            photoRow.addEventListener('dragover', (event) => {
                event.preventDefault();
                photoRow.classList.add('is-dragover');
            });
            photoRow.addEventListener('dragleave', () => {
                photoRow.classList.remove('is-dragover');
            });
            photoRow.addEventListener('drop', (event) => {
                event.preventDefault();
                photoRow.classList.remove('is-dragover');
                const file = event.dataTransfer?.files?.[0];
                if (file && file.type.startsWith('image/')) {
                    setDrawingPhoto(file);
                }
            });

            onDrawingPaste = (event: ClipboardEvent) => {
                const items = event.clipboardData?.items;
                if (!items) return;
                for (const item of Array.from(items)) {
                    if (item.type.startsWith('image/')) {
                        const file = item.getAsFile();
                        if (file) {
                            setDrawingPhoto(file);
                            event.preventDefault();
                            break;
                        }
                    }
                }
            };
            document.addEventListener('paste', onDrawingPaste);
        }

        const suggestionList = overlay.querySelector<HTMLElement>('#activity-media-suggestions')!;
        const activityTypeSelect = overlay.querySelector<HTMLSelectElement>('#activity-type')!;
        const mediaVariantLabel = overlay.querySelector<HTMLElement>('#activity-media-variant')!;
        interface SuggestionItem {
            kind: 'media' | 'project';
            title: string;
            subtitle: string;
            inactiveState?: string;
            media?: Media & { id: number };
            categoryName?: string;
        }
        let suggestionMatches: SuggestionItem[] = [];
        let highlightedSuggestionIndex = -1;

        const syncSelectedMediaContext = (media: Media | undefined, updateActivityType: boolean) => {
            const variant = media?.variant?.trim() || '';
            mediaVariantLabel.textContent = variant;
            mediaVariantLabel.style.display = variant ? 'block' : 'none';
            if (updateActivityType) {
                const mediaDefaultActivityType = getDefaultActivityType(media);
                if (mediaDefaultActivityType) {
                    activityTypeSelect.value = mediaDefaultActivityType;
                }
            }
        };

        const hideSuggestions = () => {
            suggestionList.style.display = 'none';
            suggestionList.innerHTML = '';
            suggestionMatches = [];
            highlightedSuggestionIndex = -1;
            titleInput.setAttribute('aria-expanded', 'false');
            titleInput.removeAttribute('aria-activedescendant');
        };

        const selectSuggestionItem = (item: SuggestionItem) => {
            if (item.kind === 'media' && item.media) {
                selectedMediaId = item.media.id;
                titleInput.value = item.media.title;
                syncSelectedMediaContext(item.media, true);
                if (hasCategoryPicker) {
                    const inferred = inferCategoryFromMedia(item.media);
                    if (inferred) setSelectedCategory(inferred);
                }
            } else {
                selectedMediaId = null;
                titleInput.value = item.title;
                syncSelectedMediaContext(undefined, false);
                if (hasCategoryPicker && item.categoryName) {
                    const matched = findCategory(item.categoryName);
                    if (matched) setSelectedCategory(matched);
                }
            }
            syncSubmitButton();
            hideSuggestions();
            if (isMobileTouchViewport()) {
                titleInput.blur();
            } else {
                durationInput.focus({ preventScroll: true });
            }
        };

        if (!editLog) {
            const handleSuggestionPointerDown = (event: PointerEvent) => {
                const target = event.target;
                if (!(target instanceof HTMLElement) || !target.closest('.activity-media-suggestion')) {
                    return;
                }
                event.preventDefault();
            };

            const handleSuggestionClick = (event: MouseEvent) => {
                const target = event.target;
                if (!(target instanceof HTMLElement)) {
                    return;
                }
                const button = target.closest<HTMLButtonElement>('.activity-media-suggestion');
                if (!button) {
                    return;
                }
                const idx = Number.parseInt(button.dataset.suggestionIndex || '', 10);
                const item = Number.isFinite(idx) ? suggestionMatches[idx] : undefined;
                if (item) {
                    selectSuggestionItem(item);
                    return;
                }
                const mediaId = Number.parseInt(button.dataset.mediaId || '', 10);
                const media = mediaById.get(mediaId);
                if (media?.id !== undefined) {
                    selectSuggestionItem({
                        kind: 'media',
                        title: media.title,
                        subtitle: media.variant || '',
                        media: media as Media & { id: number },
                    });
                }
            };

            const renderSuggestions = () => {
                const query = titleInput.value.trim().toLowerCase();
                const items: SuggestionItem[] = [];

                if (hasCategoryPicker && selectedCategory && !selectedCategory.is_media) {
                    // Non-media category selected (e.g. Output, Writing, Art): suggest past projects in this category
                    const catName = selectedCategory.name;
                    const seen = new Set<string>();
                    for (const s of titleSuggestions) {
                        if (s.is_media || s.category.toLowerCase() !== catName.toLowerCase()) continue;
                        const t = s.title.trim();
                        if (!t || seen.has(t.toLowerCase())) continue;
                        if (query.length === 0 || t.toLowerCase().includes(query)) {
                            seen.add(t.toLowerCase());
                            items.push({
                                kind: 'project',
                                title: t,
                                subtitle: catName,
                                categoryName: catName,
                            });
                        }
                    }
                } else {
                    const catFilter = hasCategoryPicker && selectedCategory?.is_media
                        ? selectedCategory.name.toLowerCase()
                        : null;
                    const activeMatches = activeMedia
                        .filter(media => {
                            const matchesQuery = query.length === 0
                                || media.title.toLowerCase().includes(query)
                                || (media.variant || '').toLowerCase().includes(query);
                            if (!matchesQuery) return false;
                            if (catFilter && query.length === 0) {
                                return (media.variant || '').toLowerCase() === catFilter;
                            }
                            return true;
                        })
                        .sort((a, b) => {
                            if (!catFilter) return 0;
                            const aMatch = (a.variant || '').toLowerCase() === catFilter ? 0 : 1;
                            const bMatch = (b.variant || '').toLowerCase() === catFilter ? 0 : 1;
                            return aMatch - bMatch;
                        });
                    // Preserve the old ability to pick an archived/paused entry by its exact
                    // title without filling the normal suggestion list with inactive media.
                    const exactInactiveMatches = query.length === 0 ? [] : mediaList.filter(media =>
                        !activeMedia.includes(media) && media.title.trim().toLowerCase() === query);

                    for (const media of [...activeMatches, ...exactInactiveMatches]) {
                        if (typeof media.id !== 'number') continue;
                        let inactiveState = '';
                        if (media.status === 'Archived') {
                            inactiveState = 'Archived';
                        } else if (media.tracking_status !== 'Ongoing') {
                            inactiveState = media.tracking_status;
                        }
                        items.push({
                            kind: 'media',
                            title: media.title,
                            subtitle: media.variant || '',
                            inactiveState,
                            media: media as Media & { id: number },
                        });
                    }

                    // Also include matching non-media projects when user searches without a category selected
                    if (hasCategoryPicker && !selectedCategory && query.length > 0) {
                        const seenProj = new Set<string>();
                        for (const s of titleSuggestions) {
                            if (s.is_media) continue;
                            const t = s.title.trim();
                            const key = `${s.category.toLowerCase()}::${t.toLowerCase()}`;
                            if (!t || seenProj.has(key)) continue;
                            if (t.toLowerCase().includes(query) || s.category.toLowerCase().includes(query)) {
                                seenProj.add(key);
                                items.push({
                                    kind: 'project',
                                    title: t,
                                    subtitle: s.category,
                                    categoryName: s.category,
                                });
                            }
                        }
                    }
                }

                suggestionMatches = items.slice(0, 8);
                highlightedSuggestionIndex = -1;

                if (suggestionMatches.length === 0 || document.activeElement !== titleInput) {
                    hideSuggestions();
                    return;
                }

                suggestionList.innerHTML = suggestionMatches.map((item, index) => {
                    const inactiveStateHtml = item.inactiveState
                        ? `<span style="color: var(--text-secondary); font-size: 0.7rem;">${escapeHTML(item.inactiveState)}</span>`
                        : '';
                    return `
                    <button
                        type="button"
                        class="activity-media-suggestion"
                        id="activity-media-suggestion-${index}"
                        role="option"
                        aria-selected="false"
                        data-suggestion-index="${index}"
                        ${item.media ? `data-media-id="${item.media.id}"` : ''}
                        data-media-title="${escapeHTML(item.title)}"
                        data-media-variant="${escapeHTML(item.subtitle)}"
                        style="display: flex; flex-direction: column; gap: 0.15rem; width: 100%; padding: 0.65rem 0.8rem; border: none; background: transparent; color: var(--text-primary); text-align: left; cursor: pointer; font: inherit;"
                    >
                        <span>${escapeHTML(item.title)}</span>
                        ${item.subtitle ? `<span style="color: var(--text-secondary); font-size: 0.78rem;">${escapeHTML(item.subtitle)}</span>` : ''}
                        ${inactiveStateHtml}
                    </button>
                `;
                }).join('');
                suggestionList.style.display = 'block';
                titleInput.setAttribute('aria-expanded', 'true');
            };

            const highlightSuggestion = (index: number) => {
                if (suggestionMatches.length === 0) return;
                highlightedSuggestionIndex = (index + suggestionMatches.length) % suggestionMatches.length;
                suggestionList.querySelectorAll<HTMLElement>('.activity-media-suggestion').forEach((option, optionIndex) => {
                    const isHighlighted = optionIndex === highlightedSuggestionIndex;
                    option.setAttribute('aria-selected', String(isHighlighted));
                    option.style.background = isHighlighted ? 'color-mix(in srgb, var(--tint-light) 8%, transparent)' : 'transparent';
                    if (isHighlighted) option.scrollIntoView?.({ block: 'nearest' });
                });
                titleInput.setAttribute('aria-activedescendant', `activity-media-suggestion-${highlightedSuggestionIndex}`);
            };

            suggestionList.addEventListener('pointerdown', handleSuggestionPointerDown);
            suggestionList.addEventListener('click', handleSuggestionClick);

            titleInput.addEventListener('focus', renderSuggestions);
            titleInput.addEventListener('input', () => {
                selectedMediaId = null;
                syncSelectedMediaContext(undefined, false);
                renderSuggestions();
            });
            titleInput.addEventListener('blur', () => {
                suggestionHideTimer = globalThis.setTimeout(() => {
                    hideSuggestions();
                }, 120);
            });
            titleInput.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') {
                    hideSuggestions();
                    return;
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    if (suggestionList.style.display === 'none') renderSuggestions();
                    highlightSuggestion(highlightedSuggestionIndex + (event.key === 'ArrowDown' ? 1 : -1));
                    return;
                }
                if (event.key === 'Enter' && highlightedSuggestionIndex >= 0) {
                    event.preventDefault();
                    const item = suggestionMatches[highlightedSuggestionIndex];
                    if (item) selectSuggestionItem(item);
                }
            });
        }

        syncSelectedMediaContext(initialMedia, false);

        // On touch/mobile viewports, avoid autofocusing on open so the soft keyboard
        // does not pop up and cover the photo picker or form fields before user interaction.
        if (!isMobileTouchViewport()) {
            if (editLog || initialMedia) {
                durationInput.focus();
            } else {
                titleInput.focus();
                // Keep suggestions closed on initial programmatic open; they still open on input or user click/focus.
                hideSuggestions();
            }
        }

        const createMedia = async (title: string): Promise<number | null> => {
            const typeResp = await customPrompt(`"${title}" is new! What type of media is this?`, "Reading");
            if (!typeResp) return null;
            
            return await addMedia({ 
                title, 
                default_activity_type: typeResp,
                status: "Active", 
                language: "Japanese", 
                description: "", 
                cover_image: "", 
                extra_data: "{}", 
                content_type: "Unknown", 
                tracking_status: "Ongoing" 
            });
        };

        const resolveMediaIdForSubmission = async (mediaTitle: string): Promise<number | null> => {
            let selectedMedia = selectedMediaId === null ? undefined : mediaById.get(selectedMediaId);
            // A programmatic value change without an input event must not retain a
            // stale selection. The ID is authoritative only while its displayed title
            // still matches the selected record.
            if (selectedMedia && mediaTitle !== selectedMedia.title) {
                selectedMedia = undefined;
                selectedMediaId = null;
            }

            if (selectedMedia?.id !== undefined) {
                if (selectedMedia.status === 'Archived') {
                    await updateMedia({ ...selectedMedia, status: 'Active' });
                }
                return selectedMedia.id;
            }

            const sameTitleExists = mediaList.some(media =>
                media.title.trim().toLowerCase() === mediaTitle.toLowerCase());
            if (sameTitleExists) {
                await customAlert(
                    "Select Media",
                    "Choose the intended media entry from the suggestions. Titles can have multiple variants."
                );
                titleInput.focus();
                titleInput.dispatchEvent(new Event('focus'));
                return null;
            }

            return createMedia(mediaTitle);
        };

        overlay.querySelector('#activity-cancel')!.addEventListener('click', dismiss);
        const form = overlay.querySelector<HTMLFormElement>('#add-activity-form')!;
        // A disabled submit button blocks the browser's Enter-to-submit, so Enter would otherwise do nothing.
        form.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.defaultPrevented || !submitButton.disabled) return;
            if (!(event.target instanceof HTMLInputElement)) return;
            event.preventDefault();
            void customAlert(MISSING_INPUTS_ALERT_TITLE, formatMissingInputsMessage(listMissingInputs()));
        });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const mediaTitleRaw = overlay.querySelector<HTMLInputElement>('#activity-media')!.value.trim();
            const mediaTitle = mediaTitleRaw || (editLog ? editLog.title : '');
            const duration = getDurationMinutes();
            const characters = readCount(charactersInput);
            const dateToSave = selectedDate;
            const scopeToSave = scope;

            if (duration === null || listMissingInputs().length > 0) return;

            try {
                const notes = overlay.querySelector<HTMLTextAreaElement>('#activity-notes')!.value;
                if (selectedDrawingFile) {
                    const drawingDate = dateToSave.slice(0, 10);
                    const drawingTitle = drawingTitleInput.value.trim() || mediaTitleRaw || `Analog Sketch ${drawingDate}`;
                    submitButton.disabled = true;
                    const prevLabel = submitButton.textContent;
                    submitButton.textContent = 'Uploading...';
                    try {
                        let logId: number;
                        if (savedDrawingLogId !== null) {
                            logId = savedDrawingLogId;
                            await updateMonthlyLog(logId, {
                                date: drawingDate,
                                title: drawingTitle,
                                category: 'Art',
                                duration_minutes: duration,
                                notes: notes.trim(),
                                tags: 'analog',
                            });
                        } else {
                            logId = await createMonthlyLog({
                                date: drawingDate,
                                title: drawingTitle,
                                category: 'Art',
                                duration_minutes: duration,
                                notes: notes.trim(),
                                tags: 'analog',
                            });
                            savedDrawingLogId = logId;
                        }
                        await uploadMonthlyLogThumbnail(logId, selectedDrawingFile);
                        savedDrawingLogId = null;
                        notifyLocalDataChanged();
                        cleanup();
                        resolve(true);
                    } catch (err) {
                        submitButton.disabled = false;
                        submitButton.textContent = prevLabel;
                        throw err;
                    }
                    return;
                }

                cleanupOrphanDrawingLog();
                const activityType = overlay.querySelector<HTMLSelectElement>('#activity-type')!.value;
                const pages = pagesInput ? readCount(pagesInput) : 0;
                if (editLog) {
                    await updateLog({
                        id: editLog.id,
                        media_id: editLog.media_id,
                        duration_minutes: duration,
                        characters,
                        date: dateToSave,
                        date_precision: scopeToSave,
                        activity_type: activityType,
                        notes
                    });
                } else if (hasCategoryPicker && scopeToSave === 'day') {
                    let chosenMedia = selectedMediaId !== null ? mediaById.get(selectedMediaId) : undefined;
                    if (chosenMedia && mediaTitle !== chosenMedia.title) {
                        chosenMedia = undefined;
                        selectedMediaId = null;
                    }
                    const effectiveCategory = selectedCategory ?? inferCategoryFromMedia(chosenMedia);
                    if (!effectiveCategory && !chosenMedia) {
                        categoryRow?.classList.add('is-attention');
                        categoryRow?.scrollIntoView?.({ block: 'nearest' });
                        await customAlert(
                            'Choose a Category',
                            'Tap a category above (such as Output, Book, Manga, Video, Art...) before logging a new entry.',
                        );
                        return;
                    }
                    const categoryName = effectiveCategory?.name ?? 'Other';
                    const tracksChars = effectiveCategory ? effectiveCategory.tracks_chars : true;
                    const tracksPages = effectiveCategory ? effectiveCategory.tracks_pages : false;
                    const explicitMediaId = (effectiveCategory?.is_media ?? true) ? chosenMedia?.id : undefined;
                    await createMonthlyLog({
                        date: dateToSave.slice(0, 10),
                        title: mediaTitle,
                        category: categoryName,
                        duration_minutes: duration,
                        characters: tracksChars ? characters : 0,
                        pages: tracksPages ? pages : 0,
                        notes: notes.trim(),
                        ...(explicitMediaId !== undefined ? { media_id: explicitMediaId } : {}),
                    });
                    notifyLocalDataChanged();
                } else {
                    const mediaId = await resolveMediaIdForSubmission(mediaTitle);
                    if (mediaId === null) return;
                    await addLog({ media_id: mediaId, duration_minutes: duration, characters, date: dateToSave, date_precision: scopeToSave, activity_type: activityType, notes });
                }
                cleanup();
                resolve(true);
            } catch (err) {
                Logger.error("Failed to save activity", err);
                await customAlert("Error", "Failed to save activity: " + err);
            }
        });
    });
}
