#!/usr/bin/env python3
"""Repeatable, idempotent Google Sheet -> MochiEater SQLite sync script.

Treats the Google Sheet (自動ログ) as the source of truth until MochiEater
takes over. Preserves existing media records & cover art in
kechimochi_shared_media.db while syncing:
  1. Monthly immersion logs (including native `pages`, `category`, `project_name`)
  2. Daily Anki metrics (`anki_daily` table: reviews, mins, young%, mature%, etc.)
  3. Graph Tracker targets (`media.target_units`, `media.target_unit_type`)

Usage:
  python3 scripts/sync_from_sheet.py \
      --data-dir /path/to/mochieater/data \
      --cache-dir /mnt/cc/srv/kechimochi/import/raw_tabs \
      --refresh-months 4
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sqlite3
import subprocess
import sys
import uuid
from typing import Any

SID = "1_9k1YnyTASQmDegP7DqinuW3m1qO3cz3rJJ6-tE5fiU"
MONTH_RE = re.compile(r"^([A-Z][a-z]{2})-(\d{4})$")
MONTH_NUM = {
    "Jan": 1, "Feb": 2, "Mar": 3, "Apr": 4, "May": 5, "Jun": 6,
    "Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12,
}
SHEET_SYNC_NAMESPACE = uuid.UUID("a4b8d3c1-7f2e-4c9a-9e12-6d5f8b4a1c30")

ACTIVITY_MAP = {
    "VN": "Reading", "Book": "Reading", "Manga": "Reading",
    "Game": "Playing", "Video": "Watching", "Audio": "Listening",
    "Output": "None", "Anki": "None", "Art": "None", "Writing": "None",
}
CONTENT_MAP = {
    "VN": "Visual Novel", "Book": "Novel", "Manga": "Manga",
    "Game": "Videogame", "Video": "Anime", "Audio": "Audio",
}
NON_MEDIA_CATS = {"Output", "Art", "Writing", "Anki"}

FETCHER_SNIPPET = r"""
import json, os, re, sys, time, urllib.parse, urllib.request
from google.oauth2 import service_account
from google.auth.transport.requests import Request

req_spec = json.loads(sys.stdin.read())
sid = req_spec["sid"]
tabs_to_fetch = req_spec["tabs"]  # list of {"name": ..., "range": ...}
sa_path = os.environ["GOOGLE_SERVICE_ACCOUNT_KEY_PATH"]

creds = service_account.Credentials.from_service_account_file(
    sa_path, scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"]
)
creds.refresh(Request())
hdr = {"Authorization": "Bearer " + creds.token}

def get(url):
    delay = 4
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=hdr), timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and attempt < 4:
                time.sleep(delay)
                delay *= 2
                continue
            raise

meta = get(f"https://sheets.googleapis.com/v4/spreadsheets/{sid}?fields=sheets.properties.title")
all_titles = [s["properties"]["title"] for s in meta.get("sheets", [])]
out = {"all_titles": all_titles, "data": {}}

if req_spec.get("discover_only"):
    print(json.dumps(out, ensure_ascii=False))
    sys.exit(0)

for item in tabs_to_fetch:
    name = item["name"]
    rng = urllib.parse.quote(item["range"], safe="")
    url = f"https://sheets.googleapis.com/v4/spreadsheets/{sid}/values/{rng}?valueRenderOption=FORMATTED_VALUE"
    vals = get(url).get("values", [])
    out["data"][name] = vals
    time.sleep(0.35)

