import './monthly.css';
import { Component } from '../component';
import { escapeHTML } from '../html';
import { loadChartConstructor } from '../chart_loader';
import { EVENTS } from '../constants';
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
} from './monthly_api';

type ChartTabMode = 'all' | 'immersion' | 'anki' | 'collapsed';

interface MonthlyViewState {
    month: string;
    snapshot: MonthlySnapshot | null;
    loading: boolean;
    error: string | null;
    titleFilter: string;
    categoryFilter: string | null;
    chartTab: ChartTabMode;
    selectedLogIds: Set<number>;
    showCategoryDrawer: boolean;
    showAnkiDrawer: boolean;
    statusMessage: string;
}

const CHART_PALETTE = [
    '#7aa2f7', '#bb9af7', '#7dcfff', '#9ece6a', '#e0af68',
    '#f7768e', '#ff9e64', '#73daca', '#f5c2e7', '#94e2d5',
    '#c0caf5', '#a9b1d6',
];

function currentYearMonth(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

function todayIsoDate(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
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

function formatHoursMinutes(minutes: number): string {
    const rounded = Math.round(minutes);
    const h = Math.floor(rounded / 60);
    const m = Math.abs(rounded % 60);
    return `${h}:${String(m).padStart(2, '0')}`;
}

function formatInt(n: number): string {
    return Math.round(n).toLocaleString('en-US');
}

function formatPct(v: number | null): string {
    if (v === null || !Number.isFinite(v)) return '—';
    return `${v.toFixed(1)}%`;
}

export class MonthlyView extends Component<MonthlyViewState> {
    private charts: Array<{ destroy: () => void }> = [];
    private loadGeneration = 0;

    constructor(container: HTMLElement) {
        super(container, {
            month: currentYearMonth(),
            snapshot: null,
            loading: false,
            error: null,
            titleFilter: '',
            categoryFilter: null,
            chartTab: 'all',
            selectedLogIds: new Set<number>(),
            showCategoryDrawer: false,
            showAnkiDrawer: false,
            statusMessage: '',
        });
    }

    public async loadData(targetMonth?: string): Promise<void> {
        const month = targetMonth ?? this.state.month;
        const gen = ++this.loadGeneration;
        this.state = { ...this.state, month, loading: true, error: null };
        this.render();

        try {
            const snapshot = await getMonthlySnapshot(month, todayIsoDate());
            if (gen !== this.loadGeneration) return;

            // On first load, if current month has no logs/anki but historical months exist, stay on requested month
            this.state = {
                ...this.state,
                month: snapshot.month,
                snapshot,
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
        return snap.logs.filter(log => {
            if (cat && log.category !== cat) return false;
            if (q && !log.title.toLowerCase().includes(q) && !log.notes.toLowerCase().includes(q)) {
                return false;
            }
            return true;
        });
    }

    private notifyDataChanged(): void {
        window.dispatchEvent(new CustomEvent(EVENTS.LOCAL_DATA_CHANGED));
    }

    render(): void {
        this.destroyCharts();
        this.clear();

        const snap = this.state.snapshot;
        const filteredLogs = this.getFilteredLogs();
        const hasFilter = this.state.titleFilter.trim().length > 0 || this.state.categoryFilter !== null;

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

        const defaultQuickDate = this.state.month === currentYearMonth()
            ? todayIsoDate()
            : `${this.state.month}-01`;

        const root = document.createElement('div');
        root.id = 'monthly-root';
        root.className = 'monthly-page';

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
                        <span><strong>Data Calculator</strong> (${filteredLogs.length} rows${this.state.categoryFilter ? ` · ${escapeHTML(this.state.categoryFilter)}` : ''}${this.state.titleFilter.trim() ? ` · "${escapeHTML(this.state.titleFilter.trim())}"` : ''})</span>
                        <span>Time: <strong>${formatHoursMinutes(filterMins)}</strong></span>
                        <span>文字: <strong>${formatInt(filterChars)}</strong></span>
                        <span>文字/hr: <strong>${filterCph !== null ? formatInt(filterCph) : '—'}</strong></span>
                        <span>Pages: <strong>${formatInt(filterPages)}</strong></span>
                        <button type="button" class="btn btn-ghost" id="monthly-clear-filters" style="margin-left:auto; padding:0.2rem 0.5rem;">Clear</button>
                    </div>
                ` : ''}

                ${this.state.showCategoryDrawer ? this.renderCategoryDrawer(snap.categories) : ''}
                ${this.state.showAnkiDrawer ? this.renderAnkiDrawer(snap.anki_daily, defaultQuickDate) : ''}

                <section class="monthly-summary-grid">
                    ${this.renderMonthTotalsCard(snap)}
                    ${this.renderRollupCard(snap)}
                    ${this.renderCategoryCard(snap)}
                    ${this.renderAnkiCard(snap)}
                </section>

                <section class="monthly-charts-section">
                    <div class="monthly-charts-toolbar">
                        <h3 class="monthly-card-title">Monthly Charts</h3>
                        <div class="monthly-chart-tabs">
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
                        <span class="monthly-status-toast">Inline edits auto-save on blur / Enter</span>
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
                        <input type="number" id="qa-mins" min="0" placeholder="Mins" required />
                        <input type="number" id="qa-chars" min="0" placeholder="文字" />
                        <input type="number" id="qa-pages" min="0" placeholder="Pages" />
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
                                    <th>Date</th>
                                    <th>Title / Project</th>
                                    <th>Category</th>
                                    <th style="text-align:right;">Mins</th>
                                    <th style="text-align:right;">文字</th>
                                    <th style="text-align:right;">文字/hr</th>
                                    <th style="text-align:right;">Pages</th>
                                    <th style="text-align:right;">Pages/hr</th>
                                    <th>Notes</th>
                                    <th style="width:32px;"></th>
                                </tr>
                            </thead>
                            <tbody>
                                ${filteredLogs.length === 0
                                    ? `<tr><td colspan="11" style="text-align:center; padding:1.5rem; color:var(--text-secondary);">No logs for ${escapeHTML(formatMonthLabel(snap.month))} matching your filter.</td></tr>`
                                    : filteredLogs.map(row => this.renderLogRow(row, snap.categories)).join('')}
                            </tbody>
                        </table>
                    </div>
                </section>
            ` : ''}
        `;

        this.container.appendChild(root);
        this.bindEvents();
    }

    private renderMonthTotalsCard(snap: MonthlySnapshot): string {
        const t = snap.totals;
        return `
            <div class="monthly-card">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Month Totals</h3>
                    <span class="monthly-status-toast">${snap.elapsed_days}d avg</span>
                </div>
                <div class="monthly-kpi-grid">
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Time Spent</div>
                        <div class="monthly-kpi-value">${formatHoursMinutes(t.total_minutes)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Avg / Day</div>
                        <div class="monthly-kpi-value">${formatHoursMinutes(t.avg_minutes_per_day)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">文字</div>
                        <div class="monthly-kpi-value">${formatInt(t.total_characters)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">文字 / 日</div>
                        <div class="monthly-kpi-value">${formatInt(t.avg_characters_per_day)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Pages</div>
                        <div class="monthly-kpi-value">${formatInt(t.total_pages)}</div>
                    </div>
                    <div class="monthly-kpi">
                        <div class="monthly-kpi-label">Avg 文字/hr</div>
                        <div class="monthly-kpi-value">${t.avg_chars_per_hour !== null ? formatInt(t.avg_chars_per_hour) : '—'}</div>
                    </div>
                </div>
            </div>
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
                                            <span class="monthly-cat-dot" style="background:${escapeHTML(c.color)};"></span>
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
                        <h4>Daily Immersion Time (Hours)</h4>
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
                                    <td><span class="monthly-cat-dot" style="background:${escapeHTML(c.color)}; margin-right:6px;"></span>${escapeHTML(c.name)}</td>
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
        return `
            <div class="monthly-drawer">
                <div class="monthly-card-header">
                    <h3 class="monthly-card-title">Daily Anki Log (${ankiRows.length} days this month)</h3>
                </div>
                <form class="monthly-inline-form" id="monthly-anki-form">
                    <label>Date<input type="date" id="anki-date" value="${defaultDate}" required /></label>
                    <label>Reviews<input type="number" id="anki-count" min="0" value="0" style="width:85px;" /></label>
                    <label>Mins<input type="number" id="anki-mins" min="0" value="0" style="width:75px;" /></label>
                    <label>Young %<input type="number" id="anki-young" step="0.1" min="0" max="100" placeholder="e.g. 88.5" style="width:85px;" /></label>
                    <label>Mature %<input type="number" id="anki-mature" step="0.1" min="0" max="100" placeholder="e.g. 92.0" style="width:85px;" /></label>
                    <label>Added<input type="number" id="anki-added" min="0" value="0" style="width:75px;" /></label>
                    <label>Notes<input type="text" id="anki-notes" placeholder="Optional notes" /></label>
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

    private renderLogRow(row: MonthlyLogRow, categories: Category[]): string {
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

        return `
            <tr data-log-id="${row.id}">
                <td><input type="checkbox" class="monthly-row-check" data-log-id="${row.id}" ${checked} /></td>
                <td><input type="date" class="monthly-cell-input" data-field="date" value="${escapeHTML(row.date)}" style="width:130px;" /></td>
                <td><input type="text" class="monthly-cell-input" data-field="title" list="monthly-title-suggestions" value="${escapeHTML(row.title)}" style="min-width:170px;" /></td>
                <td>
                    <select class="monthly-cell-select" data-field="category">
                        ${extraCatOption}
                        ${categories.map(c => `<option value="${escapeHTML(c.name)}" ${c.name === row.category ? 'selected' : ''}>${escapeHTML(c.name)}</option>`).join('')}
                    </select>
                </td>
                <td><input type="number" min="0" class="monthly-cell-input num" data-field="duration_minutes" value="${row.duration_minutes}" /></td>
                <td><input type="number" min="0" class="monthly-cell-input num-wide" data-field="characters" value="${row.characters}" /></td>
                <td class="monthly-cell-derived">${cph}</td>
                <td><input type="number" min="0" class="monthly-cell-input num" data-field="pages" value="${row.pages}" /></td>
                <td class="monthly-cell-derived">${pph}</td>
                <td><input type="text" class="monthly-cell-input" data-field="notes" value="${escapeHTML(row.notes)}" style="min-width:120px;" /></td>
                <td><button type="button" class="monthly-row-delete" data-delete-log="${row.id}" title="Delete row">&times;</button></td>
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
            this.state = { ...this.state, titleFilter: '', categoryFilter: null };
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

            try {
                await createMonthlyLog({ date, title, category, duration_minutes, characters, pages, notes });
                this.state = { ...this.state, statusMessage: 'Added entry' };
                this.notifyDataChanged();
                await this.loadData();
            } catch (err) {
                this.state = { ...this.state, error: err instanceof Error ? err.message : String(err) };
                this.render();
            }
        });

        // Auto-select category when picking a known title in Quick Add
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
            await bulkDeleteMonthlyLogs(ids);
            this.state = { ...this.state, selectedLogIds: new Set(), statusMessage: `Deleted ${ids.length} row(s)` };
            this.notifyDataChanged();
            await this.loadData();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-log]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.deleteLog);
                if (!id) return;
                await bulkDeleteMonthlyLogs([id]);
                this.state = { ...this.state, statusMessage: 'Deleted entry' };
                this.notifyDataChanged();
                await this.loadData();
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
            await upsertCategory({ name, color, rollup_group, is_media, tracks_chars, tracks_pages });
            this.state = { ...this.state, statusMessage: `Saved category "${name}"` };
            await this.loadData();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-cat]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.deleteCat);
                if (!id) return;
                await deleteCategory(id);
                this.state = { ...this.state, statusMessage: 'Deleted category' };
                await this.loadData();
            });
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

            await upsertAnkiDaily({
                date,
                review_count,
                minutes,
                young_pct: yRaw !== '' ? Number(yRaw) : null,
                mature_pct: mRaw !== '' ? Number(mRaw) : null,
                added,
                young_cards: 0,
                total_cards: 0,
                k_count: 0,
                sfa: '',
                leeches: 0,
                notes,
            });
            this.state = { ...this.state, statusMessage: `Saved Anki for ${date}` };
            await this.loadData();
        });

        this.container.querySelectorAll<HTMLButtonElement>('[data-delete-anki]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const date = btn.dataset.deleteAnki;
                if (!date) return;
                await deleteAnkiDaily(date);
                this.state = { ...this.state, statusMessage: `Deleted Anki ${date}` };
                await this.loadData();
            });
        });
    }

    private async renderCharts(): Promise<void> {
        const snap = this.state.snapshot;
        if (!snap || this.state.chartTab === 'collapsed') return;

        const Chart = await loadChartConstructor();
        const textColor = getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() || '#a9b1d6';
        const gridColor = 'rgba(169, 177, 214, 0.12)';
        const dayLabels = snap.daily_series.map(d => String(d.day));

        const showImmersion = this.state.chartTab === 'all' || this.state.chartTab === 'immersion';
        const showAnki = this.state.chartTab === 'all' || this.state.chartTab === 'anki';

        if (showImmersion) {
            // 1. Immersion Source (Pie by category)
            const c1 = this.container.querySelector<HTMLCanvasElement>('#chart-immersion-source');
            if (c1) {
                this.charts.push(new Chart(c1, {
                    type: 'doughnut',
                    data: {
                        labels: snap.category_totals.map(c => c.category),
                        datasets: [{
                            data: snap.category_totals.map(c => +(c.minutes / 60).toFixed(2)),
                            backgroundColor: snap.category_totals.map((c, i) => c.color || CHART_PALETTE[i % CHART_PALETTE.length]),
                            borderWidth: 1,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { position: 'right', labels: { color: textColor, boxWidth: 12 } } },
                    },
                }));
            }

            // 2. Percentage of Total Immersion Time (Pie by Title)
            const topTitles = snap.title_totals.slice(0, 10);
            const otherMins = snap.title_totals.slice(10).reduce((acc, t) => acc + t.minutes, 0);
            const pieTitles = otherMins > 0
                ? [...topTitles, { title: 'Other', category: '', minutes: otherMins, characters: 0, pages: 0 }]
                : topTitles;

            const c2 = this.container.querySelector<HTMLCanvasElement>('#chart-title-pie');
            if (c2) {
                this.charts.push(new Chart(c2, {
                    type: 'doughnut',
                    data: {
                        labels: pieTitles.map(t => t.title),
                        datasets: [{
                            data: pieTitles.map(t => +(t.minutes / 60).toFixed(2)),
                            backgroundColor: pieTitles.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]),
                            borderWidth: 1,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { position: 'right', labels: { color: textColor, boxWidth: 10 } } },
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
                            label: 'Hours',
                            data: barTitles.map(t => +(t.minutes / 60).toFixed(2)),
                            backgroundColor: '#7aa2f7',
                        }],
                    },
                    options: {
                        indexAxis: 'y',
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { display: false } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { ticks: { color: textColor }, grid: { display: false } },
                        },
                    },
                }));
            }

            // 4. Daily Immersion Time (Line + monthly average)
            const c4 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-time');
            if (c4) {
                const avgHrs = +(snap.totals.avg_minutes_per_day / 60).toFixed(2);
                this.charts.push(new Chart(c4, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: [
                            {
                                label: 'Hours',
                                data: snap.daily_series.map(d => +(d.minutes / 60).toFixed(2)),
                                borderColor: '#7aa2f7',
                                backgroundColor: 'rgba(122, 162, 247, 0.18)',
                                fill: true,
                                tension: 0.25,
                            },
                            {
                                label: `Avg (${avgHrs}h)`,
                                data: snap.daily_series.map(() => avgHrs),
                                borderColor: '#e0af68',
                                borderDash: [5, 5],
                                pointRadius: 0,
                            },
                        ],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { labels: { color: textColor } } },
                        scales: {
                            x: { ticks: { color: textColor }, grid: { color: gridColor } },
                            y: { beginAtZero: true, ticks: { color: textColor }, grid: { color: gridColor } },
                        },
                    },
                }));
            }

            // 5. Daily Characters (文字/日)
            const c5 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-chars');
            if (c5) {
                this.charts.push(new Chart(c5, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: [{
                            label: '文字',
                            data: snap.daily_series.map(d => d.characters),
                            borderColor: '#bb9af7',
                            backgroundColor: 'rgba(187, 154, 247, 0.18)',
                            fill: true,
                            tension: 0.25,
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

            // 6. Daily Reading Speed (Avg 文字/hr)
            const c6 = this.container.querySelector<HTMLCanvasElement>('#chart-daily-speed');
            if (c6) {
                this.charts.push(new Chart(c6, {
                    type: 'line',
                    data: {
                        labels: dayLabels,
                        datasets: [{
                            label: '文字/hr',
                            data: snap.daily_series.map(d => d.chars_per_hour !== null ? Math.round(d.chars_per_hour) : null),
                            borderColor: '#9ece6a',
                            spanGaps: true,
                            tension: 0.25,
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
                                borderColor: '#7dcfff',
                                spanGaps: true,
                                tension: 0.25,
                            },
                            {
                                label: 'Mature %',
                                data: snap.daily_series.map(d => d.anki_mature_pct),
                                borderColor: '#73daca',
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
                            backgroundColor: '#73daca',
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
