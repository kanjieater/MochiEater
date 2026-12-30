//! Native MochiEater monthly sheet, category, alias, and Anki queries & mutations.

use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub rollup_group: String,
    pub is_media: bool,
    pub tracks_chars: bool,
    pub tracks_pages: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCategoryRequest {
    pub id: Option<i64>,
    pub name: String,
    pub color: String,
    pub rollup_group: String,
    pub is_media: bool,
    pub tracks_chars: bool,
    pub tracks_pages: bool,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnkiDaily {
    pub date: String,
    pub review_count: i64,
    pub minutes: i64,
    pub young_pct: Option<f64>,
    pub mature_pct: Option<f64>,
    pub added: i64,
    pub young_cards: i64,
    pub total_cards: i64,
    pub k_count: i64,
    pub sfa: String,
    pub leeches: i64,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonthlyLogRow {
    pub id: i64,
    pub date: String,
    pub media_id: i64,
    pub title: String,
    pub category: String,
    pub rollup_group: String,
    pub is_media: bool,
    pub project_name: String,
    pub duration_minutes: i64,
    pub characters: i64,
    pub pages: i64,
    pub notes: String,
    pub cover_filename: Option<String>,
    pub thumbnail_filename: Option<String>,
    #[serde(default)]
    pub tags: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryMonthlyTotal {
    pub category: String,
    pub color: String,
    pub rollup_group: String,
    pub is_media: bool,
    pub minutes: i64,
    pub characters: i64,
    pub pages: i64,
    pub log_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollupMonthlyTotal {
    pub rollup_group: String,
    pub minutes: i64,
    pub characters: i64,
    pub pages: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TitleMonthlyTotal {
    pub media_id: i64,
    pub title: String,
    pub category: String,
    pub color: String,
    pub is_media: bool,
    pub cover_filename: Option<String>,
    pub minutes: i64,
    pub characters: i64,
    pub pages: i64,
    pub lifetime_minutes: i64,
    pub last_date: String,
    pub target_units: i64,
    pub target_unit_type: String,
    pub lifetime_units: i64,
    pub eta_hours: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailySeriesPoint {
    pub date: String,
    pub day: u32,
    pub minutes: i64,
    pub characters: i64,
    pub pages: i64,
    pub chars_per_hour: Option<f64>,
    pub anki_minutes: i64,
    pub anki_young_pct: Option<f64>,
    pub anki_mature_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnkiMonthlySummary {
    pub days_logged: i64,
    pub total_reviews: i64,
    pub total_minutes: i64,
    pub avg_reviews_per_day: f64,
    pub avg_minutes_per_day: f64,
    pub avg_young_pct: Option<f64>,
    pub avg_mature_pct: Option<f64>,
    pub total_added: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonthlyGrandTotals {
    pub total_minutes: i64,
    pub total_characters: i64,
    pub total_pages: i64,
    pub avg_minutes_per_day: f64,
    pub avg_characters_per_day: f64,
    pub avg_chars_per_hour: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonthlySnapshot {
    pub month: String,
    pub days_in_month: u32,
    pub elapsed_days: u32,
    pub categories: Vec<Category>,
    pub logs: Vec<MonthlyLogRow>,
    pub category_totals: Vec<CategoryMonthlyTotal>,
    pub rollup_totals: Vec<RollupMonthlyTotal>,
    pub title_totals: Vec<TitleMonthlyTotal>,
    pub daily_series: Vec<DailySeriesPoint>,
    pub anki_daily: Vec<AnkiDaily>,
    pub anki_summary: AnkiMonthlySummary,
    pub totals: MonthlyGrandTotals,
    pub prev_totals: Option<MonthlyGrandTotals>,
    pub available_months: Vec<String>,
    pub title_suggestions: Vec<TitleSuggestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TitleSuggestion {
    pub title: String,
    pub category: String,
    pub is_media: bool,
    pub media_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateMonthlyLogRequest {
    pub date: String,
    pub title: String,
    pub category: String,
    pub duration_minutes: i64,
    #[serde(default)]
    pub characters: i64,
    #[serde(default)]
    pub pages: i64,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub content_type: Option<String>,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub media_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateMonthlyLogRequest {
    pub date: Option<String>,
    pub title: Option<String>,
    pub category: Option<String>,
    pub duration_minutes: Option<i64>,
    pub characters: Option<i64>,
    pub pages: Option<i64>,
    pub notes: Option<String>,
    #[serde(default)]
    pub content_type: Option<String>,
    #[serde(default)]
    pub tags: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkDeleteLogsRequest {
    pub ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaAlias {
    pub id: i64,
    pub media_id: i64,
    pub alias: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateMediaAliasRequest {
    pub media_id: i64,
    pub alias: String,
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let next_month = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)
    };
    next_month
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(30)
}

fn parse_year_month(month_str: &str) -> std::result::Result<(i32, u32), String> {
    let parts: Vec<&str> = month_str.trim().split('-').collect();
    if parts.len() != 2 {
        return Err("month must be YYYY-MM".to_string());
    }
    let year: i32 = parts[0]
        .parse()
        .map_err(|_| "invalid year in month".to_string())?;
    let month: u32 = parts[1]
        .parse()
        .map_err(|_| "invalid month number".to_string())?;
    if !(1..=12).contains(&month) || !(1900..=9999).contains(&year) {
        return Err("month out of range".to_string());
    }
    Ok((year, month))
}

fn default_activity_type_for_category(category: &str, rollup_group: &str) -> &'static str {
    match category {
        "VN" | "Book" | "Manga" => "Reading",
        "Game" => "Playing",
        "Video" => "Watching",
        "Audio" => "Listening",
        _ => match rollup_group {
            "Reading" => "Reading",
            "Listening" => "Listening",
            _ => "None",
        },
    }
}

fn default_content_type_for_category(category: &str) -> &'static str {
    match category {
        "VN" => "Visual Novel",
        "Book" => "Novel",
        "Manga" => "Manga",
        "Game" => "Videogame",
        "Video" => "Anime",
        "Audio" => "Audio",
        _ => "Unknown",
    }
}

pub fn list_title_suggestions(conn: &Connection) -> Result<Vec<TitleSuggestion>> {
    let mut suggestions: Vec<TitleSuggestion> = Vec::new();
    let mut m_stmt = conn.prepare(
        "SELECT id, title, variant FROM shared.media
         WHERE status != 'Archived' AND TRIM(title) != ''
         ORDER BY title ASC",
    )?;
    let media_suggestions = m_stmt.query_map([], |r| {
        Ok(TitleSuggestion {
            media_id: Some(r.get(0)?),
            title: r.get(1)?,
            category: r.get::<_, String>(2).unwrap_or_default(),
            is_media: true,
        })
    })?;
    for s in media_suggestions.flatten() {
        suggestions.push(s);
    }

    let mut p_stmt = conn.prepare(
        "SELECT project_name, category
         FROM main.activity_logs
         WHERE TRIM(project_name) != ''
         GROUP BY project_name, category
         ORDER BY MAX(date) DESC, COUNT(*) DESC, project_name ASC",
    )?;
    let project_suggestions = p_stmt.query_map([], |r| {
        Ok(TitleSuggestion {
            title: r.get(0)?,
            category: r.get(1)?,
            is_media: false,
            media_id: None,
        })
    })?;
    for s in project_suggestions.flatten() {
        suggestions.push(s);
    }
    Ok(suggestions)
}

pub fn list_categories(conn: &Connection) -> Result<Vec<Category>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, color, rollup_group, is_media, tracks_chars, tracks_pages, sort_order
         FROM main.categories
         ORDER BY sort_order ASC, name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Category {
            id: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            rollup_group: row.get(3)?,
            is_media: row.get::<_, i64>(4)? != 0,
            tracks_chars: row.get::<_, i64>(5)? != 0,
            tracks_pages: row.get::<_, i64>(6)? != 0,
            sort_order: row.get(7)?,
        })
    })?;
    rows.collect()
}

pub fn upsert_category(conn: &Connection, req: &UpsertCategoryRequest) -> Result<Category> {
    let name = req.name.trim();
    let color = if req.color.trim().is_empty() {
        "#7aa2f7"
    } else {
        req.color.trim()
    };
    let rollup_group = if req.rollup_group.trim().is_empty() {
        "Other"
    } else {
        req.rollup_group.trim()
    };
    let is_media = if req.is_media { 1 } else { 0 };
    let tracks_chars = if req.tracks_chars { 1 } else { 0 };
    let tracks_pages = if req.tracks_pages { 1 } else { 0 };
    let sort_order = req.sort_order.unwrap_or(50);

    if let Some(id) = req.id {
        conn.execute(
            "UPDATE main.categories
             SET name = ?1, color = ?2, rollup_group = ?3, is_media = ?4,
                 tracks_chars = ?5, tracks_pages = ?6, sort_order = ?7
             WHERE id = ?8",
            params![
                name,
                color,
                rollup_group,
                is_media,
                tracks_chars,
                tracks_pages,
                sort_order,
                id
            ],
        )?;
        Ok(Category {
            id,
            name: name.to_string(),
            color: color.to_string(),
            rollup_group: rollup_group.to_string(),
            is_media: req.is_media,
            tracks_chars: req.tracks_chars,
            tracks_pages: req.tracks_pages,
            sort_order,
        })
    } else {
        conn.execute(
            "INSERT INTO main.categories
             (name, color, rollup_group, is_media, tracks_chars, tracks_pages, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(name) DO UPDATE SET
                 color = excluded.color,
                 rollup_group = excluded.rollup_group,
                 is_media = excluded.is_media,
                 tracks_chars = excluded.tracks_chars,
                 tracks_pages = excluded.tracks_pages,
                 sort_order = excluded.sort_order",
            params![
                name,
                color,
                rollup_group,
                is_media,
                tracks_chars,
                tracks_pages,
                sort_order
            ],
        )?;
        let id: i64 = conn.query_row(
            "SELECT id FROM main.categories WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )?;
        Ok(Category {
            id,
            name: name.to_string(),
            color: color.to_string(),
            rollup_group: rollup_group.to_string(),
            is_media: req.is_media,
            tracks_chars: req.tracks_chars,
            tracks_pages: req.tracks_pages,
            sort_order,
        })
    }
}

pub fn delete_category(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM main.categories WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn upsert_anki_daily(conn: &Connection, entry: &AnkiDaily) -> Result<()> {
    conn.execute(
        "INSERT INTO main.anki_daily
         (date, review_count, minutes, young_pct, mature_pct, added, young_cards, total_cards, k_count, sfa, leeches, notes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(date) DO UPDATE SET
             review_count = excluded.review_count,
             minutes = excluded.minutes,
             young_pct = excluded.young_pct,
             mature_pct = excluded.mature_pct,
             added = excluded.added,
             young_cards = excluded.young_cards,
             total_cards = excluded.total_cards,
             k_count = excluded.k_count,
             sfa = excluded.sfa,
             leeches = excluded.leeches,
             notes = excluded.notes",
        params![
            entry.date.trim(),
            entry.review_count,
            entry.minutes,
            entry.young_pct,
            entry.mature_pct,
            entry.added,
            entry.young_cards,
            entry.total_cards,
            entry.k_count,
            entry.sfa,
            entry.leeches,
            entry.notes
        ],
    )?;
    Ok(())
}

pub fn delete_anki_daily(conn: &Connection, date: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM main.anki_daily WHERE date = ?1",
        params![date.trim()],
    )?;
    Ok(())
}

fn validate_monthly_iso_date(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    let parsed = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|_| {
        monthly_validation_error(format!(
            "Activity date '{trimmed}' must be a valid YYYY-MM-DD date"
        ))
    })?;
    let canonical = parsed.format("%Y-%m-%d").to_string();
    if trimmed != canonical {
        return Err(monthly_validation_error(format!(
            "Activity date '{trimmed}' must be a valid YYYY-MM-DD date"
        )));
    }
    Ok(canonical)
}

fn monthly_validation_error(message: impl Into<String>) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidInput,
        message.into(),
    )))
}

fn is_youtube_title(title: &str) -> bool {
    let low = title.trim().to_ascii_lowercase();
    low == "youtube"
        || low.starts_with("youtube (")
        || low.starts_with("youtube:")
        || low.contains("youtube.com/")
        || low.contains("youtu.be/")
}

fn is_clip_studio_art_log(title: &str, notes: &str) -> bool {
    let low_title = title.trim().to_ascii_lowercase();
    let low_notes = notes.trim().to_ascii_lowercase();
    low_notes.contains("session span")
        || low_notes.contains("clip studio")
        || low_title.contains("clip studio")
}

fn normalize_tags_csv(raw: &str) -> String {
    let mut seen: Vec<String> = Vec::new();
    for part in raw.split(',') {
        let cleaned = part.trim().to_ascii_lowercase();
        if !cleaned.is_empty() && !seen.contains(&cleaned) {
            seen.push(cleaned);
        }
    }
    seen.join(",")
}

fn resolve_art_tags(category: &str, raw_tags: &str, title: &str, notes: &str) -> String {
    let normalized = normalize_tags_csv(raw_tags);
    if !normalized.is_empty() {
        return normalized;
    }
    if category.eq_ignore_ascii_case("Art") {
        if is_clip_studio_art_log(title, notes) {
            return "digital,clip-studio".to_string();
        }
        return "analog".to_string();
    }
    String::new()
}

fn maybe_upgrade_content_type(conn: &Connection, media_id: i64, content_type_hint: Option<&str>) {
    let Some(ct) = content_type_hint.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    // Only upgrade generic/default content types so manual edits aren't clobbered.
    let _ = conn.execute(
        "UPDATE shared.media
         SET content_type = ?1
         WHERE id = ?2 AND (content_type IN ('Unknown', '') OR (content_type = 'Anime' AND ?1 IN ('Drama', 'Movie', 'Youtube Video', 'Livestream')))",
        params![ct, media_id],
    );
}

fn resolve_or_create_media_for_log(
    conn: &Connection,
    title: &str,
    category: &str,
    is_media: bool,
    rollup_group: &str,
    content_type_hint: Option<&str>,
) -> Result<(i64, String)> {
    let trimmed_title = title.trim();
    if !is_media {
        // Non-media category (Art, Writing, Output, etc.): attach to a category-level anchor
        // media row marked Archived so existing Kechimochi queries work without cluttering
        // the active Media Library grid, and store the project/topic in project_name.
        let anchor_title = format!("[{}]", category);
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM shared.media WHERE title = ?1 AND variant = ?2",
                params![anchor_title, category],
                |r| r.get(0),
            )
            .optional()?;
        let media_id = if let Some(id) = existing {
            id
        } else {
            let uid = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO shared.media
                 (uid, title, default_activity_type, status, language, description, cover_image, extra_data, content_type, tracking_status, variant, target_units, target_unit_type)
                 VALUES (?1, ?2, ?3, 'Archived', 'Japanese', '', '', '{}', 'Unknown', 'Untracked', ?4, 0, 'chars')",
                params![
                    uid,
                    anchor_title,
                    default_activity_type_for_category(category, rollup_group),
                    category
                ],
            )?;
            conn.last_insert_rowid()
        };
        return Ok((media_id, trimmed_title.to_string()));
    }

    // Media category: check exact (title, variant), case-insensitive (title, variant),
    // exact alias (case-insensitive), exact title any variant, then case-insensitive title.
    let lookup_title = if trimmed_title.is_empty() {
        format!("({})", category)
    } else {
        trimmed_title.to_string()
    };

    if let Some(id) = conn
        .query_row(
            "SELECT id FROM shared.media WHERE title = ?1 AND variant = ?2",
            params![lookup_title, category],
            |r| r.get(0),
        )
        .optional()?
    {
        maybe_upgrade_content_type(conn, id, content_type_hint);
        return Ok((id, String::new()));
    }

    if let Some(id) = conn
        .query_row(
            "SELECT id FROM shared.media WHERE LOWER(title) = LOWER(?1) AND LOWER(variant) = LOWER(?2) ORDER BY id ASC LIMIT 1",
            params![lookup_title, category],
            |r| r.get(0),
        )
        .optional()?
    {
        maybe_upgrade_content_type(conn, id, content_type_hint);
        return Ok((id, String::new()));
    }

    if let Some(id) = conn
        .query_row(
            "SELECT media_id FROM shared.media_aliases WHERE LOWER(alias) = LOWER(?1)",
            params![lookup_title],
            |r| r.get(0),
        )
        .optional()?
    {
        maybe_upgrade_content_type(conn, id, content_type_hint);
        return Ok((id, String::new()));
    }

    if let Some(id) = conn
        .query_row(
            "SELECT id FROM shared.media WHERE title = ?1 ORDER BY id ASC LIMIT 1",
            params![lookup_title],
            |r| r.get(0),
        )
        .optional()?
    {
        maybe_upgrade_content_type(conn, id, content_type_hint);
        return Ok((id, String::new()));
    }

    if let Some(id) = conn
        .query_row(
            "SELECT id FROM shared.media WHERE LOWER(title) = LOWER(?1) ORDER BY id ASC LIMIT 1",
            params![lookup_title],
            |r| r.get(0),
        )
        .optional()?
    {
        maybe_upgrade_content_type(conn, id, content_type_hint);
        return Ok((id, String::new()));
    }

    // Create new media record
    let resolved_content_type = content_type_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_content_type_for_category(category));
    let uid = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO shared.media
         (uid, title, default_activity_type, status, language, description, cover_image, extra_data, content_type, tracking_status, variant, target_units, target_unit_type)
         VALUES (?1, ?2, ?3, 'Active', 'Japanese', '', '', '{}', ?4, 'Ongoing', ?5, 0, 'chars')",
        params![
            uid,
            lookup_title,
            default_activity_type_for_category(category, rollup_group),
            resolved_content_type,
            category
        ],
    )?;
    Ok((conn.last_insert_rowid(), String::new()))
}

pub fn create_monthly_log(conn: &Connection, req: &CreateMonthlyLogRequest) -> Result<i64> {
    let valid_date = validate_monthly_iso_date(&req.date)?;
    let duration_minutes = req.duration_minutes.max(0);
    let characters = req.characters.max(0);
    let pages = req.pages.max(0);
    if duration_minutes == 0 && characters == 0 && pages == 0 {
        return Err(monthly_validation_error(
            "Activity must have a positive duration, character count, or page count",
        ));
    }

    let category = if req.category.trim().is_empty() {
        "Other"
    } else {
        req.category.trim()
    };

    let cat_meta: Option<(bool, String)> = conn
        .query_row(
            "SELECT is_media, rollup_group FROM main.categories WHERE name = ?1",
            params![category],
            |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let (is_media, rollup_group) = cat_meta.unwrap_or((true, "Other".to_string()));

    let mut effective_title = req.title.trim().to_string();
    let mut effective_notes = req.notes.clone();
    let mut effective_ct = req.content_type.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);

    // Consolidate YouTube sessions under a single canonical "YouTube" media entry
    // so individual videos / "YouTube (N videos)" never clutter the Library.
    if is_media && (effective_ct.as_deref() == Some("Youtube Video") || is_youtube_title(&effective_title)) {
        if !effective_title.eq_ignore_ascii_case("youtube") && !effective_title.is_empty() {
            if effective_notes.trim().is_empty() {
                effective_notes = effective_title.clone();
            } else if !effective_notes.contains(&effective_title) {
                effective_notes = format!("{effective_title} — {effective_notes}");
            }
        }
        effective_title = "YouTube".to_string();
        effective_ct = Some("Youtube Video".to_string());
    }

    let (media_id, project_name) = if let (true, Some(explicit_id)) = (is_media, req.media_id) {
        let existing_status: Option<String> = conn
            .query_row(
                "SELECT status FROM shared.media WHERE id = ?1",
                params![explicit_id],
                |r| r.get(0),
            )
            .optional()?;
        match existing_status {
            Some(status) => {
                if status == "Archived" {
                    let _ = conn.execute(
                        "UPDATE shared.media SET status = 'Active' WHERE id = ?1",
                        params![explicit_id],
                    );
                }
                maybe_upgrade_content_type(conn, explicit_id, effective_ct.as_deref());
                (explicit_id, String::new())
            }
            None => {
                return Err(monthly_validation_error(format!(
                    "Media {explicit_id} not found"
                )));
            }
        }
    } else {
        resolve_or_create_media_for_log(
            conn,
            &effective_title,
            category,
            is_media,
            &rollup_group,
            effective_ct.as_deref(),
        )?
    };
    let activity_type = default_activity_type_for_category(category, &rollup_group);
    let effective_tags = resolve_art_tags(category, &req.tags, &effective_title, &effective_notes);
    let uid = Uuid::new_v4().to_string();

    conn.execute(
        "INSERT INTO main.activity_logs
         (uid, media_id, duration_minutes, characters, pages, date, date_precision, activity_type, category, project_name, notes, tags)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'day', ?7, ?8, ?9, ?10, ?11)",
        params![
            uid,
            media_id,
            duration_minutes,
            characters,
            pages,
            valid_date,
            activity_type,
            category,
            project_name,
            effective_notes,
            effective_tags
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn update_monthly_log(
    conn: &Connection,
    id: i64,
    req: &UpdateMonthlyLogRequest,
) -> Result<()> {
    let (
        mut cur_date,
        mut cur_media_id,
        mut cur_mins,
        mut cur_chars,
        mut cur_pages,
        mut cur_cat,
        mut cur_proj,
        mut cur_notes,
        cur_title,
        mut cur_tags,
    ): (String, i64, i64, i64, i64, String, String, String, String, String) = conn.query_row(
        "SELECT l.date, l.media_id, l.duration_minutes, l.characters, l.pages, l.category, l.project_name, l.notes, m.title, COALESCE(l.tags, '')
         FROM main.activity_logs l
         JOIN shared.media m ON m.id = l.media_id
         WHERE l.id = ?1",
        params![id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
            ))
        },
    )?;

    if let Some(d) = &req.date {
        cur_date = validate_monthly_iso_date(d)?;
    }
    if let Some(m) = req.duration_minutes {
        cur_mins = m.max(0);
    }
    if let Some(c) = req.characters {
        cur_chars = c.max(0);
    }
    if let Some(p) = req.pages {
        cur_pages = p.max(0);
    }
    if cur_mins == 0 && cur_chars == 0 && cur_pages == 0 {
        return Err(monthly_validation_error(
            "Activity must have a positive duration, character count, or page count",
        ));
    }
    if let Some(n) = &req.notes {
        cur_notes = n.clone();
    }

    let was_art = cur_cat.eq_ignore_ascii_case("Art");
    let category_changed = req
        .category
        .as_ref()
        .map(|c| !c.trim().is_empty() && c.trim() != cur_cat)
        .unwrap_or(false);
    let title_changed = req.title.is_some();

    if let Some(c) = &req.category {
        if !c.trim().is_empty() {
            cur_cat = c.trim().to_string();
        }
    }

    let cat_meta: Option<(bool, String)> = conn
        .query_row(
            "SELECT is_media, rollup_group FROM main.categories WHERE name = ?1",
            params![cur_cat],
            |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let (is_media, rollup_group) = cat_meta.unwrap_or((true, "Other".to_string()));

    if category_changed || title_changed {
        let mut effective_title = req
            .title
            .as_deref()
            .unwrap_or(if !cur_proj.is_empty() {
                cur_proj.as_str()
            } else {
                cur_title.as_str()
            })
            .trim()
            .to_string();
        let mut effective_ct = req
            .content_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if is_media
            && (effective_ct.as_deref() == Some("Youtube Video") || is_youtube_title(&effective_title))
        {
            if !effective_title.eq_ignore_ascii_case("youtube") && !effective_title.is_empty() {
                if cur_notes.trim().is_empty() {
                    cur_notes = effective_title.clone();
                } else if !cur_notes.contains(&effective_title) {
                    cur_notes = format!("{effective_title} — {cur_notes}");
                }
            }
            effective_title = "YouTube".to_string();
            effective_ct = Some("Youtube Video".to_string());
        }

        let (new_media_id, new_proj) = resolve_or_create_media_for_log(
            conn,
            &effective_title,
            &cur_cat,
            is_media,
            &rollup_group,
            effective_ct.as_deref(),
        )?;
        cur_media_id = new_media_id;
        cur_proj = new_proj;
    } else if req.content_type.is_some() {
        maybe_upgrade_content_type(conn, cur_media_id, req.content_type.as_deref());
    }

    let activity_type = default_activity_type_for_category(&cur_cat, &rollup_group);
    if let Some(t) = &req.tags {
        cur_tags = resolve_art_tags(&cur_cat, t, if !cur_proj.is_empty() { &cur_proj } else { &cur_title }, &cur_notes);
    } else if cur_cat.eq_ignore_ascii_case("Art") {
        if cur_tags.trim().is_empty() {
            cur_tags = resolve_art_tags(&cur_cat, "", if !cur_proj.is_empty() { &cur_proj } else { &cur_title }, &cur_notes);
        }
    } else if was_art && category_changed {
        cur_tags = String::new();
    }

    conn.execute(
        "UPDATE main.activity_logs
         SET date = ?1, media_id = ?2, duration_minutes = ?3, characters = ?4, pages = ?5,
             activity_type = ?6, category = ?7, project_name = ?8, notes = ?9, tags = ?10
         WHERE id = ?11",
        params![
            cur_date,
            cur_media_id,
            cur_mins,
            cur_chars,
            cur_pages,
            activity_type,
            cur_cat,
            cur_proj,
            cur_notes,
            cur_tags,
            id
        ],
    )?;
    Ok(())
}

pub fn bulk_delete_logs(conn: &Connection, ids: &[i64]) -> Result<usize> {
    let (deleted, _) = bulk_delete_logs_returning_thumbnails(conn, ids)?;
    Ok(deleted)
}

pub fn bulk_delete_logs_returning_thumbnails(
    conn: &Connection,
    ids: &[i64],
) -> Result<(usize, Vec<String>)> {
    let mut deleted = 0;
    let mut thumbnails = Vec::new();
    for id in ids {
        if let Ok(Some(thumb)) = conn
            .query_row(
                "SELECT NULLIF(TRIM(COALESCE(thumbnail_filename, '')), '') FROM main.activity_logs WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map(|opt| opt.flatten())
        {
            thumbnails.push(thumb);
        }
        deleted += conn.execute("DELETE FROM main.activity_logs WHERE id = ?1", params![id])?;
    }
    Ok((deleted, thumbnails))
}

pub fn list_media_aliases(conn: &Connection) -> Result<Vec<MediaAlias>> {
    let mut stmt =
        conn.prepare("SELECT id, media_id, alias FROM shared.media_aliases ORDER BY alias ASC")?;
    let rows = stmt.query_map([], |r| {
        Ok(MediaAlias {
            id: r.get(0)?,
            media_id: r.get(1)?,
            alias: r.get(2)?,
        })
    })?;
    rows.collect()
}

pub fn add_media_alias(conn: &Connection, req: &CreateMediaAliasRequest) -> Result<MediaAlias> {
    let alias = req.alias.trim();
    conn.execute(
        "INSERT INTO shared.media_aliases (media_id, alias) VALUES (?1, ?2)",
        params![req.media_id, alias],
    )?;
    Ok(MediaAlias {
        id: conn.last_insert_rowid(),
        media_id: req.media_id,
        alias: alias.to_string(),
    })
}

pub fn delete_media_alias(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM shared.media_aliases WHERE id = ?1", params![id])?;
    Ok(())
}

fn extract_cover_filename(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    std::path::Path::new(trimmed)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

fn query_prev_month_totals(
    conn: &Connection,
    year: i32,
    month: u32,
    elapsed_days: u32,
    is_partial_month: bool,
) -> Option<MonthlyGrandTotals> {
    let (py, pm) = if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    };
    let p_days = days_in_month(py, pm);
    let p_prefix = format!("{py:04}-{pm:02}");
    let p_start = format!("{p_prefix}-01");
    let compare_days = if is_partial_month {
        elapsed_days.min(p_days)
    } else {
        p_days
    };
    let p_end = format!("{p_prefix}-{compare_days:02}");

    let row: Option<(i64, i64, i64, i64, i64)> = conn
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(duration_minutes), 0),
                    COALESCE(SUM(characters), 0),
                    COALESCE(SUM(pages), 0),
                    COALESCE(SUM(CASE WHEN characters > 0 AND duration_minutes > 0 THEN duration_minutes ELSE 0 END), 0)
             FROM main.activity_logs
             WHERE date >= ?1 AND date <= ?2 AND date_precision = 'day'",
            params![p_start, p_end],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .ok()
        .flatten();

    let (cnt, mins, chars, pages, speed_mins) = row?;
    if cnt == 0 {
        return None;
    }
    let denom = compare_days.max(1) as f64;
    Some(MonthlyGrandTotals {
        total_minutes: mins,
        total_characters: chars,
        total_pages: pages,
        avg_minutes_per_day: mins as f64 / denom,
        avg_characters_per_day: chars as f64 / denom,
        avg_chars_per_hour: if chars > 0 && speed_mins > 0 {
            Some((chars as f64) * 60.0 / (speed_mins as f64))
        } else {
            None
        },
    })
}

pub fn get_monthly_snapshot(
    conn: &Connection,
    month_str: &str,
    today_str: Option<&str>,
) -> std::result::Result<MonthlySnapshot, String> {
    let (year, month) = parse_year_month(month_str)?;
    let month_prefix = format!("{year:04}-{month:02}");
    let start_date = format!("{month_prefix}-01");
    let total_days = days_in_month(year, month);
    let end_date = format!("{month_prefix}-{total_days:02}");

    let elapsed_days = if let Some(today) = today_str.and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()) {
        if today.year() == year && today.month() == month {
            today.day().max(1)
        } else {
            total_days
        }
    } else {
        total_days
    };

    let categories = list_categories(conn).map_err(|e| e.to_string())?;
    let cat_map: HashMap<String, &Category> =
        categories.iter().map(|c| (c.name.clone(), c)).collect();

    // Logs for this month
    let mut stmt = conn
        .prepare(
            "SELECT l.id, l.date, l.media_id, m.title, l.category, l.project_name,
                    l.duration_minutes, l.characters, l.pages, l.notes, m.variant,
                    m.cover_image, m.target_units, m.target_unit_type, m.extra_data,
                    l.thumbnail_filename, COALESCE(l.tags, '')
             FROM main.activity_logs l
             JOIN shared.media m ON m.id = l.media_id
             WHERE l.date >= ?1 AND l.date <= ?2 AND l.date_precision = 'day'
             ORDER BY l.date DESC, l.id DESC",
        )
        .map_err(|e| e.to_string())?;

    let mut media_targets: HashMap<i64, (i64, String, Option<i64>)> = HashMap::new();
    let logs: Vec<MonthlyLogRow> = stmt
        .query_map(params![start_date, end_date], |row| {
            let media_id: i64 = row.get(2)?;
            let media_title: String = row.get(3)?;
            let raw_cat: String = row.get(4)?;
            let project_name: String = row.get(5)?;
            let variant: String = row.get(10)?;
            let cover_raw: String = row.get::<_, Option<String>>(11)?.unwrap_or_default();
            let mut target_units: i64 = row.get::<_, Option<i64>>(12)?.unwrap_or(0);
            let target_unit_type: String = row
                .get::<_, Option<String>>(13)?
                .unwrap_or_else(|| "chars".to_string());
            let extra_raw: String = row.get::<_, Option<String>>(14)?.unwrap_or_default();
            let thumb_raw: String = row.get::<_, Option<String>>(15)?.unwrap_or_default();
            let tags_raw: String = row.get::<_, Option<String>>(16)?.unwrap_or_default();
            let mut external_watched_mins: Option<i64> = None;
            if !extra_raw.trim().is_empty() {
                if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(&extra_raw) {
                    if let Some(v) = map.get("plex_watched_minutes").and_then(|v| v.as_i64()) {
                        external_watched_mins = Some(v.max(0));
                    }
                    if target_units <= 0 && matches!(raw_cat.trim(), "VN" | "Book" | "Manga" | "Game") {
                        if let Some(raw_cc) = map.get("Character count").and_then(|v| v.as_str()) {
                            let digits: String = raw_cc.chars().filter(|c| c.is_ascii_digit()).collect();
                            if let Ok(parsed) = digits.parse::<i64>() {
                                if parsed > 0 {
                                    target_units = parsed;
                                }
                            }
                        }
                    }
                }
            }
            let category = if !raw_cat.trim().is_empty() {
                raw_cat.trim().to_string()
            } else if !variant.trim().is_empty() {
                variant.trim().to_string()
            } else {
                "Other".to_string()
            };
            let (rollup_group, is_media) = cat_map
                .get(&category)
                .map(|c| (c.rollup_group.clone(), c.is_media))
                .unwrap_or_else(|| ("Other".to_string(), true));
            let display_title = if !project_name.trim().is_empty() {
                project_name.clone()
            } else {
                media_title
            };
            let cover_filename = extract_cover_filename(&cover_raw);
            let thumbnail_filename = extract_cover_filename(&thumb_raw);
            Ok((
                MonthlyLogRow {
                    id: row.get(0)?,
                    date: row.get(1)?,
                    media_id,
                    title: display_title,
                    category,
                    rollup_group,
                    is_media,
                    project_name,
                    duration_minutes: row.get(6)?,
                    characters: row.get(7)?,
                    pages: row.get(8)?,
                    notes: row.get(9)?,
                    cover_filename,
                    thumbnail_filename,
                    tags: tags_raw,
                },
                target_units,
                target_unit_type,
                external_watched_mins,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>>>()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(log, tu, tut, ext_mins)| {
            if tu > 0 {
                media_targets.entry(log.media_id).or_insert((tu, tut, ext_mins));
            }
            log
        })
        .collect();

    // Anki daily rows for this month
    let mut anki_stmt = conn
        .prepare(
            "SELECT date, review_count, minutes, young_pct, mature_pct, added, young_cards, total_cards, k_count, sfa, leeches, notes
             FROM main.anki_daily
             WHERE date >= ?1 AND date <= ?2
             ORDER BY date ASC",
        )
        .map_err(|e| e.to_string())?;

    let anki_daily: Vec<AnkiDaily> = anki_stmt
        .query_map(params![start_date, end_date], |r| {
            Ok(AnkiDaily {
                date: r.get(0)?,
                review_count: r.get(1)?,
                minutes: r.get(2)?,
                young_pct: r.get(3)?,
                mature_pct: r.get(4)?,
                added: r.get(5)?,
                young_cards: r.get(6)?,
                total_cards: r.get(7)?,
                k_count: r.get(8)?,
                sfa: r.get(9)?,
                leeches: r.get(10)?,
                notes: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let anki_by_date: HashMap<&str, &AnkiDaily> =
        anki_daily.iter().map(|a| (a.date.as_str(), a)).collect();

    // Aggregate category totals, rollup totals, title totals, and daily series
    let mut cat_agg: HashMap<String, (i64, i64, i64, i64)> = HashMap::new();
    let mut rollup_agg: HashMap<String, (i64, i64, i64)> = HashMap::new();
    // (title, category) -> (media_id, is_media, cover_filename, minutes, characters, pages, last_date)
    let mut title_agg: HashMap<(String, String), (i64, bool, Option<String>, i64, i64, i64, String)> =
        HashMap::new();
    // day -> (total_mins, total_chars, total_pages, reading_mins_with_chars)
    let mut day_agg: BTreeMap<u32, (i64, i64, i64, i64)> = BTreeMap::new();

    let mut total_minutes: i64 = 0;
    let mut total_characters: i64 = 0;
    let mut total_pages: i64 = 0;
    let mut char_speed_mins: i64 = 0;

    for log in &logs {
        total_minutes += log.duration_minutes;
        total_characters += log.characters;
        total_pages += log.pages;
        if log.characters > 0 && log.duration_minutes > 0 {
            char_speed_mins += log.duration_minutes;
        }

        let ce = cat_agg.entry(log.category.clone()).or_insert((0, 0, 0, 0));
        ce.0 += log.duration_minutes;
        ce.1 += log.characters;
        ce.2 += log.pages;
        ce.3 += 1;

        let re = rollup_agg
            .entry(log.rollup_group.clone())
            .or_insert((0, 0, 0));
        re.0 += log.duration_minutes;
        re.1 += log.characters;
        re.2 += log.pages;

        let te = title_agg
            .entry((log.title.clone(), log.category.clone()))
            .or_insert((
                log.media_id,
                log.is_media,
                log.thumbnail_filename
                    .clone()
                    .or_else(|| log.cover_filename.clone()),
                0,
                0,
                0,
                log.date.clone(),
            ));
        if te.2.is_none() {
            te.2 = log
                .thumbnail_filename
                .clone()
                .or_else(|| log.cover_filename.clone());
        }
        te.3 += log.duration_minutes;
        te.4 += log.characters;
        te.5 += log.pages;
        if log.date > te.6 {
            te.6 = log.date.clone();
        }

        if let Some(day_num) = log.date.get(8..10).and_then(|s| s.parse::<u32>().ok()) {
            let de = day_agg.entry(day_num).or_insert((0, 0, 0, 0));
            de.0 += log.duration_minutes;
            de.1 += log.characters;
            de.2 += log.pages;
            if log.characters > 0 && log.duration_minutes > 0 {
                de.3 += log.duration_minutes;
            }
        }
    }

    let mut category_totals: Vec<CategoryMonthlyTotal> = cat_agg
        .into_iter()
        .map(|(category, (minutes, characters, pages, log_count))| {
            let meta = cat_map.get(&category);
            CategoryMonthlyTotal {
                category,
                color: meta
                    .map(|c| c.color.clone())
                    .unwrap_or_else(|| "#7aa2f7".to_string()),
                rollup_group: meta
                    .map(|c| c.rollup_group.clone())
                    .unwrap_or_else(|| "Other".to_string()),
                is_media: meta.map(|c| c.is_media).unwrap_or(true),
                minutes,
                characters,
                pages,
                log_count,
            }
        })
        .collect();
    category_totals.sort_by(|a, b| b.minutes.cmp(&a.minutes).then(a.category.cmp(&b.category)));

    let rollup_order = ["Reading", "Listening", "Output", "Creative", "Anki", "Other"];
    let mut rollup_totals: Vec<RollupMonthlyTotal> = rollup_agg
        .into_iter()
        .map(|(rollup_group, (minutes, characters, pages))| RollupMonthlyTotal {
            rollup_group,
            minutes,
            characters,
            pages,
        })
        .collect();
    rollup_totals.sort_by_key(|r| {
        rollup_order
            .iter()
            .position(|&g| g == r.rollup_group)
            .unwrap_or(99)
    });

    // Query lifetime totals for all media appearing in this month
    let mut lifetime_by_media: HashMap<i64, (i64, i64, i64)> = HashMap::new();
    let unique_media_ids: std::collections::HashSet<i64> =
        title_agg.values().map(|v| v.0).collect();
    for mid in unique_media_ids {
        if let Ok((l_mins, l_chars, l_pages)) = conn.query_row(
            "SELECT COALESCE(SUM(duration_minutes), 0), COALESCE(SUM(characters), 0), COALESCE(SUM(pages), 0)
             FROM main.activity_logs WHERE media_id = ?1",
            params![mid],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
        ) {
            lifetime_by_media.insert(mid, (l_mins, l_chars, l_pages));
        }
    }

    let mut title_totals: Vec<TitleMonthlyTotal> = title_agg
        .into_iter()
        .map(
            |((title, category), (media_id, is_media, cover_filename, minutes, characters, pages, last_date))| {
                let color = cat_map
                    .get(&category)
                    .map(|c| c.color.clone())
                    .unwrap_or_else(|| "#7aa2f7".to_string());
                let (target_units, target_unit_type, ext_watched_mins) = media_targets
                    .get(&media_id)
                    .cloned()
                    .unwrap_or_else(|| (0, "chars".to_string(), None));
                let (l_mins, l_chars, l_pages) = lifetime_by_media
                    .get(&media_id)
                    .copied()
                    .unwrap_or((minutes, characters, pages));
                let effective_lifetime_mins = if is_media {
                    l_mins.max(ext_watched_mins.unwrap_or(0))
                } else {
                    minutes
                };
                let lifetime_units = if target_unit_type == "pages" {
                    l_pages
                } else if target_unit_type == "minutes" {
                    // When Plex watched minutes are present, use them directly against Plex's
                    // current target_units so deleted seasons or rewatches don't push progress >100%.
                    ext_watched_mins.unwrap_or(l_mins)
                } else {
                    l_chars
                };
                let eta_hours = if target_units > 0 && lifetime_units < target_units && lifetime_units > 0 {
                    if target_unit_type == "minutes" {
                        Some(((target_units - lifetime_units) as f64) / 60.0)
                    } else if l_mins > 0 {
                        let rate_per_hour = (lifetime_units as f64) * 60.0 / (l_mins as f64);
                        if rate_per_hour > 0.0 {
                            Some(((target_units - lifetime_units) as f64) / rate_per_hour)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                };
                TitleMonthlyTotal {
                    media_id,
                    title,
                    category,
                    color,
                    is_media,
                    cover_filename,
                    minutes,
                    characters,
                    pages,
                    lifetime_minutes: effective_lifetime_mins,
                    last_date,
                    target_units,
                    target_unit_type,
                    lifetime_units,
                    eta_hours,
                }
            },
        )
        .collect();
    title_totals.sort_by(|a, b| b.minutes.cmp(&a.minutes).then(a.title.cmp(&b.title)));

    let mut daily_series = Vec::with_capacity(total_days as usize);
    for day in 1..=total_days {
        let date = format!("{month_prefix}-{day:02}");
        let (minutes, characters, pages, speed_mins) = day_agg.get(&day).copied().unwrap_or((0, 0, 0, 0));
        let chars_per_hour = if characters > 0 && speed_mins > 0 {
            Some((characters as f64) * 60.0 / (speed_mins as f64))
        } else {
            None
        };
        let anki = anki_by_date.get(date.as_str());
        daily_series.push(DailySeriesPoint {
            date,
            day,
            minutes,
            characters,
            pages,
            chars_per_hour,
            anki_minutes: anki.map(|a| a.minutes).unwrap_or(0),
            anki_young_pct: anki.and_then(|a| a.young_pct),
            anki_mature_pct: anki.and_then(|a| a.mature_pct),
        });
    }

    // Anki summary
    let anki_days = anki_daily.len() as i64;
    let anki_total_reviews: i64 = anki_daily.iter().map(|a| a.review_count).sum();
    let anki_total_minutes: i64 = anki_daily.iter().map(|a| a.minutes).sum();
    let anki_total_added: i64 = anki_daily.iter().map(|a| a.added).sum();
    let young_vals: Vec<f64> = anki_daily.iter().filter_map(|a| a.young_pct).collect();
    let mature_vals: Vec<f64> = anki_daily.iter().filter_map(|a| a.mature_pct).collect();
    let anki_summary = AnkiMonthlySummary {
        days_logged: anki_days,
        total_reviews: anki_total_reviews,
        total_minutes: anki_total_minutes,
        avg_reviews_per_day: if anki_days > 0 {
            anki_total_reviews as f64 / anki_days as f64
        } else {
            0.0
        },
        avg_minutes_per_day: if anki_days > 0 {
            anki_total_minutes as f64 / anki_days as f64
        } else {
            0.0
        },
        avg_young_pct: if !young_vals.is_empty() {
            Some(young_vals.iter().sum::<f64>() / young_vals.len() as f64)
        } else {
            None
        },
        avg_mature_pct: if !mature_vals.is_empty() {
            Some(mature_vals.iter().sum::<f64>() / mature_vals.len() as f64)
        } else {
            None
        },
        total_added: anki_total_added,
    };

    let denom = elapsed_days.max(1) as f64;
    let totals = MonthlyGrandTotals {
        total_minutes,
        total_characters,
        total_pages,
        avg_minutes_per_day: total_minutes as f64 / denom,
        avg_characters_per_day: total_characters as f64 / denom,
        avg_chars_per_hour: if total_characters > 0 && char_speed_mins > 0 {
            Some((total_characters as f64) * 60.0 / (char_speed_mins as f64))
        } else {
            None
        },
    };

    // Available months (newest first) from both activity_logs and anki_daily
    let mut months_stmt = conn
        .prepare(
            "SELECT DISTINCT ym FROM (
                 SELECT substr(date, 1, 7) AS ym FROM main.activity_logs WHERE length(date) >= 7 AND date_precision = 'day'
                 UNION
                 SELECT substr(date, 1, 7) AS ym FROM main.anki_daily WHERE length(date) >= 7
             )
             ORDER BY ym DESC",
        )
        .map_err(|e| e.to_string())?;
    let available_months: Vec<String> = months_stmt
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    // Autocomplete suggestions: active media titles + distinct project_names
    let suggestions = list_title_suggestions(conn).map_err(|e| e.to_string())?;

    let is_partial_month = elapsed_days < total_days;
    let prev_totals = query_prev_month_totals(conn, year, month, elapsed_days, is_partial_month);

    Ok(MonthlySnapshot {
        month: month_prefix,
        days_in_month: total_days,
        elapsed_days,
        categories,
        logs,
        category_totals,
        rollup_totals,
        title_totals,
        daily_series,
        anki_daily,
        anki_summary,
        totals,
        prev_totals,
        available_months,
        title_suggestions: suggestions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_art_tags_auto_tags_clip_studio_as_digital() {
        assert_eq!(
            resolve_art_tags("Art", "", "かっこいい勇者", "2 sessions · 14m session span"),
            "digital,clip-studio"
        );
        assert_eq!(
            resolve_art_tags("Art", "", "Clip Studio Paint", ""),
            "digital,clip-studio"
        );
    }

    #[test]
    fn resolve_art_tags_defaults_manual_art_to_analog() {
        assert_eq!(
            resolve_art_tags("Art", "", "Sketchbook study", "pencil on paper"),
            "analog"
        );
        assert_eq!(resolve_art_tags("Art", "", "Figure drawing", ""), "analog");
    }

    #[test]
    fn resolve_art_tags_respects_explicit_and_normalizes_tags() {
        assert_eq!(
            resolve_art_tags("Art", " Digital, Clip-Studio , digital ", "Piece", ""),
            "digital,clip-studio"
        );
        assert_eq!(resolve_art_tags("Book", "", "Novel", ""), "");
    }

    fn setup_test_monthly_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::init_db(dir.path().to_path_buf(), Some("tester")).unwrap();
        (dir, conn)
    }

    #[test]
    fn create_monthly_log_validates_date_and_nonzero_metrics() {
        let (_dir, conn) = setup_test_monthly_db();
        let bad_date = CreateMonthlyLogRequest {
            date: "not-a-date".to_string(),
            title: "Test Book".to_string(),
            category: "Book".to_string(),
            duration_minutes: 30,
            characters: 0,
            pages: 0,
            notes: String::new(),
            content_type: None,
            tags: String::new(),
            media_id: None,
        };
        assert!(create_monthly_log(&conn, &bad_date).is_err());

        let unpadded_date = CreateMonthlyLogRequest {
            date: "2027-1-5".to_string(),
            ..bad_date.clone()
        };
        assert!(create_monthly_log(&conn, &unpadded_date).is_err());

        let zero_metrics = CreateMonthlyLogRequest {
            date: "2027-01-01".to_string(),
            title: "Test Book".to_string(),
            category: "Book".to_string(),
            duration_minutes: 0,
            characters: 0,
            pages: 0,
            notes: String::new(),
            content_type: None,
            tags: String::new(),
            media_id: None,
        };
        assert!(create_monthly_log(&conn, &zero_metrics).is_err());
    }

    #[test]
    fn monthly_snapshot_excludes_non_day_precision_logs_and_matches_case_insensitively() {
        let (_dir, conn) = setup_test_monthly_db();
        let id1 = create_monthly_log(
            &conn,
            &CreateMonthlyLogRequest {
                date: "2027-01-02".to_string(),
                title: "Ainori".to_string(),
                category: "Video".to_string(),
                duration_minutes: 45,
                characters: 0,
                pages: 0,
                notes: String::new(),
                content_type: None,
                tags: String::new(),
                media_id: None,
            },
        )
        .unwrap();
        let id2 = create_monthly_log(
            &conn,
            &CreateMonthlyLogRequest {
                date: "2027-01-03".to_string(),
                title: "ainori".to_string(),
                category: "Video".to_string(),
                duration_minutes: 30,
                characters: 0,
                pages: 0,
                notes: String::new(),
                content_type: None,
                tags: String::new(),
                media_id: None,
            },
        )
        .unwrap();

        let media_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM shared.media WHERE LOWER(title) = 'ainori'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(media_count, 1);

        let media_id: i64 = conn
            .query_row("SELECT media_id FROM main.activity_logs WHERE id = ?1", params![id1], |r| r.get(0))
            .unwrap();
        let media_id2: i64 = conn
            .query_row("SELECT media_id FROM main.activity_logs WHERE id = ?1", params![id2], |r| r.get(0))
            .unwrap();
        assert_eq!(media_id, media_id2);

        // Insert a year-scoped log anchored to 2027-01-01; MonthlyView must NOT include it.
        crate::db::add_log(
            &conn,
            &crate::models::ActivityLog {
                id: None,
                media_id,
                duration_minutes: 500,
                characters: 0,
                date: "2027-01-01".to_string(),
                date_precision: crate::db::DatePrecision::Year,
                activity_type: "Watching".to_string(),
                notes: String::new(),
            },
        )
        .unwrap();

        // Also confirm db::add_log populated category automatically.
        let cat: String = conn
            .query_row(
                "SELECT category FROM main.activity_logs WHERE date_precision = 'year' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cat, "Video");

        let snap = get_monthly_snapshot(&conn, "2027-01", Some("2027-01-03")).unwrap();
        assert_eq!(snap.logs.len(), 2);
        assert_eq!(snap.totals.total_minutes, 75);
    }

    #[test]
    fn bulk_delete_returns_thumbnail_filenames() {
        let (_dir, conn) = setup_test_monthly_db();
        let id = create_monthly_log(
            &conn,
            &CreateMonthlyLogRequest {
                date: "2027-01-01".to_string(),
                title: "Sketch".to_string(),
                category: "Art".to_string(),
                duration_minutes: 60,
                characters: 0,
                pages: 0,
                notes: String::new(),
                content_type: None,
                tags: "analog".to_string(),
                media_id: None,
            },
        )
        .unwrap();
        conn.execute(
            "UPDATE main.activity_logs SET thumbnail_filename = 'log_1_abc.jpg' WHERE id = ?1",
            params![id],
        )
        .unwrap();

        let (deleted, thumbs) = bulk_delete_logs_returning_thumbnails(&conn, &[id]).unwrap();
        assert_eq!(deleted, 1);
        assert_eq!(thumbs, vec!["log_1_abc.jpg".to_string()]);
    }
}