print(json.dumps(out, ensure_ascii=False))
"""


def run_schedule_fetch(payload: dict[str, Any], container: str = "schedule") -> dict[str, Any]:
    proc = subprocess.run(
        ["docker", "exec", "-i", container, "python3", "-c", FETCHER_SNIPPET],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def parse_num(s: Any) -> float:
    txt = str(s or "").replace(",", "").replace("%", "").strip()
    if not txt or txt in ("-", "#REF!", "#DIV/0!", "#VALUE!", "#N/A", "N/A"):
        return 0.0
    try:
        return float(txt)
    except ValueError:
        return 0.0


def parse_opt_pct(s: Any) -> float | None:
    txt = str(s or "").replace(",", "").replace("%", "").strip()
    if not txt or txt in ("-", "#REF!", "#DIV/0!", "#VALUE!", "#N/A", "N/A"):
        return None
    try:
        v = float(txt)
        if 0.0 < v <= 1.0:
            v *= 100.0
        return round(v, 2)
    except ValueError:
        return None


def hms_to_min(s: Any) -> float:
    txt = str(s or "").strip()
    if not txt or txt.startswith("#"):
        return 0.0
    m = re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})", txt)
    if not m:
        return parse_num(txt)
    h, mm, ss = m.groups()
    return int(h or 0) * 60 + int(mm) + int(ss) / 60.0


def parse_anki_date(s: Any) -> str | None:
    txt = str(s or "").strip()
    for fmt in ("%m/%d/%Y", "%Y-%m-%d", "%m/%d/%y"):
        try:
            return datetime.datetime.strptime(txt, fmt).date().isoformat()
        except ValueError:
            pass
    return None


def parse_month_tab(tab_title: str, vals: list[list[str]]) -> list[dict[str, Any]]:
    m = MONTH_RE.match(tab_title)
    if not m or not vals:
        return []
    mon_num = MONTH_NUM[m.group(1)]
    year = int(m.group(2))

    hdr = [str(h).strip() for h in vals[0]]

    def find(name: str, default_idx: int) -> int:
        return hdr.index(name) if name in hdr else default_idx

    i_date = find("Date", 0)
    i_name = find("Name", 1)
    i_type = find("Type of Media", 2)
    has_mins = "Mins" in hdr
    i_mins = find("Mins", 3)
    i_chars = find("文字", 4)
    i_eps = find("Episode", 6)
    i_pages = find("Pages", 7)
    i_spent = hdr.index("Time Spent") if "Time Spent" in hdr else None

    def cell(row: list[str], idx: int) -> str:
        return str(row[idx]).strip() if idx < len(row) else ""

    rows: list[dict[str, Any]] = []
    for row_idx, row in enumerate(vals[1:], start=2):
        raw_day = cell(row, i_date)
        if not raw_day:
            continue
        dm = re.match(r"\s*(\d+)", raw_day)
        if not dm:
            continue
        day = int(dm.group(1))
        if not (1 <= day <= 31):
            continue
        try:
            iso_date = datetime.date(year, mon_num, day).isoformat()
        except ValueError:
            continue

        title = cell(row, i_name)
        cat = cell(row, i_type) or "Other"
        mins = int(round(
            parse_num(cell(row, i_mins))
            if has_mins
            else (hms_to_min(cell(row, i_spent)) if i_spent is not None else 0.0)
        ))
        chars = int(round(parse_num(cell(row, i_chars))))
        pages = int(round(parse_num(cell(row, i_pages))))
        ep = cell(row, i_eps)
        notes = f"Episode {ep}" if ep and ep not in ("0", "-") else ""

        if mins <= 0 and chars <= 0 and pages <= 0:
            continue

        rows.append({
            "row_idx": row_idx,
            "tab": tab_title,
            "date": iso_date,
            "title": title,
            "category": cat,
            "duration_minutes": max(0, mins),
            "characters": max(0, chars),
            "pages": max(0, pages),
            "notes": notes,
        })
    return rows


def sheet_row_uid(tab_title: str, row_idx: int) -> str:
    return str(uuid.uuid5(SHEET_SYNC_NAMESPACE, f"{tab_title}:{row_idx}"))


def build_sheet_tab_uid_set(tab_title: str, max_row_idx: int = 2500) -> set[str]:
    upper = max(2500, max_row_idx + 500)
    return {sheet_row_uid(tab_title, idx) for idx in range(2, upper + 1)}


def _is_uuid_v5(raw_uid: str) -> bool:
    try:
        return uuid.UUID(raw_uid).version == 5
    except (ValueError, AttributeError, TypeError):
        return False


def sync_to_sqlite(
    data_dir: str,
    month_tabs_data: dict[str, list[list[str]]],
    anki_vals: list[list[str]] | None,
    graph_tracker_vals: list[list[str]] | None,
    replace_synced_months: bool = True,
) -> None:
    user_db = os.path.join(data_dir, "kechimochi_user.db")
    shared_db = os.path.join(data_dir, "kechimochi_shared_media.db")
    if not os.path.exists(user_db) or not os.path.exists(shared_db):
        raise FileNotFoundError(f"Expected Kechimochi DBs in {data_dir}")

    conn = sqlite3.connect(user_db)
    conn.execute("ATTACH DATABASE ? AS shared", (shared_db,))
    conn.execute("PRAGMA foreign_keys = ON")

    # Ensure v9 columns/tables exist if running before server boot
    def has_col(schema: str, table: str, col: str) -> bool:
        cols = [r[1] for r in conn.execute(f"PRAGMA {schema}.table_info({table})").fetchall()]
        return col in cols

    if not has_col("main", "activity_logs", "pages"):
        raise RuntimeError(
            "Database has not been migrated to MochiEater schema v9 yet. "
            "Start MochiEater once against this data dir first."
        )

    cur = conn.cursor()

    def ensure_media(title: str, category: str) -> tuple[int, str]:
        is_non_media = category in NON_MEDIA_CATS
        if is_non_media:
            anchor_title = f"[{category}]"
            row = cur.execute(
                "SELECT id FROM shared.media WHERE title = ? AND variant = ?",
                (anchor_title, category),
            ).fetchone()
            if row:
                return row[0], title
            uid = str(uuid.uuid4())
            cur.execute(
                """INSERT INTO shared.media
                   (uid, title, default_activity_type, status, language, description,
                    cover_image, extra_data, content_type, tracking_status, variant,
                    target_units, target_unit_type)
                   VALUES (?, ?, ?, 'Archived', 'Japanese', '', '', '{}', 'Unknown', 'Untracked', ?, 0, 'chars')""",
                (uid, anchor_title, ACTIVITY_MAP.get(category, "None"), category),
            )
            return cur.lastrowid, title

        lookup_title = title if title else f"({category})"
        row = cur.execute(
            "SELECT id FROM shared.media WHERE title = ? AND variant = ?",
            (lookup_title, category),
        ).fetchone()
        if row:
            return row[0], ""
        row = cur.execute(
            "SELECT id FROM shared.media WHERE LOWER(title) = LOWER(?) AND LOWER(variant) = LOWER(?) ORDER BY id ASC LIMIT 1",
            (lookup_title, category),
        ).fetchone()
        if row:
            return row[0], ""
        row = cur.execute(
            "SELECT media_id FROM shared.media_aliases WHERE LOWER(alias) = LOWER(?)",
            (lookup_title,),
        ).fetchone()
        if row:
            return row[0], ""
        row = cur.execute(
            "SELECT id FROM shared.media WHERE title = ? ORDER BY id ASC LIMIT 1",
            (lookup_title,),
        ).fetchone()
        if row:
            return row[0], ""
        row = cur.execute(
            "SELECT id FROM shared.media WHERE LOWER(title) = LOWER(?) ORDER BY id ASC LIMIT 1",
            (lookup_title,),
        ).fetchone()
        if row:
            return row[0], ""

        uid = str(uuid.uuid4())
        cur.execute(
            """INSERT INTO shared.media
               (uid, title, default_activity_type, status, language, description,
                cover_image, extra_data, content_type, tracking_status, variant,
                target_units, target_unit_type)
               VALUES (?, ?, ?, 'Active', 'Japanese', '', '', '{}', ?, 'Ongoing', ?, 0, 'chars')""",
            (
                uid,
                lookup_title,
                ACTIVITY_MAP.get(category, "None"),
                CONTENT_MAP.get(category, "Unknown"),
                category,
            ),
        )
        return cur.lastrowid, ""

    has_thumbnail_col = has_col("main", "activity_logs", "thumbnail_filename")

    # 1. Sync monthly tabs
    total_logs_synced = 0
    for tab_title, vals in sorted(month_tabs_data.items()):
        m = MONTH_RE.match(tab_title)
        if not m:
            continue
        ym = f"{int(m.group(2)):04d}-{MONTH_NUM[m.group(1)]:02d}"
        parsed = parse_month_tab(tab_title, vals)
        if not parsed:
            continue

        incoming_uids = {sheet_row_uid(tab_title, r["row_idx"]) for r in parsed}
        if replace_synced_months:
            # Replace ONLY Sheet-owned rows (UUIDv5 derived from SHEET_SYNC_NAMESPACE
            # for this monthly tab) that are no longer present in the Sheet.
            # Native MochiEater logs (UUIDv4, e.g. photo-backed Art logs, manual logs,
            # Schedule-pushed logs) are never deleted.
            max_row_idx = max(r["row_idx"] for r in parsed)
            candidate_sheet_uids: set[str] | None = None
            select_sql = (
                "SELECT id, uid, COALESCE(thumbnail_filename, '') "
                "FROM main.activity_logs "
                "WHERE substr(date, 1, 7) = ? AND date_precision = 'day'"
                if has_thumbnail_col
                else "SELECT id, uid, '' "
                "FROM main.activity_logs "
                "WHERE substr(date, 1, 7) = ? AND date_precision = 'day'"
            )
            stale_ids: list[int] = []
            for row_id, existing_uid, existing_thumb in cur.execute(select_sql, (ym,)).fetchall():
                norm_uid = (existing_uid or "").strip().lower()
                if not norm_uid or norm_uid in incoming_uids:
                    continue
                if existing_thumb.strip():
                    # Never drop a row that has an attached local artwork/photo thumbnail.
                    continue
                if not _is_uuid_v5(norm_uid):
                    continue
                if candidate_sheet_uids is None:
                    candidate_sheet_uids = build_sheet_tab_uid_set(tab_title, max_row_idx)
                if norm_uid in candidate_sheet_uids:
                    stale_ids.append(row_id)

            if stale_ids:
                cur.executemany(
                    "DELETE FROM main.activity_logs WHERE id = ?",
                    [(rid,) for rid in stale_ids],
                )

        for r in parsed:
            # Ensure category exists
            cur.execute(
                "INSERT OR IGNORE INTO main.categories (name, color, rollup_group, is_media, sort_order) VALUES (?, '#a9b1d6', 'Other', ?, 50)",
                (r["category"], 0 if r["category"] in NON_MEDIA_CATS else 1),
            )
            media_id, project_name = ensure_media(r["title"], r["category"])
            uid = sheet_row_uid(tab_title, r["row_idx"])
            # Use ON CONFLICT(uid) DO UPDATE instead of INSERT OR REPLACE so existing
            # Sheet-owned rows keep their stable id as well as any native tags or
            # thumbnail_filename added in MochiEater.
            cur.execute(
                """INSERT INTO main.activity_logs
                   (uid, media_id, duration_minutes, characters, pages, date, date_precision,
                    activity_type, category, project_name, notes)
                   VALUES (?, ?, ?, ?, ?, ?, 'day', ?, ?, ?, ?)
                   ON CONFLICT(uid) DO UPDATE SET
                       media_id = excluded.media_id,
                       duration_minutes = excluded.duration_minutes,
                       characters = excluded.characters,
                       pages = excluded.pages,
                       date = excluded.date,
                       date_precision = excluded.date_precision,
                       activity_type = excluded.activity_type,
                       category = excluded.category,
                       project_name = excluded.project_name,
                       notes = excluded.notes""",
                (
                    uid,
                    media_id,
                    r["duration_minutes"],
                    r["characters"],
                    r["pages"],
                    r["date"],
                    ACTIVITY_MAP.get(r["category"], "None"),
                    r["category"],
                    project_name,
                    r["notes"],
                ),
            )
            total_logs_synced += 1

    # 2. Sync Anki daily tab
    anki_synced = 0
    if anki_vals and len(anki_vals) > 1:
        for row in anki_vals[1:]:
            if not row:
                continue
            iso_date = parse_anki_date(row[0])
            if not iso_date:
                continue

            def ac(idx: int) -> str:
                return str(row[idx]).strip() if idx < len(row) else ""

            review_count = int(round(parse_num(ac(1))))
            minutes = int(round(parse_num(ac(2))))
            young_pct = parse_opt_pct(ac(3))
            mature_pct = parse_opt_pct(ac(4))
            added = int(round(parse_num(ac(5))))
            young_cards = int(round(parse_num(ac(6))))
            total_cards = int(round(parse_num(ac(7))))
            k_count = int(round(parse_num(ac(8))))
            sfa = ac(9)
            leeches = int(round(parse_num(ac(10))))
            notes = ac(11)

            if (
                review_count == 0 and minutes == 0 and young_pct is None
                and mature_pct is None and added == 0 and total_cards == 0
                and not notes
            ):
                continue

            cur.execute(
                """INSERT INTO main.anki_daily
                   (date, review_count, minutes, young_pct, mature_pct, added,
                    young_cards, total_cards, k_count, sfa, leeches, notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                       notes = excluded.notes""",
                (
                    iso_date, review_count, minutes, young_pct, mature_pct,
                    added, young_cards, total_cards, k_count, sfa, leeches, notes,
                ),
            )
            anki_synced += 1

    # 3. Sync Graph Tracker targets onto shared.media
    targets_synced = 0
    if graph_tracker_vals:
        for row in graph_tracker_vals:
            if len(row) < 8:
                continue
            name = str(row[0]).strip()
            if not name or name in ("Input Name", "Active", "On Hold", "Completed", "Name"):
                continue
            target = int(round(parse_num(row[7])))
            if target <= 0:
                continue
            chars_val = parse_num(row[1])
            pages_val = parse_num(row[4]) if len(row) > 4 else 0.0
            unit_type = "pages" if (pages_val > 0 and chars_val == 0) else "chars"

            m_row = cur.execute(
                "SELECT id FROM shared.media WHERE title = ? ORDER BY id ASC LIMIT 1",
                (name,),
            ).fetchone()
            if m_row:
                cur.execute(
                    "UPDATE shared.media SET target_units = ?, target_unit_type = ? WHERE id = ?",
                    (target, unit_type, m_row[0]),
                )
                targets_synced += 1

    # 4. Clean empty-variant month artifact rows (1月..12月) if they have no logs
    cur.execute(
        """DELETE FROM shared.media
           WHERE TRIM(COALESCE(variant, '')) = ''
             AND title GLOB '[0-9]*月'
             AND id NOT IN (SELECT DISTINCT media_id FROM main.activity_logs)"""
    )

    conn.commit()
    conn.close()
    print(
        f"Sync complete: {total_logs_synced} monthly logs across {len(month_tabs_data)} tab(s), "
        f"{anki_synced} Anki days, {targets_synced} Graph Tracker targets."
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="Sync Google Sheet -> MochiEater SQLite")
    ap.add_argument("--data-dir", required=True, help="Directory with kechimochi_user.db & kechimochi_shared_media.db")
    ap.add_argument("--cache-dir", default="/mnt/cc/srv/kechimochi/import/raw_tabs", help="Local raw_tabs cache directory")
    ap.add_argument("--refresh-months", type=int, default=4, help="Number of most recent monthly tabs to refresh live from Google Sheets (0 = cache only)")
    ap.add_argument("--all-months", action="store_true", help="Sync all cached + refreshed monthly tabs (otherwise only refreshed months)")
    ap.add_argument("--container", default="schedule", help="Docker container with Google Sheets SA auth")
    args = ap.parse_args()

    os.makedirs(args.cache_dir, exist_ok=True)
    month_tabs_data: dict[str, list[list[str]]] = {}
    anki_vals: list[list[str]] | None = None
    gt_vals: list[list[str]] | None = None

    if args.refresh_months > 0:
        disc = run_schedule_fetch({"sid": SID, "tabs": [], "discover_only": True}, args.container)
        all_titles = disc["all_titles"]
        monthly_titles = [t for t in all_titles if MONTH_RE.match(t)]
        monthly_titles.sort(key=lambda t: (int(MONTH_RE.match(t).group(2)), MONTH_NUM[MONTH_RE.match(t).group(1)]))
        to_refresh = monthly_titles[-args.refresh_months:]

        fetch_list = [{"name": t, "range": f"'{t}'!A1:J2000"} for t in to_refresh]
        if "Anki" in all_titles:
            fetch_list.append({"name": "Anki", "range": "'Anki'!A1:L3000"})
        if "Graph Tracker" in all_titles:
            fetch_list.append({"name": "Graph Tracker", "range": "'Graph Tracker'!A1:L400"})

        print(f"Fetching live from Google Sheets via '{args.container}': {[x['name'] for x in fetch_list]}")
        res = run_schedule_fetch({"sid": SID, "tabs": fetch_list}, args.container)
        for name, vals in res["data"].items():
            if name == "Anki":
                anki_vals = vals
            elif name == "Graph Tracker":
                gt_vals = vals
            else:
                month_tabs_data[name] = vals
                cache_path = os.path.join(args.cache_dir, f"{name}.json")
                try:
                    with open(cache_path, "w", encoding="utf-8") as f:
                        json.dump(vals, f, ensure_ascii=False)
                except OSError:
                    pass

    if args.all_months:
        for fn in os.listdir(args.cache_dir):
            if fn.endswith(".json"):
                tab = fn[:-5]
                if MONTH_RE.match(tab) and tab not in month_tabs_data:
                    with open(os.path.join(args.cache_dir, fn), encoding="utf-8") as f:
                        month_tabs_data[tab] = json.load(f)

    if anki_vals is None:
        anki_cache = os.path.join(args.cache_dir, "Anki.json")
        if os.path.exists(anki_cache):
            with open(anki_cache, encoding="utf-8") as f:
                anki_vals = json.load(f)

    if gt_vals is None:
        gt_cache = os.path.join(args.cache_dir, "GraphTracker_head.json")
        if os.path.exists(gt_cache):
            with open(gt_cache, encoding="utf-8") as f:
                gt_vals = json.load(f)

    sync_to_sqlite(args.data_dir, month_tabs_data, anki_vals, gt_vals, replace_synced_months=True)


if __name__ == "__main__":
    main()
