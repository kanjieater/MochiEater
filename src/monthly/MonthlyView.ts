import './monthly.css';
import { Component } from '../component';
import { getSetting, setSetting } from '../api';
import { escapeAttribute, escapeHTML } from '../html';
import { customConfirm } from '../modal_base';
import { parseYouTubeLogNote } from '../media/youtube';
import { renderDrawingTagBadgesHtml, showDrawingLogModal } from '../media/drawing';
import { loadChartConstructor } from '../chart_loader';
import { EVENTS, VIEW_NAMES } from '../constants';
import {
    bulkDeleteMonthlyLogs,
    createMonthlyLog,
    deleteAnkiDaily,
    deleteCategory,
    getMonthlySnapshot,
    updateMonthlyLog,
    upsertAnkiDaily,
    upsertCategory,
    type AnkiDaily,
    type Category,
    type MonthlyLogRow,
    type MonthlySnapshot,
    type TitleMonthlyTotal,
} from './monthly_api';

type ChartTabMode = 'all' | 'immersion' | 'anki' | 'collapsed';
type SortField = 'date' | 'title' | 'category' | 'duration_minutes' | 'characters' | 'pages';
type ActiveTitleSort = 'recent' | 'month_time' | 'all_time' | 'progress' | 'eta' | 'chars' | 'title';

interface MonthlyViewState {
    month: string;
    snapshot: MonthlySnapshot | null;
    prevSnapshot: MonthlySnapshot | null;
    loading: boolean;
    error: string | null;
    titleFilter: string;
    categoryFilter: string | null;
    dateFilter: string | null;
    chartTab: ChartTabMode;
    showPrevMonthOverlay: boolean;
    showAllActiveTitles: boolean;
    activeTitleSort: ActiveTitleSort;
    pinnedTitleKeys: string[];
    groupByDay: boolean;
    sortField: SortField;
    sortDir: 'asc' | 'desc';
    selectedLogIds: Set<number>;
    showCategoryDrawer: boolean;
    showAnkiDrawer: boolean;
    statusMessage: string;
}

