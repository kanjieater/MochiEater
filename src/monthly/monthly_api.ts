export interface Category {
    id: number;
    name: string;
    color: string;
    rollup_group: string;
    is_media: boolean;
    tracks_chars: boolean;
    tracks_pages: boolean;
    sort_order: number;
}

export interface UpsertCategoryRequest {
    id?: number | null;
    name: string;
    color: string;
    rollup_group: string;
    is_media: boolean;
    tracks_chars: boolean;
    tracks_pages: boolean;
    sort_order?: number;
}

export interface AnkiDaily {
    date: string;
    review_count: number;
    minutes: number;
    young_pct: number | null;
    mature_pct: number | null;
    added: number;
    young_cards: number;
    total_cards: number;
    k_count: number;
    sfa: string;
    leeches: number;
    notes: string;
}

export interface MonthlyLogRow {
    id: number;
    date: string;
    media_id: number;
    title: string;
    category: string;
    rollup_group: string;
    is_media: boolean;
    project_name: string;
    duration_minutes: number;
    characters: number;
    pages: number;
    notes: string;
    cover_filename: string | null;
    thumbnail_filename?: string | null;
    tags?: string;
}

export interface CategoryMonthlyTotal {
    category: string;
    color: string;
    rollup_group: string;
    is_media: boolean;
    minutes: number;
    characters: number;
    pages: number;
    log_count: number;
}

export interface RollupMonthlyTotal {
    rollup_group: string;
    minutes: number;
    characters: number;
    pages: number;
}

export interface TitleMonthlyTotal {
    media_id: number;
    title: string;
    category: string;
    color: string;
    is_media: boolean;
    cover_filename: string | null;
    minutes: number;
    characters: number;
    pages: number;
    lifetime_minutes: number;
    last_date: string;
    target_units: number;
    target_unit_type: string;
    lifetime_units: number;
    eta_hours: number | null;
}

export interface DailySeriesPoint {
    date: string;
    day: number;
    minutes: number;
    characters: number;
    pages: number;
    chars_per_hour: number | null;
    anki_minutes: number;
    anki_young_pct: number | null;
    anki_mature_pct: number | null;
}

export interface AnkiMonthlySummary {
    days_logged: number;
    total_reviews: number;
    total_minutes: number;
    avg_reviews_per_day: number;
    avg_minutes_per_day: number;
    avg_young_pct: number | null;
    avg_mature_pct: number | null;
    total_added: number;
}

export interface MonthlyGrandTotals {
    total_minutes: number;
    total_characters: number;
    total_pages: number;
    avg_minutes_per_day: number;
    avg_characters_per_day: number;
    avg_chars_per_hour: number | null;
}

export interface TitleSuggestion {
    title: string;
    category: string;
    is_media: boolean;
    media_id: number | null;
}

export interface MonthlySnapshot {
    month: string;
    days_in_month: number;
    elapsed_days: number;
    categories: Category[];
    logs: MonthlyLogRow[];
    category_totals: CategoryMonthlyTotal[];
    rollup_totals: RollupMonthlyTotal[];
    title_totals: TitleMonthlyTotal[];
    daily_series: DailySeriesPoint[];
    anki_daily: AnkiDaily[];
    anki_summary: AnkiMonthlySummary;
    totals: MonthlyGrandTotals;
    prev_totals: MonthlyGrandTotals | null;
    available_months: string[];
    title_suggestions: TitleSuggestion[];
}

export interface CreateMonthlyLogRequest {
    date: string;
    title: string;
    category: string;
    duration_minutes: number;
    characters?: number;
    pages?: number;
    notes?: string;
    tags?: string;
    media_id?: number;
}

export interface UpdateMonthlyLogRequest {
    date?: string;
    title?: string;
    category?: string;
    duration_minutes?: number;
    characters?: number;
    pages?: number;
    notes?: string;
    tags?: string;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, {
        ...init,
        headers: {
            'Content-Type': 'application/json',
            ...(init?.headers ?? {}),
        },
    });
    if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
    }
    if (res.status === 204) {
        return undefined as T;
    }
    return res.json() as Promise<T>;
}

export function getMonthlySnapshot(month: string, today?: string): Promise<MonthlySnapshot> {
    const params = new URLSearchParams({ month });
    if (today) params.set('today', today);
    return apiJson<MonthlySnapshot>(`/api/monthly?${params.toString()}`);
}