function currentYearMonth(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function todayIsoDate(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftYearMonth(ym: string, delta: number): string {
    const [yStr, mStr] = ym.split('-');
    const dt = new Date(Number(yStr), Number(mStr) - 1 + delta, 1);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(ym: string): string {
    const [yStr, mStr] = ym.split('-');
    const dt = new Date(Number(yStr), Number(mStr) - 1, 1);
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(dt);
}

function formatDayHeading(isoDate: string): string {
    const dt = new Date(`${isoDate}T00:00:00`);
    if (Number.isNaN(dt.getTime())) return isoDate;
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(dt);
}

function formatHoursMinutes(minutes: number): string {
    const sign = minutes < 0 ? '-' : '';
    const rounded = Math.round(Math.abs(minutes));
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    return `${sign}${h}:${String(m).padStart(2, '0')}`;
}

function formatReadableDuration(minutes: number): string {
    const rounded = Math.round(Math.max(0, minutes));
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
}

function formatInt(n: number): string {
    return Math.round(n).toLocaleString('en-US');
}

function formatPct(v: number | null): string {
    if (v === null || !Number.isFinite(v)) return '—';
    return `${v.toFixed(1)}%`;
}

function formatPaceBar(current: number, previous: number | null | undefined, prevLabel?: string): string {
    if (previous === null || previous === undefined || previous <= 0) return '';
    const pct = Math.round((current / previous) * 100);
    const fillPct = Math.min(100, Math.max(0, pct));
    const cls = pct >= 100 ? 'is-up' : 'is-down';
    const sub = prevLabel ? `Last mo: ${prevLabel}` : `${pct}% of last mo`;
    return `
        <div class="monthly-kpi-bar-wrap" title="${pct}% of last month (${prevLabel ?? ''})">
            <div class="monthly-kpi-bar-track">
                <div class="monthly-kpi-bar-fill ${cls}" style="width:${fillPct}%;"></div>
            </div>
            <div class="monthly-kpi-sub">${sub}</div>
        </div>
    `;
}

function formatDeltaBadge(current: number, previous: number | null | undefined): string {
    if (previous === null || previous === undefined || previous <= 0) return '';
    const diff = current - previous;
    const pct = Math.round((diff / previous) * 100);
    if (pct === 0) return `<span class="monthly-kpi-delta">0%</span>`;
    const arrow = diff > 0 ? '↗' : '↘';
    const cls = diff > 0 ? 'is-up' : 'is-down';
    return `<span class="monthly-kpi-delta ${cls}" title="Compared to same period last month">${arrow} ${Math.abs(pct)}%</span>`;
}

function formatMinutesDeltaBadge(current: number, previous: number | null | undefined): string {
    if (previous === null || previous === undefined || previous <= 0) return '';
    const diff = Math.round(current - previous);
    if (diff === 0) return `<span class="monthly-kpi-delta">0:00</span>`;
    const arrow = diff > 0 ? '↗' : '↘';
    const cls = diff > 0 ? 'is-up' : 'is-down';
    return `<span class="monthly-kpi-delta ${cls}" title="Compared to same period last month">${arrow} ${formatHoursMinutes(Math.abs(diff))}</span>`;
}

function categoryIconSvg(category: string, size = 14): string {
    const c = category.toLowerCase();
    const attrs = `width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`;
    if (c === 'book' || c === 'novel' || c === 'webnovel') {
        return `<svg ${attrs}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>`;
    }
    if (c === 'vn' || c === 'visual novel') {
        return `<svg ${attrs}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;
    }
    if (c === 'manga') {
        return `<svg ${attrs}><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line><line x1="3" y1="12" x2="21" y2="12"></line></svg>`;
    }
    if (c === 'game' || c === 'videogame') {
        return `<svg ${attrs}><line x1="6" y1="12" x2="10" y2="12"></line><line x1="8" y1="10" x2="8" y2="14"></line><line x1="15" y1="13" x2="15.01" y2="13"></line><line x1="18" y1="11" x2="18.01" y2="11"></line><rect x="2" y="6" width="20" height="12" rx="2"></rect></svg>`;
    }
    if (c === 'video' || c === 'anime' || c === 'movie') {
        return `<svg ${attrs}><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
    }
    if (c === 'audio') {
        return `<svg ${attrs}><path d="M3 18v-6a9 9 0 0 1 18 0v6"></path><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"></path></svg>`;
    }
    if (c === 'art' || c === 'drawing') {
        return `<svg ${attrs}><path d="M12 19l7-7 3 3-7 7-3-3z"></path><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"></path><path d="M2 2l7.586 7.586"></path></svg>`;
    }
    if (c === 'writing') {
        return `<svg ${attrs}><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>`;
    }
    if (c === 'output') {
        return `<svg ${attrs}><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line></svg>`;
    }
    if (c === 'anki') {
        return `<svg ${attrs}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
    }
    return `<svg ${attrs}><circle cx="12" cy="12" r="9"></circle></svg>`;
}

const PINNED_TITLES_SETTING_KEY = 'monthly_pinned_titles';

function pinKeyForTitle(t: TitleMonthlyTotal): string {
    return t.is_media ? `m:${t.media_id}` : `t:${t.category}:${t.title.trim().toLowerCase()}`;
}

function parsePinnedKeys(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            return Array.from(new Set(parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)));
        }
    } catch {
        // ignore invalid stored JSON
    }
    return [];
}

function loadCachedPinnedKeys(): string[] {
    try {
        return parsePinnedKeys(localStorage.getItem(PINNED_TITLES_SETTING_KEY));
    } catch {
        return [];
    }
}

export class MonthlyView extends Component<MonthlyViewState> {
    private charts: Array<{ destroy: () => void }> = [];
    private loadGeneration = 0;

    constructor(container: HTMLElement) {
        super(container, {
            month: currentYearMonth(),
            snapshot: null,
            prevSnapshot: null,
            loading: false,
            error: null,
            titleFilter: '',
            categoryFilter: null,
            dateFilter: null,
            chartTab: 'all',
            showPrevMonthOverlay: true,
            showAllActiveTitles: false,
            activeTitleSort: (localStorage.getItem('mochieater_active_title_sort') as ActiveTitleSort) || 'recent',
            pinnedTitleKeys: loadCachedPinnedKeys(),
            groupByDay: true,
            sortField: 'date',
            sortDir: 'desc',
            selectedLogIds: new Set<number>(),
            showCategoryDrawer: false,
            showAnkiDrawer: false,
            statusMessage: '',
        });
    }

    public async loadData(targetMonth?: string): Promise<void> {
        const month = targetMonth ?? this.state.month;
        const monthChanged = month !== this.state.month;
        const prevMonth = shiftYearMonth(month, -1);
        const gen = ++this.loadGeneration;
        this.state = {
            ...this.state,
            month,
            loading: true,
            error: null,
            dateFilter: monthChanged ? null : this.state.dateFilter,
        };
        this.render();

        try {
            const [snapshot, prevSnapshot, pinnedSetting] = await Promise.all([
                getMonthlySnapshot(month, todayIsoDate()),
                getMonthlySnapshot(prevMonth).catch(() => null),
                getSetting(PINNED_TITLES_SETTING_KEY).catch(() => null),
            ]);
            if (gen !== this.loadGeneration) return;

            const syncedPins = pinnedSetting !== null ? parsePinnedKeys(pinnedSetting) : this.state.pinnedTitleKeys;
            if (pinnedSetting !== null) {
                try {
                    localStorage.setItem(PINNED_TITLES_SETTING_KEY, JSON.stringify(syncedPins));
                } catch {
                    // ignore storage failures
                }
            }

            this.state = {
                ...this.state,
                month: snapshot.month,
                snapshot,
                prevSnapshot,
                pinnedTitleKeys: syncedPins,
                loading: false,
                error: null,
                selectedLogIds: new Set<number>(),
            };
            this.render();
            await this.renderCharts();
        } catch (err) {
            if (gen !== this.loadGeneration) return;
            this.state = {
                ...this.state,
                loading: false,
                error: err instanceof Error ? err.message : String(err),
            };
            this.render();
        }
    }

    private destroyCharts(): void {
        for (const chart of this.charts) {
            try {
                chart.destroy();
            } catch {
                // ignore
            }
        }
        this.charts = [];
    }

    private getFilteredLogs(): MonthlyLogRow[] {
        const snap = this.state.snapshot;
        if (!snap) return [];
        const q = this.state.titleFilter.trim().toLowerCase();
        const cat = this.state.categoryFilter;
        const dt = this.state.dateFilter;

        const filtered = snap.logs.filter(log => {
            if (cat && log.category !== cat) return false;
            if (dt && log.date !== dt) return false;
            if (q && !log.title.toLowerCase().includes(q) && !log.notes.toLowerCase().includes(q)) {
                return false;
            }
            return true;
        });

        const dir = this.state.sortDir === 'asc' ? 1 : -1;
        const field = this.state.sortField;
        return filtered.slice().sort((a, b) => {
            if (field === 'date') {
                return (a.date.localeCompare(b.date) || a.id - b.id) * dir;
            }
            if (field === 'title') return a.title.localeCompare(b.title) * dir;
            if (field === 'category') return a.category.localeCompare(b.category) * dir;
            return ((a[field] as number) - (b[field] as number)) * dir;
        });
    }

    private notifyDataChanged(): void {
        window.dispatchEvent(new CustomEvent(EVENTS.LOCAL_DATA_CHANGED));
    }

    private openMediaInLibrary(mediaId: number): void {
        globalThis.dispatchEvent(new CustomEvent(EVENTS.APP_NAVIGATE, {
            detail: { view: VIEW_NAMES.MEDIA, focusMediaId: mediaId, source: 'monthly' },
        }));
    }

    private openImageLightbox(opts: { src: string; title: string; meta: string; filterTitle?: string }): void {
        document.querySelectorAll('.monthly-lightbox-backdrop').forEach(el => el.remove());

        const backdrop = document.createElement('div');
        backdrop.className = 'monthly-lightbox-backdrop';
        backdrop.setAttribute('role', 'dialog');
        backdrop.setAttribute('aria-modal', 'true');
        backdrop.setAttribute('aria-label', opts.title);

        const filterBtnHtml = opts.filterTitle
            ? `<button type="button" class="monthly-lightbox-action" data-lb-filter="1">Filter logs</button>`
            : '';

        backdrop.innerHTML = `
            <div class="monthly-lightbox-dialog">
                <div class="monthly-lightbox-header">
                    <div class="monthly-lightbox-titles">
                        <div class="monthly-lightbox-title">${escapeHTML(opts.title)}</div>
                        ${opts.meta ? `<div class="monthly-lightbox-meta">${escapeHTML(opts.meta)}</div>` : ''}
                    </div>
                    <div class="monthly-lightbox-controls">
                        ${filterBtnHtml}
                        <a class="monthly-lightbox-action" href="${escapeAttribute(opts.src)}" target="_blank" rel="noopener noreferrer">Open image</a>
                        <button type="button" class="monthly-lightbox-close" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="monthly-lightbox-body">
                    <img class="monthly-lightbox-img" src="${escapeAttribute(opts.src)}" alt="${escapeAttribute(opts.title)}" />
                </div>
            </div>
        `;

        const close = () => {
            document.removeEventListener('keydown', onKeyDown);
            backdrop.remove();
        };

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        };

        backdrop.addEventListener('click', e => {
            if (e.target === backdrop) close();
        });
        backdrop.querySelector<HTMLButtonElement>('.monthly-lightbox-close')?.addEventListener('click', close);
        backdrop.querySelector<HTMLButtonElement>('[data-lb-filter]')?.addEventListener('click', () => {
            const title = opts.filterTitle ?? '';
            close();
            if (!title) return;
            const same = this.state.titleFilter.trim().toLowerCase() === title.toLowerCase();
            this.state = { ...this.state, titleFilter: same ? '' : title };
            this.render();
            void this.renderCharts();
        });

        document.addEventListener('keydown', onKeyDown);
        document.body.appendChild(backdrop);
    }

    render(): void {
        this.destroyCharts();
        this.clear();

        const snap = this.state.snapshot;
        const filteredLogs = this.getFilteredLogs();
        const hasFilter = this.state.titleFilter.trim().length > 0
            || this.state.categoryFilter !== null
            || this.state.dateFilter !== null;

        let filterMins = 0;
        let filterChars = 0;
        let filterPages = 0;
        let filterCharMins = 0;
        if (hasFilter) {
            for (const row of filteredLogs) {
                filterMins += row.duration_minutes;
                filterChars += row.characters;
                filterPages += row.pages;
                if (row.characters > 0 && row.duration_minutes > 0) {
                    filterCharMins += row.duration_minutes;
                }
            }
        }
        const filterCph = filterChars > 0 && filterCharMins > 0
            ? Math.round((filterChars * 60) / filterCharMins)
            : null;

        const monthOptions = new Set<string>([this.state.month, currentYearMonth()]);
        if (snap) {
            for (const m of snap.available_months) monthOptions.add(m);
        }
        const sortedMonths = Array.from(monthOptions).sort((a, b) => b.localeCompare(a));

        const defaultQuickDate = this.state.dateFilter
            ?? (this.state.month === currentYearMonth() ? todayIsoDate() : `${this.state.month}-01`);

        const catColors = new Map<string, string>();
        if (snap) {
            for (const c of snap.categories) catColors.set(c.name, c.color);
        }

        const root = document.createElement('div');
        root.id = 'monthly-root';
        root.className = 'monthly-page';

        const sortArrow = (f: SortField) =>
            this.state.sortField === f ? (this.state.sortDir === 'asc' ? ' ▲' : ' ▼') : '';

        root.innerHTML = `
            <header class="monthly-header">
                <div class="monthly-nav-group">
                    <button type="button" class="btn btn-ghost" id="monthly-prev" title="Previous month">&lsaquo;</button>
                    <select class="monthly-month-select" id="monthly-select" aria-label="Select month">
                        ${sortedMonths.map(m => `<option value="${m}" ${m === this.state.month ? 'selected' : ''}>${escapeHTML(formatMonthLabel(m))}</option>`).join('')}
                    </select>
                    <button type="button" class="btn btn-ghost" id="monthly-next" title="Next month">&rsaquo;</button>
                    <button type="button" class="btn btn-ghost" id="monthly-today">This Month</button>
                </div>
                <div class="monthly-actions-group">
                    <input
                        type="search"
                        id="monthly-title-filter"
                        class="monthly-filter-input"
                        placeholder="Filter title / Data Calculator..."
                        value="${escapeHTML(this.state.titleFilter)}"
                    />
                    <button type="button" class="btn btn-ghost" id="monthly-toggle-anki">
                        ${this.state.showAnkiDrawer ? 'Close Anki Editor' : 'Anki Daily'}
                    </button>
                    <button type="button" class="btn btn-ghost" id="monthly-toggle-categories">
                        ${this.state.showCategoryDrawer ? 'Close Categories' : 'Categories'}
                    </button>
                    ${this.state.statusMessage ? `<span class="monthly-status-toast">${escapeHTML(this.state.statusMessage)}</span>` : ''}
                </div>
            </header>

            ${this.state.error ? `<div class="monthly-card" style="border-color: var(--accent-red); color: var(--accent-red);">Error: ${escapeHTML(this.state.error)}</div>` : ''}
            ${this.state.loading && !snap ? `<div class="monthly-card">Loading ${escapeHTML(formatMonthLabel(this.state.month))}...</div>` : ''}

            ${snap ? `
                ${hasFilter ? `
                    <div class="monthly-calc-banner">
                        <span><strong>Data Calculator</strong> (${filteredLogs.length} rows${this.state.dateFilter ? ` · ${escapeHTML(this.state.dateFilter)}` : ''}${this.state.categoryFilter ? ` · ${escapeHTML(this.state.categoryFilter)}` : ''}${this.state.titleFilter.trim() ? ` · "${escapeHTML(this.state.titleFilter.trim())}"` : ''})</span>
                        <span>Time: <strong>${formatHoursMinutes(filterMins)}</strong></span>
                        <span>文字: <strong>${formatInt(filterChars)}</strong></span>
                        <span>文字/hr: <strong>${filterCph !== null ? formatInt(filterCph) : '—'}</strong></span>
                        <span>Pages: <strong>${formatInt(filterPages)}</strong></span>
                        <button type="button" class="btn btn-ghost" id="monthly-clear-filters" style="margin-left:auto; padding:0.2rem 0.5rem;">Clear Filters</button>
                    </div>
                ` : ''}

                ${this.state.showCategoryDrawer ? this.renderCategoryDrawer(snap.categories) : ''}
                ${this.state.showAnkiDrawer ? this.renderAnkiDrawer(snap.anki_daily, defaultQuickDate) : ''}

                ${snap.month === currentYearMonth() ? this.renderTodayBanner(snap) : ''}

                <section class="monthly-summary-grid">
                    ${this.renderMonthTotalsCard(snap)}
                    ${this.renderRollupCard(snap)}
                    ${this.renderCategoryCard(snap)}
                    ${this.renderAnkiCard(snap)}
                </section>

                ${snap.title_totals.length > 0 ? this.renderActiveTitlesStrip(snap.title_totals) : ''}

                <section class="monthly-charts-section">
                    <div class="monthly-charts-toolbar">
                        <h3 class="monthly-card-title">Monthly Charts <span class="monthly-status-toast" style="text-transform:none; font-weight:400;">(click any slice, bar, or day to filter)</span></h3>
                        <div class="monthly-chart-tabs">
                            <button type="button" class="monthly-chart-tab ${this.state.showPrevMonthOverlay ? 'is-active' : ''}" id="monthly-toggle-prev-overlay" title="Overlay previous month on daily charts">vs Last Mo</button>
                            <button type="button" class="monthly-chart-tab ${this.state.chartTab === 'all' ? 'is-active' : ''}" data-chart-tab="all">All (8)</button>
                            <button type="button" class="monthly-chart-tab ${this.state.chartTab === 'immersion' ? 'is-active' : ''}" data-chart-tab="immersion">Immersion (6)</button>
                            <button type="button" class="monthly-chart-tab ${this.state.chartTab === 'anki' ? 'is-active' : ''}" data-chart-tab="anki">Anki (2)</button>
                            <button type="button" class="monthly-chart-tab ${this.state.chartTab === 'collapsed' ? 'is-active' : ''}" data-chart-tab="collapsed">Hide</button>
                        </div>
                    </div>
                    ${this.state.chartTab !== 'collapsed' ? this.renderChartsMarkup() : ''}
                </section>

                <section class="monthly-logs-section">
                    <div class="monthly-card-header">
                        <h3 class="monthly-card-title">Monthly Log Sheet (${filteredLogs.length} entries)</h3>
                        <div class="monthly-logs-controls">
                            <button type="button" class="monthly-chart-tab monthly-add-drawing-btn" id="monthly-add-drawing-btn" title="Add analog drawing with photo & time">
                                + Drawing
                            </button>
                            <button type="button" class="monthly-chart-tab ${this.state.groupByDay ? 'is-active' : ''}" id="monthly-toggle-group-day">
                                ${this.state.groupByDay ? 'Grouped by Day' : 'Flat Sheet'}
                            </button>
                            <span class="monthly-status-toast">Inline edits auto-save</span>
                        </div>
                    </div>

                    <datalist id="monthly-title-suggestions">
                        ${snap.title_suggestions.map(s => `<option value="${escapeHTML(s.title)}">${escapeHTML(s.category)}</option>`).join('')}
                    </datalist>

                    <form class="monthly-quick-add" id="monthly-quick-add-form">
                        <input type="date" id="qa-date" value="${defaultQuickDate}" required />
                        <input type="text" id="qa-title" list="monthly-title-suggestions" placeholder="Title or Project..." required />
                        <select id="qa-category">
                            ${snap.categories.map(c => `<option value="${escapeHTML(c.name)}">${escapeHTML(c.name)}</option>`).join('')}
                        </select>
                        <input type="number" inputmode="numeric" id="qa-mins" min="0" placeholder="Mins" />
                        <input type="number" inputmode="numeric" id="qa-chars" min="0" placeholder="文字" />
                        <input type="number" inputmode="numeric" id="qa-pages" min="0" placeholder="Pages" />
                        <input type="text" id="qa-notes" placeholder="Notes" />
                        <button type="submit" class="btn btn-primary">+ Add</button>
                    </form>

                    ${this.state.selectedLogIds.size > 0 ? `
                        <div class="monthly-bulk-bar">
                            <span>${this.state.selectedLogIds.size} row(s) selected</span>
                            <button type="button" class="btn btn-primary" id="monthly-bulk-delete" style="background: var(--accent-red, #f7768e);">Delete Selected</button>
                        </div>
                    ` : ''}

                    <div class="monthly-table-wrap">
                        <table class="monthly-log-table">
                            <thead>
                                <tr>
                                    <th style="width:28px;"><input type="checkbox" id="monthly-select-all" ${filteredLogs.length > 0 && this.state.selectedLogIds.size === filteredLogs.length ? 'checked' : ''} /></th>
                                    <th><button type="button" class="monthly-sort-btn" data-sort="date">Date${sortArrow('date')}</button></th>
                                    <th><button type="button" class="monthly-sort-btn" data-sort="title">Title / Project${sortArrow('title')}</button></th>
                                    <th><button type="button" class="monthly-sort-btn" data-sort="category">Category${sortArrow('category')}</button></th>
                                    <th style="text-align:right;"><button type="button" class="monthly-sort-btn" data-sort="duration_minutes">Mins${sortArrow('duration_minutes')}</button></th>
                                    <th style="text-align:right;"><button type="button" class="monthly-sort-btn" data-sort="characters">文字${sortArrow('characters')}</button></th>
                                    <th style="text-align:right;">文字/hr</th>
                                    <th style="text-align:right;"><button type="button" class="monthly-sort-btn" data-sort="pages">Pages${sortArrow('pages')}</button></th>
                                    <th style="text-align:right;">Pages/hr</th>
                                    <th>Notes</th>
                                    <th style="width:32px;"></th>
                                </tr>
                            </thead>
                            <tbody>
                                ${this.renderLogRowsBody(filteredLogs, snap.categories, catColors)}
                            </tbody>
                        </table>
                    </div>
                </section>
            ` : ''}
        `;

        this.container.appendChild(root);
        this.bindEvents();
    }

    private renderTodayBanner(snap: MonthlySnapshot): string {
        const today = todayIsoDate();
        const todayLogs = snap.logs.filter(l => l.date === today);
        const totalMins = todayLogs.reduce((s, l) => s + l.duration_minutes, 0);
        const totalChars = todayLogs.reduce((s, l) => s + l.characters, 0);
        const totalPages = todayLogs.reduce((s, l) => s + l.pages, 0);
        const todayAnki = snap.anki_daily.find(a => a.date === today);

        const catColorMap = new Map(snap.categories.map(c => [c.name, c.color]));

        // Group today's logs by title + category for rich media/project pills
        const byItem = new Map<string, {
            media_id: number;
            title: string;
            category: string;
            is_media: boolean;
            cover_filename: string | null;
            minutes: number;
            characters: number;
            pages: number;
        }>();
        for (const l of todayLogs) {
            const key = `${l.title}::${l.category}`;
            const thumb = l.thumbnail_filename || l.cover_filename;
            const existing = byItem.get(key);
            if (existing) {
                existing.minutes += l.duration_minutes;
                existing.characters += l.characters;
                existing.pages += l.pages;
                if (!existing.cover_filename && thumb) existing.cover_filename = thumb;
            } else {
                byItem.set(key, {
                    media_id: l.media_id,
                    title: l.title,
                    category: l.category,
                    is_media: l.is_media,
                    cover_filename: thumb,
                    minutes: l.duration_minutes,
                    characters: l.characters,
                    pages: l.pages,
                });
            }
        }

        const itemChips = Array.from(byItem.values())
            .sort((a, b) => b.minutes - a.minutes)
            .map(item => {
                const color = catColorMap.get(item.category) ?? '#7dd3fc';
                const coverUrl = item.cover_filename
                    ? `/api/covers/file/${encodeURIComponent(item.cover_filename)}`
                    : '';
                const visual = item.cover_filename
                    ? `<img class="monthly-today-poster ${item.is_media ? '' : 'is-artwork'}" src="${escapeAttribute(coverUrl)}" alt="${escapeHTML(item.title)}" loading="lazy" />`
                    : `<span class="monthly-today-poster-icon" style="color:${escapeHTML(color)};">${categoryIconSvg(item.category, 20)}</span>`;
                const extra = item.characters > 0
                    ? ` · ${formatInt(item.characters)} 文字`
                    : (item.pages > 0 ? ` · ${formatInt(item.pages)}p` : '');
                const tooltip = `${item.title} · ${formatReadableDuration(item.minutes)}${extra}`;
                const actionAttr = (item.is_media || item.cover_filename || item.category === 'Art')
                    ? `data-open-media="${item.media_id}"`
                    : `data-filter-title="${escapeHTML(item.title)}"`;
                return `
                    <button type="button" class="monthly-today-tile" style="--cat-color:${escapeHTML(color)};" data-tooltip="${escapeHTML(tooltip)}" ${actionAttr}>
                        ${visual}
                        <span class="monthly-today-tile-dur">${formatReadableDuration(item.minutes)}</span>
                    </button>
                `;
            });

        // Compute average for this weekday across recent past days (this month + last month, strictly before today)
        const todayDt = new Date(`${today}T00:00:00`);
        const targetDow = todayDt.getDay();
        const weekdayShort = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(todayDt);
        const pastDays = [
            ...(this.state.prevSnapshot?.daily_series ?? []),
            ...snap.daily_series,
        ].filter(d => d.date < today && new Date(`${d.date}T00:00:00`).getDay() === targetDow);

        let weekdayDeltaHtml = '';
        let weekdayGaugeHtml = '';
        if (pastDays.length > 0) {
            const avgDowMins = pastDays.reduce((s, d) => s + d.minutes, 0) / pastDays.length;
            if (avgDowMins > 0) {
                const diff = Math.round(totalMins - avgDowMins);
                const isUp = diff >= 0;
                const cls = isUp ? 'is-up' : 'is-down';
                const arrow = isUp ? '↗' : '↘';
                const pctOfAvg = Math.round((totalMins / avgDowMins) * 100);
                const fillPct = Math.min(100, pctOfAvg);
                weekdayDeltaHtml = `<span class="monthly-kpi-delta ${cls}">${arrow} ${formatReadableDuration(Math.abs(diff))} vs avg ${weekdayShort} (${formatReadableDuration(avgDowMins)})</span>`;
                weekdayGaugeHtml = `
                    <div class="monthly-today-gauge">
                        <div class="monthly-today-gauge-track">
                            <div class="monthly-today-gauge-fill ${cls}" style="width:${fillPct}%;"></div>
                        </div>
                        <span class="monthly-today-gauge-pct">${pctOfAvg}% of avg ${weekdayShort}</span>
                    </div>
                `;
            }
        }

        return `
            <section class="monthly-today-banner">
                <div class="monthly-today-left">
                    <div class="monthly-today-eyebrow">Today · ${escapeHTML(formatDayHeading(today))} ${weekdayDeltaHtml}</div>
                    <div class="monthly-today-hero">
                        <span class="monthly-today-big">${totalMins > 0 ? formatReadableDuration(totalMins) : '0m'}</span>
                        ${totalChars > 0 ? `<span class="monthly-today-metric"><strong>${formatInt(totalChars)}</strong> 文字</span>` : ''}
                        ${totalPages > 0 ? `<span class="monthly-today-metric"><strong>${formatInt(totalPages)}</strong> pages</span>` : ''}
                        ${todayAnki ? `<span class="monthly-today-metric">Anki: <strong>${todayAnki.minutes}m</strong> (${formatInt(todayAnki.review_count)} cards)</span>` : ''}
                    </div>
                    ${weekdayGaugeHtml}
                </div>
                <div class="monthly-today-chips">
                    ${itemChips.length > 0
                        ? itemChips.join('')
                        : '<span class="monthly-status-toast">No activity logged yet today</span>'}
                </div>
            </section>
        `;
    }

    private renderMonthTotalsCard(snap: MonthlySnapshot): string {
        const t = snap.totals;
        const p = snap.prev_totals;
        const isPartial = snap.elapsed_days < snap.days_in_month;
        const periodTag = isPartial
            ? `Days 1–${snap.elapsed_days} vs last mo`
            : 'vs last mo';
        const projectedHours = isPartial
            ? Math.round((t.avg_minutes_per_day * snap.days_in_month) / 60)
            : null;

        return `
            <div class="monthly-card">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Month Totals</h3>
                    <span class="monthly-status-toast">${periodTag}</span>
                </div>
                <div class="monthly-kpi-grid">
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">Time Spent</span>
                            ${formatDeltaBadge(t.total_minutes, p?.total_minutes)}
                        </div>
                        <div class="monthly-kpi-value">${formatReadableDuration(t.total_minutes)}</div>
                        ${formatPaceBar(t.total_minutes, p?.total_minutes, p ? `${formatReadableDuration(p.total_minutes)}${projectedHours !== null ? ` · ~${projectedHours}h pace` : ''}` : undefined)}
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">Avg / Day</span>
                            ${formatMinutesDeltaBadge(t.avg_minutes_per_day, p?.avg_minutes_per_day)}
                        </div>
                        <div class="monthly-kpi-value">${formatReadableDuration(t.avg_minutes_per_day)}</div>
                        ${formatPaceBar(t.avg_minutes_per_day, p?.avg_minutes_per_day, p ? formatReadableDuration(p.avg_minutes_per_day) : undefined)}
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">文字</span>
                            ${formatDeltaBadge(t.total_characters, p?.total_characters)}
                        </div>
                        <div class="monthly-kpi-value">${formatInt(t.total_characters)}</div>
                        ${formatPaceBar(t.total_characters, p?.total_characters, p ? formatInt(p.total_characters) : undefined)}
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">文字 / 日</span>
                            ${formatDeltaBadge(t.avg_characters_per_day, p?.avg_characters_per_day)}
                        </div>
                        <div class="monthly-kpi-value">${formatInt(t.avg_characters_per_day)}</div>
                        ${formatPaceBar(t.avg_characters_per_day, p?.avg_characters_per_day, p ? formatInt(p.avg_characters_per_day) : undefined)}
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">Pages</span>
                            ${formatDeltaBadge(t.total_pages, p?.total_pages)}
                        </div>
                        <div class="monthly-kpi-value">${formatInt(t.total_pages)}</div>
                        ${formatPaceBar(t.total_pages, p?.total_pages, p ? `${formatInt(p.total_pages)}p` : undefined)}
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-top">
                            <span class="monthly-kpi-label">Avg 文字/hr</span>
                            ${t.avg_chars_per_hour !== null ? formatDeltaBadge(t.avg_chars_per_hour, p?.avg_chars_per_hour) : ''}
                        </div>
                        <div class="monthly-kpi-value">${t.avg_chars_per_hour !== null ? formatInt(t.avg_chars_per_hour) : '—'}</div>
                        ${t.avg_chars_per_hour !== null ? formatPaceBar(t.avg_chars_per_hour, p?.avg_chars_per_hour, p?.avg_chars_per_hour ? formatInt(p.avg_chars_per_hour) : undefined) : ''}
                    </div>
                </div>
            </div>
        `;
    }

    private renderActiveTitlesStrip(titles: TitleMonthlyTotal[]): string {
        const sortMode = this.state.activeTitleSort;
        const pctOf = (t: TitleMonthlyTotal) =>
            t.target_units > 0 ? Math.min(100, (t.lifetime_units / t.target_units) * 100) : -1;

        const pinOrder = new Map<string, number>();
        this.state.pinnedTitleKeys.forEach((k, idx) => pinOrder.set(k, idx));

        const pinned: TitleMonthlyTotal[] = [];
        const unpinned: TitleMonthlyTotal[] = [];
        for (const t of titles) {
            if (pinOrder.has(pinKeyForTitle(t))) {
                pinned.push(t);
            } else {
                unpinned.push(t);
            }
        }
        // Pinned titles stay in their pinned order and are never reordered by the sort selector.
        pinned.sort((a, b) => (pinOrder.get(pinKeyForTitle(a)) ?? 0) - (pinOrder.get(pinKeyForTitle(b)) ?? 0));

        unpinned.sort((a, b) => {
            switch (sortMode) {
                case 'recent':
                    return b.last_date.localeCompare(a.last_date) || b.minutes - a.minutes;
                case 'month_time':
                    return b.minutes - a.minutes || b.last_date.localeCompare(a.last_date);
                case 'all_time':
                    return b.lifetime_minutes - a.lifetime_minutes || b.minutes - a.minutes;
                case 'progress':
                    return pctOf(b) - pctOf(a) || b.minutes - a.minutes;
                case 'eta': {
                    const aEta = a.eta_hours ?? Number.POSITIVE_INFINITY;
                    const bEta = b.eta_hours ?? Number.POSITIVE_INFINITY;
                    return aEta - bEta || b.minutes - a.minutes;
                }
                case 'chars':
                    return b.characters - a.characters || b.minutes - a.minutes;
                case 'title':
                    return a.title.localeCompare(b.title);
                default:
                    return b.last_date.localeCompare(a.last_date);
            }
        });

        const ordered = [...pinned, ...unpinned];
        const minVisible = Math.max(12, pinned.length);
        const visible = this.state.showAllActiveTitles ? ordered : ordered.slice(0, minVisible);
        const activeFilter = this.state.titleFilter.trim().toLowerCase();
        const hasMore = ordered.length > minVisible;
        return `
            <section class="monthly-titles-strip">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">
                        Active Titles (${titles.length})
                        ${pinned.length > 0 ? `<span class="monthly-pinned-badge">${pinned.length} pinned</span>` : ''}
                    </h3>
                    <div class="monthly-logs-controls">
                        <select id="monthly-active-sort" class="monthly-month-select" style="font-size:0.8rem; padding:0.25rem 0.5rem;" aria-label="Sort active titles">
                            <option value="recent" ${sortMode === 'recent' ? 'selected' : ''}>Sort: Recent</option>
                            <option value="month_time" ${sortMode === 'month_time' ? 'selected' : ''}>Sort: Time (Month)</option>
                            <option value="all_time" ${sortMode === 'all_time' ? 'selected' : ''}>Sort: Time (All Time)</option>
                            <option value="progress" ${sortMode === 'progress' ? 'selected' : ''}>Sort: Progress %</option>
                            <option value="eta" ${sortMode === 'eta' ? 'selected' : ''}>Sort: Closest to Done</option>
                            <option value="chars" ${sortMode === 'chars' ? 'selected' : ''}>Sort: 文字 (Month)</option>
                            <option value="title" ${sortMode === 'title' ? 'selected' : ''}>Sort: Title (A–Z)</option>
                        </select>
                        ${hasMore ? `
                            <button type="button" class="monthly-chart-tab ${this.state.showAllActiveTitles ? 'is-active' : ''}" id="monthly-toggle-all-titles">
                                ${this.state.showAllActiveTitles ? `Show top ${minVisible}` : `Show all ${ordered.length}`}
                            </button>
                        ` : ''}
                    </div>
                </div>
                <div class="monthly-titles-grid">
                    ${visible.map(t => {
                        const pKey = pinKeyForTitle(t);
                        const isPinned = pinOrder.has(pKey);
                        const isActive = activeFilter === t.title.toLowerCase();
                        const hasProgress = t.target_units > 0;
                        const coverUrl = t.cover_filename
                            ? `/api/covers/file/${encodeURIComponent(t.cover_filename)}`
                            : '';
                        const coverHtml = t.cover_filename
                            ? `<img class="monthly-title-cover ${t.is_media ? '' : 'is-artwork'}" src="${escapeAttribute(coverUrl)}" alt="" loading="lazy" />`
                            : `<div class="monthly-title-icon-box" style="color:${escapeHTML(t.color)};">${categoryIconSvg(t.category, 22)}</div>`;
                        const statParts = [
                            sortMode === 'all_time'
                                ? `${formatReadableDuration(t.lifetime_minutes)} total`
                                : formatReadableDuration(t.minutes),
                        ];
                        if (t.characters > 0) {
                            statParts.push(`${formatInt(t.characters)} 文字`);
                            if (t.minutes > 0) {
                                statParts.push(`${formatInt((t.characters * 60) / t.minutes)} 文字/hr`);
                            }
                        }
                        if (t.pages > 0) {
                            statParts.push(`${formatInt(t.pages)}p`);
                        }

                        let progressHtml = '';
                        if (hasProgress) {
                            const pct = Math.min(100, Math.round((t.lifetime_units / t.target_units) * 1000) / 10);
                            const etaText = t.eta_hours !== null ? ` · ~${Math.round(t.eta_hours)}h left` : '';
                            const progressText = t.target_unit_type === 'minutes'
                                ? `${formatReadableDuration(t.lifetime_units)} / ${formatReadableDuration(t.target_units)}`
                                : `${formatInt(t.lifetime_units)} / ${formatInt(t.target_units)} ${t.target_unit_type === 'pages' ? 'p' : '文字'}`;
                            progressHtml = `
                                <div class="monthly-progress-track">
                                    <div class="monthly-progress-fill" style="width:${pct}%;"></div>
                                </div>
                                <div class="monthly-progress-label">${progressText} · <strong>${pct}%</strong>${etaText}</div>
                            `;
                        }

                        const openAttr = (t.is_media || t.cover_filename || t.category === 'Art')
                            ? `data-open-media="${t.media_id}" title="Open ${escapeHTML(t.title)} page"`
                            : `data-filter-title="${escapeHTML(t.title)}" title="Filter logs for ${escapeHTML(t.title)}"`;

                        return `
                            <div class="monthly-title-card ${hasProgress ? 'has-progress' : ''} ${isPinned ? 'is-pinned' : ''} ${isActive ? 'is-active' : ''}">
                                <button type="button" class="monthly-title-card-main" ${openAttr}>
                                    ${coverHtml}
                                    <div class="monthly-title-meta">
                                        <div class="monthly-title-name">${escapeHTML(t.title)}</div>
                                        <div class="monthly-title-stats">${escapeHTML(t.category)} · ${statParts.join(' · ')}</div>
                                        ${progressHtml}
                                    </div>
                                </button>
                                <div class="monthly-title-actions">
                                    <button type="button" class="monthly-title-pin-btn ${isPinned ? 'is-pinned' : ''}" data-pin-title="${escapeHTML(pKey)}" title="${isPinned ? 'Unpin from focus' : 'Pin to top (unaffected by sorting)'}" aria-label="${isPinned ? 'Unpin' : 'Pin'} ${escapeHTML(t.title)}">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="${isPinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"></path><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"></path></svg>
                                    </button>
                                    <button type="button" class="monthly-title-filter-btn ${isActive ? 'is-active' : ''}" data-filter-title="${escapeHTML(t.title)}" title="Filter Monthly table to ${escapeHTML(t.title)}">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon></svg>
                                    </button>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            </section>
        `;
    }

    private renderRollupCard(snap: MonthlySnapshot): string {
        return `
            <div class="monthly-card">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Rollup</h3>
                </div>
                <table class="monthly-mini-table">
                    <thead>
                        <tr><th>Group</th><th>Time</th><th>文字</th><th>Pages</th></tr>
                    </thead>
                    <tbody>
                        ${snap.rollup_totals.length === 0
                            ? `<tr><td colspan="4" style="text-align:center; color:var(--text-secondary);">No data</td></tr>`
                            : snap.rollup_totals.map(r => `
                                <tr>
                                    <td><strong>${escapeHTML(r.rollup_group)}</strong></td>
                                    <td>${formatHoursMinutes(r.minutes)}</td>
                                    <td>${r.characters > 0 ? formatInt(r.characters) : '—'}</td>
                                    <td>${r.pages > 0 ? formatInt(r.pages) : '—'}</td>
                                </tr>
                            `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    private renderCategoryCard(snap: MonthlySnapshot): string {
        return `
            <div class="monthly-card">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">By Category</h3>
                    ${this.state.categoryFilter ? `<button type="button" class="btn btn-ghost" id="monthly-clear-cat" style="padding:0.1rem 0.4rem; font-size:0.75rem;">Reset</button>` : ''}
                </div>
                <table class="monthly-mini-table">
                    <thead>
                        <tr><th>Category</th><th>Time</th><th>文字</th><th>Pages</th></tr>
                    </thead>
                    <tbody>
                        ${snap.category_totals.length === 0
                            ? `<tr><td colspan="4" style="text-align:center; color:var(--text-secondary);">No data</td></tr>`
                            : snap.category_totals.map(c => `
                                <tr>
                                    <td>
                                        <button type="button" class="monthly-cat-pill ${this.state.categoryFilter === c.category ? 'is-active' : ''}" data-filter-cat="${escapeHTML(c.category)}">
                                            <span style="color:${escapeHTML(c.color)}; display:inline-flex;">${categoryIconSvg(c.category, 13)}</span>
                                            <span>${escapeHTML(c.category)}</span>
                                        </button>
                                    </td>
                                    <td>${formatHoursMinutes(c.minutes)}</td>
                                    <td>${c.characters > 0 ? formatInt(c.characters) : '—'}</td>
                                    <td>${c.pages > 0 ? formatInt(c.pages) : '—'}</td>
                                </tr>
                            `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    private renderAnkiCard(snap: MonthlySnapshot): string {
        const a = snap.anki_summary;
        return `
            <div class="monthly-card">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Anki (${a.days_logged}d)</h3>
                    <button type="button" class="btn btn-ghost" id="monthly-open-anki-inline" style="padding:0.1rem 0.45rem; font-size:0.76rem;">Edit</button>
                </div>
                <div class="monthly-kpi-grid">
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Avg Mins/Day</div>
                        <div class="monthly-kpi-value">${a.days_logged > 0 ? `${Math.round(a.avg_minutes_per_day)}m` : '—'}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Avg Cards/Day</div>
                        <div class="monthly-kpi-value">${a.days_logged > 0 ? formatInt(a.avg_reviews_per_day) : '—'}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Young %</div>
                        <div class="monthly-kpi-value">${formatPct(a.avg_young_pct)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Mature %</div>
                        <div class="monthly-kpi-value">${formatPct(a.avg_mature_pct)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Total Mins</div>
                        <div class="monthly-kpi-value">${formatHoursMinutes(a.total_minutes)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Added</div>
                        <div class="monthly-kpi-value">${formatInt(a.total_added)}</div>
                    </div>
                </div>
            </div>
        `;
    }

    private renderChartsMarkup(): string {
        const showImmersion = this.state.chartTab === 'all' || this.state.chartTab === 'immersion';
        const showAnki = this.state.chartTab === 'all' || this.state.chartTab === 'anki';

        return `
            <div class="monthly-charts-grid">
                ${showImmersion ? `
                    <div class="monthly-chart-box">
                        <h4>Immersion Source (Time by Category)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-immersion-source"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>Percentage of Total Immersion Time (By Title)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-title-pie"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>Time by Source (Hours)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-title-bar"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>Daily Immersion Composition (Stacked Hours)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-daily-time"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>文字 / 日 (Daily Characters)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-daily-chars"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>Avg 文字/hr (Daily Reading Speed)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-daily-speed"></canvas></div>
                    </div>
                ` : ''}
                ${showAnki ? `
                    <div class="monthly-chart-box">
                        <h4>Anki: Young &amp; Mature Retention (%)</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-anki-retention"></canvas></div>
                    </div>
                    <div class="monthly-chart-box">
                        <h4>Anki: Mins / Day</h4>
                        <div class="monthly-chart-canvas-wrap"><canvas id="chart-anki-mins"></canvas></div>
                    </div>
                ` : ''}
            </div>
        `;
    }

    private renderCategoryDrawer(categories: Category[]): string {
        return `
            <div class="monthly-drawer">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Manage Categories (Add Art, Writing, Custom Groups)</h3>
                </div>
                <form class="monthly-inline-form" id="monthly-add-cat-form">
                    <label>Name<input type="text" id="cat-name" placeholder="e.g. Drawing" required /></label>
                    <label>Color<input type="color" id="cat-color" value="#f5c2e7" style="height:34px; width:54px; padding:2px;" /></label>
                    <label>Rollup Group
                        <select id="cat-rollup">
                            <option value="Reading">Reading</option>
                            <option value="Listening">Listening</option>
                            <option value="Output">Output</option>
                            <option value="Creative" selected>Creative</option>
                            <option value="Anki">Anki</option>
                            <option value="Other">Other</option>
                        </select>
                    </label>
                    <label style="flex-direction:row; align-items:center; gap:0.35rem; padding-bottom:0.4rem;">
                        <input type="checkbox" id="cat-is-media" /> Media Library item
                    </label>
                    <label style="flex-direction:row; align-items:center; gap:0.35rem; padding-bottom:0.4rem;">
                        <input type="checkbox" id="cat-tracks-chars" /> Tracks 文字
                    </label>
                    <label style="flex-direction:row; align-items:center; gap:0.35rem; padding-bottom:0.4rem;">
                        <input type="checkbox" id="cat-tracks-pages" /> Tracks Pages
                    </label>
                    <button type="submit" class="btn btn-primary">Save Category</button>
                </form>
                <div class="monthly-table-wrap">
                    <table class="monthly-mini-table">
                        <thead>
                            <tr><th>Name</th><th>Rollup</th><th>Media?</th><th>文字</th><th>Pages</th><th></th></tr>
                        </thead>
                        <tbody>
                            ${categories.map(c => `
                                <tr>
                                    <td><span style="color:${escapeHTML(c.color)}; margin-right:6px; display:inline-flex; vertical-align:middle;">${categoryIconSvg(c.name, 13)}</span>${escapeHTML(c.name)}</td>
                                    <td>${escapeHTML(c.rollup_group)}</td>
                                    <td>${c.is_media ? 'Yes' : 'Project'}</td>
                                    <td>${c.tracks_chars ? 'Yes' : '—'}</td>
                                    <td>${c.tracks_pages ? 'Yes' : '—'}</td>
                                    <td><button type="button" class="monthly-row-delete" data-delete-cat="${c.id}" title="Delete category">&times;</button></td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    private renderAnkiDrawer(ankiRows: AnkiDaily[], defaultDate: string): string {
        const existing = ankiRows.find(a => a.date === defaultDate);
        const daysInMonth = this.state.snapshot?.days_in_month ?? 31;
        const minDate = `${this.state.month}-01`;
        const maxDate = `${this.state.month}-${String(daysInMonth).padStart(2, '0')}`;
        return `
            <div class="monthly-drawer">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Daily Anki Log (${ankiRows.length} days this month)</h3>
                </div>
                <form class="monthly-inline-form" id="monthly-anki-form">
                    <label>Date<input type="date" id="anki-date" value="${defaultDate}" min="${minDate}" max="${maxDate}" required /></label>
                    <label>Reviews<input type="number" inputmode="numeric" id="anki-count" min="0" value="${existing ? existing.review_count : 0}" style="width:85px;" /></label>
                    <label>Mins<input type="number" inputmode="numeric" id="anki-mins" min="0" value="${existing ? existing.minutes : 0}" style="width:75px;" /></label>
                    <label>Young %<input type="number" inputmode="decimal" id="anki-young" step="0.1" min="0" max="100" value="${existing?.young_pct ?? ''}" placeholder="e.g. 88.5" style="width:85px;" /></label>
                    <label>Mature %<input type="number" inputmode="decimal" id="anki-mature" step="0.1" min="0" max="100" value="${existing?.mature_pct ?? ''}" placeholder="e.g. 92.0" style="width:85px;" /></label>
                    <label>Added<input type="number" inputmode="numeric" id="anki-added" min="0" value="${existing ? existing.added : 0}" style="width:75px;" /></label>
                    <label>Notes<input type="text" id="anki-notes" value="${escapeAttribute(existing?.notes ?? '')}" placeholder="Optional notes" /></label>
                    <button type="submit" class="btn btn-primary">Save Day</button>
                </form>
                ${ankiRows.length > 0 ? `
                    <div class="monthly-table-wrap" style="max-height:220px; overflow-y:auto;">
                        <table class="monthly-mini-table">
                            <thead>
                                <tr><th>Date</th><th>Reviews</th><th>Mins</th><th>Young %</th><th>Mature %</th><th>Added</th><th>Notes</th><th></th></tr>
                            </thead>
                            <tbody>
                                ${ankiRows.slice().reverse().map(a => `
                                    <tr>
                                        <td>${escapeHTML(a.date)}</td>
                                        <td>${formatInt(a.review_count)}</td>
                                        <td>${a.minutes}m</td>
                                        <td>${formatPct(a.young_pct)}</td>
                                        <td>${formatPct(a.mature_pct)}</td>
                                        <td>${formatInt(a.added)}</td>
                                        <td style="text-align:left;">${escapeHTML(a.notes)}</td>
                                        <td><button type="button" class="monthly-row-delete" data-delete-anki="${escapeHTML(a.date)}" title="Delete">&times;</button></td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                ` : '<p class="monthly-status-toast">No Anki entries logged for this month yet.</p>'}
            </div>
        `;
    }

    private renderLogRowsBody(
        rows: MonthlyLogRow[],
        categories: Category[],
        catColors: Map<string, string>,
    ): string {
        if (rows.length === 0) {
            return `<tr><td colspan="11" style="text-align:center; padding:1.5rem; color:var(--text-secondary);">No logs for ${escapeHTML(formatMonthLabel(this.state.month))} matching your filter.</td></tr>`;
        }

        if (!this.state.groupByDay || this.state.sortField !== 'date') {
            return rows.map(row => this.renderLogRow(row, categories, catColors)).join('');
        }

        // Group by date with daily subtotal headers
        const groups = new Map<string, MonthlyLogRow[]>();
        for (const r of rows) {
            const list = groups.get(r.date) ?? [];
            list.push(r);
            groups.set(r.date, list);
        }

        const parts: string[] = [];
        for (const [date, dayRows] of groups) {
            const dMins = dayRows.reduce((s, r) => s + r.duration_minutes, 0);
            const dChars = dayRows.reduce((s, r) => s + r.characters, 0);
            const dPages = dayRows.reduce((s, r) => s + r.pages, 0);
            parts.push(`
                <tr class="monthly-day-header-row">
                    <td colspan="11">
                        <div class="monthly-day-header">
                            <span class="monthly-day-header-date">${escapeHTML(formatDayHeading(date))} <span style="font-weight:400; color:var(--text-secondary);">(${dayRows.length})</span></span>
                            <div class="monthly-day-header-totals">
                                <span><strong>${formatHoursMinutes(dMins)}</strong></span>
                                ${dChars > 0 ? `<span>${formatInt(dChars)} 文字</span>` : ''}
                                ${dPages > 0 ? `<span>${formatInt(dPages)}p</span>` : ''}
                            </div>
                        </div>
                    </td>
                </tr>
            `);
            for (const row of dayRows) {
                parts.push(this.renderLogRow(row, categories, catColors));
            }
        }
        return parts.join('');
    }

    private renderLogRow(
        row: MonthlyLogRow,
        categories: Category[],
        catColors: Map<string, string>,
    ): string {
        const cph = row.characters > 0 && row.duration_minutes > 0
            ? formatInt((row.characters * 60) / row.duration_minutes)
            : '—';
        const pph = row.pages > 0 && row.duration_minutes > 0
            ? formatInt((row.pages * 60) / row.duration_minutes)
            : '—';
        const checked = this.state.selectedLogIds.has(row.id) ? 'checked' : '';
        const catNames = new Set(categories.map(c => c.name));
        const extraCatOption = !catNames.has(row.category)
            ? `<option value="${escapeHTML(row.category)}" selected>${escapeHTML(row.category)}</option>`
            : '';
        const color = catColors.get(row.category) ?? '#7aa2f7';

        const ytVideo = parseYouTubeLogNote(row.notes);
        const isArtRow = row.category === 'Art';
        const artBadgesHtml = isArtRow ? renderDrawingTagBadgesHtml(row.tags, row.notes, row.title) : '';
        let iconOrCover: string;
        if (ytVideo) {
            iconOrCover = `<button type="button" class="monthly-grid-thumb-btn" data-open-media="${row.media_id}" title="Open in Library">
                    <img class="monthly-grid-thumb is-youtube" src="${escapeAttribute(ytVideo.thumbnailUrl)}" data-fallback-src="${escapeAttribute(ytVideo.fallbackThumbnailUrl)}" alt="" loading="lazy" />
               </button>`;
        } else if (row.thumbnail_filename) {
            const thumbUrl = `/api/covers/file/${encodeURIComponent(row.thumbnail_filename)}`;
            iconOrCover = `<button type="button" class="monthly-grid-thumb-btn" data-open-media="${row.media_id}" title="Open in Library">
                    <img class="monthly-grid-thumb is-log-thumb is-artwork" src="${escapeAttribute(thumbUrl)}" alt="" loading="lazy" />
               </button>`;
        } else if (row.cover_filename) {
            iconOrCover = `<button type="button" class="monthly-grid-thumb-btn" data-open-media="${row.media_id}" title="Open in Library">
                    <img class="monthly-grid-thumb" src="/api/covers/file/${encodeURIComponent(row.cover_filename)}" alt="" loading="lazy" />
               </button>`;
        } else if (row.is_media || row.category === 'Art') {
            iconOrCover = `<button type="button" class="monthly-grid-thumb-btn" data-open-media="${row.media_id}" title="Open in Library">
                    <span class="monthly-grid-icon" style="color:${escapeHTML(color)};">${categoryIconSvg(row.category, 13)}</span>
               </button>`;
        } else {
            iconOrCover = `<span class="monthly-grid-icon" style="color:${escapeHTML(color)};" title="${escapeHTML(row.category)} project">${categoryIconSvg(row.category, 13)}</span>`;
        }

        return `
            <tr data-log-id="${row.id}">
                <td class="m-col-check"><input type="checkbox" class="monthly-row-check" data-log-id="${row.id}" ${checked} /></td>
                <td class="m-col-date"><input type="date" class="monthly-cell-input" data-field="date" value="${escapeHTML(row.date)}" style="width:128px;" /></td>
                <td class="m-col-title">
                    <div class="monthly-title-cell">
                        ${iconOrCover}
                        <input type="text" class="monthly-cell-input" data-field="title" list="monthly-title-suggestions" value="${escapeHTML(row.title)}" />
                        ${artBadgesHtml}
                    </div>
                </td>
                <td class="m-col-cat">
                    <span class="monthly-cat-select-wrap" style="--cat-color:${escapeHTML(color)};">
                        <span style="color:${escapeHTML(color)}; display:inline-flex;">${categoryIconSvg(row.category, 12)}</span>
                        <select class="monthly-cell-select" data-field="category">
                            ${extraCatOption}
                            ${categories.map(c => `<option value="${escapeHTML(c.name)}" ${c.name === row.category ? 'selected' : ''}>${escapeHTML(c.name)}</option>`).join('')}
                        </select>
                    </span>
                </td>
                <td class="m-col-mins" data-label="Min"><input type="number" inputmode="numeric" min="0" class="monthly-cell-input num" data-field="duration_minutes" value="${row.duration_minutes}" /></td>
                <td class="m-col-chars" data-label="文字"><input type="number" inputmode="numeric" min="0" class="monthly-cell-input num-wide" data-field="characters" value="${row.characters}" /></td>
                <td class="monthly-cell-derived">${cph}</td>
                <td class="m-col-pages" data-label="Pages"><input type="number" inputmode="numeric" min="0" class="monthly-cell-input num" data-field="pages" value="${row.pages}" /></td>
                <td class="monthly-cell-derived">${pph}</td>
                <td class="m-col-notes">
                    <div class="monthly-notes-cell">
                        <input type="text" class="monthly-cell-input" data-field="notes" placeholder="Notes…" value="${escapeHTML(row.notes)}" style="min-width:110px;" />
                        ${isArtRow ? `<button type="button" class="monthly-note-art-btn" data-edit-drawing="${row.id}" title="${row.thumbnail_filename ? 'Edit drawing & picture' : 'Add drawing picture & tags'}" aria-label="Edit drawing"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" ry="2"></rect><circle cx="8.5" cy="10.5" r="1.5"></circle><polyline points="21 15 16 10 5 19"></polyline></svg></button>` : ''}
                        ${ytVideo ? `<a class="monthly-note-yt-link" href="${escapeAttribute(ytVideo.url)}" target="_blank" rel="noopener noreferrer" title="Watch on YouTube: ${escapeAttribute(ytVideo.title)}" aria-label="Watch on YouTube"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg></a>` : ''}
                    </div>
                </td>
                <td class="m-col-del"><button type="button" class="monthly-row-delete" data-delete-log="${row.id}" title="Delete row">&times;</button></td>
            </tr>
        `;
    }

    private bindEvents(): void {
        this.container.querySelector('#monthly-prev')?.addEventListener('click', () => {
            void this.loadData(shiftYearMonth(this.state.month, -1));
        });
        this.container.querySelector('#monthly-next')?.addEventListener('click', () => {
            void this.loadData(shiftYearMonth(this.state.month, 1));
        });
        this.container.querySelector('#monthly-today')?.addEventListener('click', () => {
            void this.loadData(currentYearMonth());
        });
        this.container.querySelector<HTMLSelectElement>('#monthly-select')?.addEventListener('change', e => {
            const val = (e.currentTarget as HTMLSelectElement).value;
            if (val) void this.loadData(val);
        });

        const filterInput = this.container.querySelector<HTMLInputElement>('#monthly-title-filter');
        filterInput?.addEventListener('input', e => {
            const val = (e.currentTarget as HTMLInputElement).value;
            const pos = (e.currentTarget as HTMLInputElement).selectionStart ?? val.length;
            this.state = { ...this.state, titleFilter: val };
            this.render();
            void this.renderCharts();
            const nextInput = this.container.querySelector<HTMLInputElement>('#monthly-title-filter');
            if (nextInput) {
                nextInput.focus();
                nextInput.setSelectionRange(pos, pos);
            }
        });

        this.container.querySelector('#monthly-clear-filters')?.addEventListener('click', () => {
            this.state = { ...this.state, titleFilter: '', categoryFilter: null, dateFilter: null };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelector('#monthly-clear-cat')?.addEventListener('click', () => {
            this.state = { ...this.state, categoryFilter: null };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-filter-cat]').forEach(btn => {
            btn.addEventListener('click', () => {
                const cat = btn.dataset.filterCat ?? null;
                this.state = {
                    ...this.state,
                    categoryFilter: this.state.categoryFilter === cat ? null : cat,
                };
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-pin-title]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.pinTitle ?? '';
                if (!key) return;
                const current = this.state.pinnedTitleKeys;
                const next = current.includes(key)
                    ? current.filter(k => k !== key)
                    : [...current, key];
                this.state = { ...this.state, pinnedTitleKeys: next };
                try {
                    localStorage.setItem(PINNED_TITLES_SETTING_KEY, JSON.stringify(next));
                } catch {
                    // ignore
                }
                void setSetting(PINNED_TITLES_SETTING_KEY, JSON.stringify(next)).catch(() => undefined);
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-filter-title]').forEach(btn => {
            btn.addEventListener('click', () => {
                const title = btn.dataset.filterTitle ?? '';
                const same = this.state.titleFilter.trim().toLowerCase() === title.toLowerCase();
                this.state = { ...this.state, titleFilter: same ? '' : title };
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-open-media]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = Number(btn.dataset.openMedia);
                if (id) this.openMediaInLibrary(id);
            });
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-open-lightbox]').forEach(btn => {
            btn.addEventListener('click', () => {
                const src = btn.dataset.lightboxSrc ?? '';
                if (!src) return;
                this.openImageLightbox({
                    src,
                    title: btn.dataset.lightboxTitle ?? '',
                    meta: btn.dataset.lightboxMeta ?? '',
                    filterTitle: btn.dataset.lightboxFilterTitle ?? undefined,
                });
            });
        });

        this.container.querySelectorAll<HTMLImageElement>('img.monthly-grid-thumb.is-youtube[data-fallback-src]').forEach(img => {
            img.addEventListener('error', () => {
                if (img.dataset.fallbackApplied) return;
                img.dataset.fallbackApplied = '1';
                const fb = img.dataset.fallbackSrc;
                if (fb) img.src = fb;
            });
        });

        this.container.querySelector<HTMLSelectElement>('#monthly-active-sort')?.addEventListener('change', e => {
            const val = (e.currentTarget as HTMLSelectElement).value as ActiveTitleSort;
            try {
                localStorage.setItem('mochieater_active_title_sort', val);
            } catch {
                // ignore
            }
            this.state = { ...this.state, activeTitleSort: val };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelector('#monthly-toggle-all-titles')?.addEventListener('click', () => {
            this.state = { ...this.state, showAllActiveTitles: !this.state.showAllActiveTitles };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelector('#monthly-toggle-group-day')?.addEventListener('click', () => {
            this.state = { ...this.state, groupByDay: !this.state.groupByDay };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-sort]').forEach(btn => {
            btn.addEventListener('click', () => {
                const field = btn.dataset.sort as SortField;
                const nextDir = this.state.sortField === field && this.state.sortDir === 'desc' ? 'asc' : 'desc';
                this.state = { ...this.state, sortField: field, sortDir: nextDir };
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelector('#monthly-toggle-prev-overlay')?.addEventListener('click', () => {
            this.state = { ...this.state, showPrevMonthOverlay: !this.state.showPrevMonthOverlay };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-chart-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.chartTab as ChartTabMode;
                this.state = { ...this.state, chartTab: tab };
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelector('#monthly-toggle-categories')?.addEventListener('click', () => {
            this.state = { ...this.state, showCategoryDrawer: !this.state.showCategoryDrawer };
            this.render();
            void this.renderCharts();
        });

        const toggleAnki = () => {
            this.state = { ...this.state, showAnkiDrawer: !this.state.showAnkiDrawer };
            this.render();
            void this.renderCharts();
        };
        this.container.querySelector('#monthly-toggle-anki')?.addEventListener('click', toggleAnki);
        this.container.querySelector('#monthly-open-anki-inline')?.addEventListener('click', toggleAnki);

        // Add Drawing modal button
        this.container.querySelector('#monthly-add-drawing-btn')?.addEventListener('click', async () => {
            const defaultDate = this.state.month === currentYearMonth()
                ? todayIsoDate()
                : `${this.state.month}-01`;
            const committed = await showDrawingLogModal({ defaultDate });
            if (committed) {
                this.state = { ...this.state, statusMessage: 'Added drawing' };
                await this.loadData();
            }
        });

        // Edit Drawing / attach photo button on Art rows
        this.container.querySelectorAll<HTMLButtonElement>('[data-edit-drawing]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const logId = Number(btn.dataset.editDrawing);
                const row = this.state.snapshot?.logs.find(l => l.id === logId);
                if (!row) return;
                const committed = await showDrawingLogModal({ editLog: row });
                if (committed) {
                    this.state = { ...this.state, statusMessage: 'Updated drawing' };
                    await this.loadData();
                }
            });
        });

        // Quick-add log form
        const qaForm = this.container.querySelector<HTMLFormElement>('#monthly-quick-add-form');
        qaForm?.addEventListener('submit', async e => {
            e.preventDefault();
            const date = (this.container.querySelector('#qa-date') as HTMLInputElement).value;
            const title = (this.container.querySelector('#qa-title') as HTMLInputElement).value.trim();
            const category = (this.container.querySelector('#qa-category') as HTMLSelectElement).value;
            const duration_minutes = Number((this.container.querySelector('#qa-mins') as HTMLInputElement).value) || 0;
            const characters = Number((this.container.querySelector('#qa-chars') as HTMLInputElement).value) || 0;
            const pages = Number((this.container.querySelector('#qa-pages') as HTMLInputElement).value) || 0;
            const notes = (this.container.querySelector('#qa-notes') as HTMLInputElement).value.trim();
            if (!date || !title) return;
            if (duration_minutes <= 0 && characters <= 0 && pages <= 0) {
                this.state = { ...this.state, error: 'Enter minutes, characters, or pages before adding.' };
                this.render();
                void this.renderCharts();
                return;
            }

            try {
                await createMonthlyLog({ date, title, category, duration_minutes, characters, pages, notes });
                this.state = { ...this.state, statusMessage: 'Added entry' };
                this.notifyDataChanged();
                await this.loadData();
            } catch (err) {
                this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                this.render();
                void this.renderCharts();
            }
        });

        this.container.querySelector<HTMLInputElement>('#qa-title')?.addEventListener('change', e => {
            const val = (e.currentTarget as HTMLInputElement).value.trim();
            const match = this.state.snapshot?.title_suggestions.find(s => s.title === val && s.category);
            if (match) {
                const sel = this.container.querySelector<HTMLSelectElement>('#qa-category');
                if (sel) sel.value = match.category;
            }
        });

        // Inline edits on log rows
        this.container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.monthly-log-table [data-field]').forEach(el => {
            el.addEventListener('change', async () => {
                const tr = el.closest('tr');
                const id = Number(tr?.dataset.logId);
                const field = el.dataset.field;
                if (!id || !field) return;

                const payload: Record<string, string | number> = {};
                if (field === 'duration_minutes' || field === 'characters' || field === 'pages') {
                    payload[field] = Math.max(0, Number(el.value) || 0);
                } else {
                    payload[field] = el.value;
                }

                try {
                    await updateMonthlyLog(id, payload);
                    this.state = { ...this.state, statusMessage: 'Saved' };
                    this.notifyDataChanged();
                    await this.loadData();
                } catch (err) {
                    this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                    this.render();
                    void this.renderCharts();
                }
            });
        });

        // Row selection & bulk delete
        this.container.querySelector<HTMLInputElement>('#monthly-select-all')?.addEventListener('change', e => {
            const checked = (e.currentTarget as HTMLInputElement).checked;
            const next = new Set<number>();
            if (checked) {
                for (const row of this.getFilteredLogs()) next.add(row.id);
            }
            this.state = { ...this.state, selectedLogIds: next };
            this.render();
            void this.renderCharts();
        });

        this.container.querySelectorAll<HTMLInputElement>('.monthly-row-check').forEach(cb => {
            cb.addEventListener('change', () => {
                const id = Number(cb.dataset.logId);
                const next = new Set(this.state.selectedLogIds);
                if (cb.checked) next.add(id);
                else next.delete(id);
                this.state = { ...this.state, selectedLogIds: next };
                this.render();
                void this.renderCharts();
            });
        });

        this.container.querySelector('#monthly-bulk-delete')?.addEventListener('click', async () => {
            const ids = Array.from(this.state.selectedLogIds);
            if (ids.length === 0) return;
            const confirmed = await customConfirm(
                'Delete Selected Logs',
                `Permanently delete ${ids.length} selected log entr${ids.length === 1 ? 'y' : 'ies'}?`,
                'btn-danger',
                'Delete',
            );
            if (!confirmed) return;
            try {
                await bulkDeleteMonthlyLogs(ids);
                this.state = { ...this.state, selectedLogIds: new Set(), statusMessage: `Deleted ${ids.length} row(s)` };
                this.notifyDataChanged();
                await this.loadData();
            } catch (err) {
                this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                this.render();
                void this.renderCharts();
            }
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-log]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.deleteLog);
                if (!id) return;
                const row = this.state.snapshot?.logs.find(l => l.id === id);
                const label = row ? `"${row.title}" (${row.date})` : `entry #${id}`;
                const confirmed = await customConfirm(
                    'Delete Log',
                    `Permanently delete ${label}?`,
                    'btn-danger',
                    'Delete',
                );
                if (!confirmed) return;
                try {
                    await bulkDeleteMonthlyLogs([id]);
                    this.state = { ...this.state, statusMessage: 'Deleted entry' };
                    this.notifyDataChanged();
                    await this.loadData();
                } catch (err) {
                    this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                    this.render();
                    void this.renderCharts();
                }
            });
        });

        // Category drawer form & deletes
        this.container.querySelector<HTMLFormElement>('#monthly-add-cat-form')?.addEventListener('submit', async e => {
            e.preventDefault();
            const name = (this.container.querySelector('#cat-name') as HTMLInputElement).value.trim();
            const color = (this.container.querySelector('#cat-color') as HTMLInputElement).value;
            const rollup_group = (this.container.querySelector('#cat-rollup') as HTMLSelectElement).value;
            const is_media = (this.container.querySelector('#cat-is-media') as HTMLInputElement).checked;
            const tracks_chars = (this.container.querySelector('#cat-tracks-chars') as HTMLInputElement).checked;
            const tracks_pages = (this.container.querySelector('#cat-tracks-pages') as HTMLInputElement).checked;
            if (!name) return;
            try {
                await upsertCategory({ name, color, rollup_group, is_media, tracks_chars, tracks_pages });
                this.state = { ...this.state, statusMessage: `Saved category "${name}"` };
                await this.loadData();
            } catch (err) {
                this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                this.render();
                void this.renderCharts();
            }
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-cat]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.deleteCat);
                if (!id) return;
                const confirmed = await customConfirm(
                    'Delete Category',
                    'Delete this category? Existing logs will keep their category label.',
                    'btn-danger',
                    'Delete',
                );
                if (!confirmed) return;
                try {
                    await deleteCategory(id);
                    this.state = { ...this.state, statusMessage: 'Deleted category' };
                    await this.loadData();
                } catch (err) {
                    this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                    this.render();
                    void this.renderCharts();
                }
            });
        });

        // Anki drawer date change pre-fills existing day's values so edits don't blank fields
        this.container.querySelector<HTMLInputElement>('#anki-date')?.addEventListener('change', e => {
            const pickedDate = (e.currentTarget as HTMLInputElement).value;
            const existing = this.state.snapshot?.anki_daily.find(a => a.date === pickedDate);
            const setVal = (sel: string, val: string) => {
                const input = this.container.querySelector<HTMLInputElement>(sel);
                if (input) input.value = val;
            };
            setVal('#anki-count', String(existing ? existing.review_count : 0));
            setVal('#anki-mins', String(existing ? existing.minutes : 0));
            setVal('#anki-young', existing?.young_pct != null ? String(existing.young_pct) : '');
            setVal('#anki-mature', existing?.mature_pct != null ? String(existing.mature_pct) : '');
            setVal('#anki-added', String(existing ? existing.added : 0));
            setVal('#anki-notes', existing?.notes ?? '');
        });

        // Anki drawer form & deletes
        this.container.querySelector<HTMLFormElement>('#monthly-anki-form')?.addEventListener('submit', async e => {
            e.preventDefault();
            const date = (this.container.querySelector('#anki-date') as HTMLInputElement).value;
            const review_count = Number((this.container.querySelector('#anki-count') as HTMLInputElement).value) || 0;
            const minutes = Number((this.container.querySelector('#anki-mins') as HTMLInputElement).value) || 0;
            const yRaw = (this.container.querySelector('#anki-young') as HTMLInputElement).value;
            const mRaw = (this.container.querySelector('#anki-mature') as HTMLInputElement).value;
            const added = Number((this.container.querySelector('#anki-added') as HTMLInputElement).value) || 0;
            const notes = (this.container.querySelector('#anki-notes') as HTMLInputElement).value.trim();
            if (!date) return;

            const existing = this.state.snapshot?.anki_daily.find(a => a.date === date);
            try {
                await upsertAnkiDaily({
                    date,
                    review_count,
                    minutes,
                    young_pct: yRaw !== '' ? Number(yRaw) : null,
                    mature_pct: mRaw !== '' ? Number(mRaw) : null,
                    added,
                    young_cards: existing?.young_cards ?? 0,
                    total_cards: existing?.total_cards ?? 0,
                    k_count: existing?.k_count ?? 0,
                    sfa: existing?.sfa ?? '',
                    leeches: existing?.leeches ?? 0,
                    notes,
                });
                this.state = { ...this.state, statusMessage: `Saved Anki for ${date}` };
                await this.loadData();
            } catch (err) {
                this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                this.render();
                void this.renderCharts();
            }
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-anki]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const date = btn.dataset.deleteAnki;
                if (!date) return;
                const confirmed = await customConfirm(
                    'Delete Anki Entry',
                    `Permanently delete the Anki entry for ${date}?`,
                    'btn-danger',
                    'Delete',
                );
                if (!confirmed) return;
                try {
                    await deleteAnkiDaily(date);
                    this.state = { ...this.state, statusMessage: `Deleted Anki ${date}` };
                    await this.loadData();
                } catch (err) {
                    this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                    this.render();
                    void this.renderCharts();
                }
            });
        });
    }

    private async renderCharts(): Promise<void> {
        const snap = this.state.snapshot;
        if (!snap || this.state.chartTab === 'collapsed') return;

        const Chart = await loadChartConstructor();
        const css = getComputedStyle(document.documentElement);
        const cssVar = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
        const textColor = cssVar('--text-secondary', '#d8bfd8');
        const gridColor = `color-mix(in srgb, ${cssVar('--border-color', '#554460')} 45%, transparent)`;
        const themePalette = [
            cssVar('--chart-1', '#f4a6b8'),
            cssVar('--chart-2', '#b8cdda'),
            cssVar('--chart-3', '#e0bbe4'),
            cssVar('--chart-4', '#957DAD'),
            cssVar('--chart-5', '#D291BC'),
            cssVar('--accent-green', '#ffb3ba'),
            cssVar('--accent-blue', '#b19cd9'),
            cssVar('--accent-yellow', '#fadadd'),
            cssVar('--accent-purple', '#f5c0c0'),
            cssVar('--accent-red', '#ff9eaa'),
        ];
        const secondaryChartColor = themePalette[1];
        const tertiaryChartColor = themePalette[2];
        const accentAvgColor = cssVar('--accent-yellow', '#fadadd');
        const ankiPrimary = themePalette[1];
        const ankiSecondary = themePalette[0];
        const dayLabels = snap.daily_series.map(d => String(d.day));

        const showImmersion = this.state.chartTab === 'all' || this.state.chartTab === 'immersion';
        const showAnki = this.state.chartTab === 'all' || this.state.chartTab === 'anki';

        const toggleDateFilter = (dayIdx: number) => {
            const point = snap.daily_series[dayIdx];
            if (!point) return;
            this.state = {
                ...this.state,
                dateFilter: this.state.dateFilter === point.date ? null : point.date,
            };
            this.render();
            void this.renderCharts();
        };

        if (showImmersion) {
            // 1. Immersion Source (Pie by category)
            const totalCatMins = snap.category_totals.reduce((s, c) => s + c.minutes, 0) || 1;
            const c1 = this.container.querySelector<HTMLCanvasElement>('#chart-immersion-source');
            if (c1) {
                this.charts.push(new Chart(c1, {
                    type: 'doughnut',
                    data: {
                        labels: snap.category_totals.map(c => c.category),
                        datasets: [{
                            data: snap.category_totals.map(c => c.minutes),
                            backgroundColor: snap.category_totals.map((_, i) => themePalette[i % themePalette.length]),
                            borderWidth: 1,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (!elements.length) return;
                            const cat = snap.category_totals[elements[0].index]?.category;
                            if (!cat) return;
                            this.state = {
                                ...this.state,
                                categoryFilter: this.state.categoryFilter === cat ? null : cat,
                            };
                            this.render();
                            void this.renderCharts();
                        },
                        plugins: {
                            legend: { position: 'right', labels: { color: textColor, boxWidth: 12 } },
                            tooltip: {
                                callbacks: {
                                    label: ctx => {
                                        const mins = Number(ctx.raw) || 0;
                                        const pct = ((mins / totalCatMins) * 100).toFixed(1);
                                        return ` ${ctx.label}: ${formatHoursMinutes(mins)} (${pct}%)`;
                                    },
                                },
                            },
                        },
                    },
                }));
            }

            // 2. Percentage of Total Immersion Time (Pie by Title)
            const topTitles = snap.title_totals.slice(0, 10);
            const otherMins = snap.title_totals.slice(10).reduce((acc, t) => acc + t.minutes, 0);
            const pieTitles = otherMins > 0
                ? [...topTitles, { title: 'Other', minutes: otherMins }]
                : topTitles.map(t => ({ title: t.title, minutes: t.minutes }));
            const totalTitleMins = pieTitles.reduce((s, t) => s + t.minutes, 0) || 1;

            const c2 = this.container.querySelector<HTMLCanvasElement>('#chart-title-pie');
            if (c2) {
                this.charts.push(new Chart(c2, {
                    type: 'doughnut',
                    data: {
                        labels: pieTitles.map(t => t.title),
                        datasets: [{
                            data: pieTitles.map(t => t.minutes),
                            backgroundColor: pieTitles.map((_, i) => themePalette[i % themePalette.length]),
                            borderWidth: 1,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (!elements.length) return;
                            const chosen = pieTitles[elements[0].index]?.title;
                            if (!chosen || chosen === 'Other') return;
                            const same = this.state.titleFilter.trim().toLowerCase() === chosen.toLowerCase();
                            this.state = { ...this.state, titleFilter: same ? '' : chosen };
                            this.render();
                            void this.renderCharts();
                        },
                        plugins: {
                            legend: { position: 'right', labels: { color: textColor, boxWidth: 10 } },
                            tooltip: {
                                callbacks: {
                                    label: ctx => {
                                        const mins = Number(ctx.raw) || 0;
                                        const pct = ((mins / totalTitleMins) * 100).toFixed(1);
                                        return ` ${ctx.label}: ${formatHoursMinutes(mins)} (${pct}%)`;
                                    },
                                },
                            },
                        },
                    },
                }));
            }

            // 3. Time by Source (Horizontal Bar)
            const barTitles = snap.title_totals.slice(0, 12);
            const c3 = this.container.querySelector<HTMLCanvasElement>('#chart-title-bar');
            if (c3) {
                this.charts.push(new Chart(c3, {
                    type: 'bar',
                    data: {
                        labels: barTitles.map(t => t.title.length > 22 ? `${t.title.slice(0, 22)}…` : t.title),
                        datasets: [{
                            label: 'Time',
                            data: barTitles.map(t => +(t.minutes / 60).toFixed(2)),
                            backgroundColor: barTitles.map((_, i) => themePalette[i % themePalette.length]),
                        }],
                    },
                    options: {
                        indexAxis: 'y',
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (!elements.length) return;
                            const chosen = barTitles[elements[0].index]?.title;
                            if (!chosen) return;
                            const same = this.state.titleFilter.trim().toLowerCase() === chosen.toLowerCase();
                            this.state = { ...this.state, titleFilter: same ? '' : chosen };
                            this.render();
                            void this.renderCharts();
                        },
                        plugins: {
                            legend: { display: false },
                            tooltip: {
                                callbacks: {
                                    label: ctx => {
                                        const t = barTitles[ctx.dataIndex];
                                        return ` ${t.title}: ${formatHoursMinutes(t.minutes)}`;
                                    },
                                },
                            },
                        },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { ticks: { color: textColor }, grid: { display: false } },
                        },
                    },
                }));
            }

            // 4. Daily Immersion Composition (Stacked Bar by Category + Avg + Last Month overlay)
            const c4 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-time');
            if (c4) {
                const activeCats = snap.category_totals.map(c => c.category);
                const catDayMins = new Map<string, number[]>();
                for (const cat of activeCats) {
                    catDayMins.set(cat, new Array<number>(snap.days_in_month).fill(0));
                }
                for (const log of snap.logs) {
                    const dayNum = Number.parseInt(log.date.slice(8, 10), 10);
                    if (dayNum >= 1 && dayNum <= snap.days_in_month) {
                        const arr = catDayMins.get(log.category);
                        if (arr) arr[dayNum - 1] += log.duration_minutes;
                    }
                }

                const datasets: Array<Record<string, unknown>> = activeCats.map((cat, idx) => ({
                    type: 'bar',
                    label: cat,
                    data: (catDayMins.get(cat) ?? []).map(m => +(m / 60).toFixed(2)),
                    backgroundColor: themePalette[idx % themePalette.length],
                    stack: 'daily',
                    order: 2,
                }));

                const avgHrs = +(snap.totals.avg_minutes_per_day / 60).toFixed(2);
                datasets.push({
                    type: 'line',
                    label: `Avg (${formatReadableDuration(snap.totals.avg_minutes_per_day)})`,
                    data: snap.daily_series.map(() => avgHrs),
                    borderColor: accentAvgColor,
                    borderDash: [5, 5],
                    borderWidth: 1.5,
                    pointRadius: 0,
                    stack: 'avg_line',
                    order: 1,
                });

                const prevSeries = this.state.showPrevMonthOverlay ? this.state.prevSnapshot?.daily_series : null;
                if (prevSeries && prevSeries.length > 0) {
                    datasets.push({
                        type: 'line',
                        label: `Last Mo (${this.state.prevSnapshot?.month})`,
                        data: snap.daily_series.map((_, i) =>
                            i < prevSeries.length ? +(prevSeries[i].minutes / 60).toFixed(2) : null
                        ),
                        borderColor: 'rgba(154, 164, 184, 0.72)',
                        borderDash: [3, 3],
                        borderWidth: 1.5,
                        pointRadius: 0,
                        tension: 0.25,
                        stack: 'prev_line',
                        order: 0,
                    });
                }

                this.charts.push(new Chart(c4, {
                    type: 'bar',
                    data: {
                        labels: dayLabels,
                        datasets: datasets as never,
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (elements.length) toggleDateFilter(elements[0].index);
                        },
                        plugins: {
                            legend: { labels: { color: textColor, boxWidth: 10, font: { size: 11 } } },
                            tooltip: {
                                mode: 'index',
                                intersect: false,
                                callbacks: {
                                    title: items => {
                                        const idx = items[0]?.dataIndex;
                                        const pt = idx !== undefined ? snap.daily_series[idx] : null;
                                        return pt ? formatDayHeading(pt.date) : '';
                                    },
                                    label: ctx => {
                                        const val = Number(ctx.raw);
                                        if (!val || val <= 0) return '';
                                        return ` ${ctx.dataset.label}: ${formatReadableDuration(Math.round(val * 60))}`;
                                    },
                                    footer: items => {
                                        const idx = items[0]?.dataIndex;
                                        const pt = idx !== undefined ? snap.daily_series[idx] : null;
                                        if (!pt) return '';
                                        const extra = pt.characters > 0 ? ` · ${formatInt(pt.characters)} 文字` : '';
                                        return `Total: ${formatReadableDuration(pt.minutes)}${extra}`;
                                    },
                                },
                            },
                        },
                        scales: {
                            x: { stacked: true, ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { stacked: true, beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }

            // 5. Daily Characters (文字/日) + Last Month overlay
            const c5 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-chars');
            if (c5) {
                const prevSeries = this.state.showPrevMonthOverlay ? this.state.prevSnapshot?.daily_series : null;
                const charDatasets: Array<Record<string, unknown>> = [{
                    label: 'This Mo',
                    data: snap.daily_series.map(d => d.characters),
                    borderColor: tertiaryChartColor,
                    backgroundColor: `${tertiaryChartColor}26`,
                    fill: true,
                    tension: 0.25,
                }];
                if (prevSeries && prevSeries.length > 0) {
                    charDatasets.push({
                        label: `Last Mo (${this.state.prevSnapshot?.month})`,
                        data: snap.daily_series.map((_, i) => i < prevSeries.length ? prevSeries[i].characters : null),
                        borderColor: 'rgba(154, 164, 184, 0.65)',
                        borderDash: [4, 4],
                        borderWidth: 1.5,
                        pointRadius: 0,
                        tension: 0.25,
                    });
                }
                this.charts.push(new Chart(c5, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: charDatasets as never,
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (elements.length) toggleDateFilter(elements[0].index);
                        },
                        plugins: { legend: { display: Boolean(prevSeries), labels: { color: textColor, boxWidth: 10 } } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }

            // 6. Daily Reading Speed (Avg 文字/hr) + Last Month overlay
            const c6 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-speed');
            if (c6) {
                const prevSeries = this.state.showPrevMonthOverlay ? this.state.prevSnapshot?.daily_series : null;
                const speedDatasets: Array<Record<string, unknown>> = [{
                    label: 'This Mo',
                    data: snap.daily_series.map(d => d.chars_per_hour !== null ? Math.round(d.chars_per_hour) : null),
                    borderColor: secondaryChartColor,
                    spanGaps: true,
                    tension: 0.25,
                }];
                if (prevSeries && prevSeries.length > 0) {
                    speedDatasets.push({
                        label: `Last Mo (${this.state.prevSnapshot?.month})`,
                        data: snap.daily_series.map((_, i) =>
                            i < prevSeries.length && prevSeries[i].chars_per_hour !== null
                                ? Math.round(prevSeries[i].chars_per_hour!)
                                : null
                        ),
                        borderColor: 'rgba(154, 164, 184, 0.65)',
                        borderDash: [4, 4],
                        borderWidth: 1.5,
                        pointRadius: 0,
                        spanGaps: true,
                        tension: 0.25,
                    });
                }
                this.charts.push(new Chart(c6, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: speedDatasets as never,
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        onClick: (_evt, elements) => {
                            if (elements.length) toggleDateFilter(elements[0].index);
                        },
                        plugins: { legend: { display: Boolean(prevSeries), labels: { color: textColor, boxWidth: 10 } } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }
        }

        if (showAnki) {
            // 7. Anki Young & Mature %
            const c7 = this.container.querySelector<HTMLCanvasElement>('#chart-anki-retention');
            if (c7) {
                this.charts.push(new Chart(c7, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: [
                            {
                                label: 'Young %',
                                data: snap.daily_series.map(d => d.anki_young_pct),
                                borderColor: ankiPrimary,
                                spanGaps: true,
                                tension: 0.25,
                            },
                            {
                                label: 'Mature %',
                                data: snap.daily_series.map(d => d.anki_mature_pct),
                                borderColor: ankiSecondary,
                                spanGaps: true,
                                tension: 0.25,
                            },
                        ],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { labels: { color: textColor } } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { min: 50, max: 100, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }

            // 8. Anki Mins / Day
            const c8 = this.container.querySelector<HTMLCanvasElement>('#chart-anki-mins');
            if (c8) {
                this.charts.push(new Chart(c8, {
                    type: 'bar',
                    data: {
                        labels: dayLabels,
                        datasets: [{
                            label: 'Anki Mins',
                            data: snap.daily_series.map(d => d.anki_minutes),
                            backgroundColor: ankiPrimary,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { display: false } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }
        }
    }
}