export function createMonthlyLog(req: CreateMonthlyLogRequest): Promise<number> {
    return apiJson<number>('/api/monthly/logs', {
        method: 'POST',
        body: JSON.stringify(req),
    });
}

export function updateMonthlyLog(id: number, req: UpdateMonthlyLogRequest): Promise<void> {
    return apiJson<void>(`/api/monthly/logs/${id}`, {
        method: 'PUT',
        body: JSON.stringify(req),
    });
}

export function bulkDeleteMonthlyLogs(ids: number[]): Promise<number> {
    return apiJson<number>('/api/monthly/logs/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
    });
}

const SUPPORTED_IMAGE_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/bmp',
    'image/x-icon',
]);
const UNSUPPORTED_IMAGE_EXTENSIONS = /\.(heic|heif|tif|tiff|dng)$/i;
const ALPHA_IMAGE_EXTENSIONS = /\.(png|webp)$/i;
const MAX_UPLOAD_IMAGE_DIMENSION = 2400;
const REENCODE_MIN_BYTES = 2 * 1024 * 1024;

async function prepareImageForUpload(file: File): Promise<File> {
    const mime = (file.type || '').toLowerCase();
    const needsFormatConversion =
        (mime.length > 0 && !SUPPORTED_IMAGE_MIME_TYPES.has(mime))
        || (mime.length === 0 && UNSUPPORTED_IMAGE_EXTENSIONS.test(file.name));
    const shouldDownscale = file.size > REENCODE_MIN_BYTES && mime !== 'image/gif';
    if (!needsFormatConversion && !shouldDownscale) {
        return file;
    }
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return file;
    }

    const preserveAlpha =
        mime === 'image/png'
        || mime === 'image/webp'
        || (mime.length === 0 && ALPHA_IMAGE_EXTENSIONS.test(file.name));
    const targetMime = preserveAlpha ? 'image/webp' : 'image/jpeg';
    const targetExt = preserveAlpha ? 'webp' : 'jpg';

    const objectUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Browser could not decode image'));
            el.src = objectUrl;
        });
        const srcWidth = img.naturalWidth || img.width;
        const srcHeight = img.naturalHeight || img.height;
        if (!srcWidth || !srcHeight) return file;

        const scale = Math.min(1, MAX_UPLOAD_IMAGE_DIMENSION / Math.max(srcWidth, srcHeight));

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(srcWidth * scale));
        canvas.height = Math.max(1, Math.round(srcHeight * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return file;
        if (!preserveAlpha) {
            // Avoid compositing transparent backgrounds onto black when encoding JPEG.
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const blob = await new Promise<Blob | null>(resolve => {
            canvas.toBlob(resolve, targetMime, 0.88);
        });
        if (!blob) return file;
        if (!needsFormatConversion && scale >= 1 && blob.size >= file.size) {
            return file;
        }
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'drawing';
        return new File([blob], `${baseName}.${targetExt}`, { type: blob.type || targetMime });
    } catch {
        return file;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

export async function uploadMonthlyLogThumbnail(
    logId: number,
    file: File,
): Promise<{ thumbnail_filename: string }> {
    const prepared = await prepareImageForUpload(file);
    const formData = new FormData();
    formData.append('file', prepared);
    const res = await fetch(`/api/monthly/logs/${logId}/thumbnail`, {
        method: 'POST',
        body: formData,
    });
    if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(text || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ thumbnail_filename: string }>;
}

export function listCategories(): Promise<Category[]> {
    return apiJson<Category[]>('/api/categories');
}

export function listTitleSuggestions(): Promise<TitleSuggestion[]> {
    return apiJson<TitleSuggestion[]>('/api/monthly/suggestions');
}

export function upsertCategory(req: UpsertCategoryRequest): Promise<Category> {
    return apiJson<Category>('/api/categories', {
        method: 'POST',
        body: JSON.stringify(req),
    });
}

export function deleteCategory(id: number): Promise<void> {
    return apiJson<void>(`/api/categories/${id}`, {
        method: 'DELETE',
    });
}

export function upsertAnkiDaily(entry: AnkiDaily): Promise<void> {
    return apiJson<void>(`/api/anki/${encodeURIComponent(entry.date)}`, {
        method: 'PUT',
        body: JSON.stringify(entry),
    });
}

export function deleteAnkiDaily(date: string): Promise<void> {
    return apiJson<void>(`/api/anki/${encodeURIComponent(date)}`, {
        method: 'DELETE',
    });
}
