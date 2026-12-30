import os
import sqlite3
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[2] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import sync_from_sheet  # noqa: E402


def create_disposable_mochieater_db(data_dir: str) -> None:
    user_db = os.path.join(data_dir, "kechimochi_user.db")
    shared_db = os.path.join(data_dir, "kechimochi_shared_media.db")

    sconn = sqlite3.connect(shared_db)
    sconn.executescript(
        """
        CREATE TABLE media (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uid TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            default_activity_type TEXT NOT NULL,
            status TEXT NOT NULL,
            language TEXT NOT NULL,
            description TEXT DEFAULT '',
            cover_image TEXT DEFAULT '',
            extra_data TEXT DEFAULT '{}',
            content_type TEXT DEFAULT 'Unknown',
            tracking_status TEXT DEFAULT 'Untracked',
            variant TEXT NOT NULL DEFAULT '',
            target_units INTEGER NOT NULL DEFAULT 0,
            target_unit_type TEXT NOT NULL DEFAULT 'chars',
            UNIQUE(title, variant)
        );
        CREATE TABLE media_aliases (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            media_id INTEGER NOT NULL,
            alias TEXT NOT NULL UNIQUE
        );
        """
    )
    sconn.commit()
    sconn.close()

    uconn = sqlite3.connect(user_db)
    uconn.executescript(
        """
        CREATE TABLE categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL DEFAULT '#7aa2f7',
            rollup_group TEXT NOT NULL DEFAULT 'Other',
            is_media INTEGER NOT NULL DEFAULT 1,
            tracks_chars INTEGER NOT NULL DEFAULT 0,
            tracks_pages INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE activity_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            uid TEXT NOT NULL DEFAULT '',
            media_id INTEGER NOT NULL,
            duration_minutes INTEGER NOT NULL,
            characters INTEGER NOT NULL DEFAULT 0,
            date TEXT NOT NULL,
            date_precision TEXT NOT NULL DEFAULT 'day',
            activity_type TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            pages INTEGER NOT NULL DEFAULT 0,
            category TEXT NOT NULL DEFAULT '',
            project_name TEXT NOT NULL DEFAULT '',
            thumbnail_filename TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX idx_activity_logs_uid ON activity_logs(uid);
        CREATE TABLE anki_daily (
            date TEXT PRIMARY KEY,
            review_count INTEGER NOT NULL DEFAULT 0,
            minutes INTEGER NOT NULL DEFAULT 0,
            young_pct REAL,
            mature_pct REAL,
            added INTEGER NOT NULL DEFAULT 0,
            young_cards INTEGER NOT NULL DEFAULT 0,
            total_cards INTEGER NOT NULL DEFAULT 0,
            k_count INTEGER NOT NULL DEFAULT 0,
            sfa TEXT NOT NULL DEFAULT '',
            leeches INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT ''
        );
        """
    )
    uconn.commit()
    uconn.close()


class SyncFromSheetRegressionTests(unittest.TestCase):
    def test_rerun_preserves_native_photo_art_logs_and_only_replaces_sheet_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            create_disposable_mochieater_db(tmpdir)

            header = ["Date", "Name", "Type of Media", "Mins", "文字", "", "Episode", "Pages"]
            initial_sheet = {
                "Dec-2026": [
                    header,
                    ["10", "Fate/Zero 6", "Book", "45", "9000", "", "", ""],
                    ["11", "Stale Sheet Entry", "Video", "30", "", "", "1", ""],
                ]
            }

            # Initial Sheet sync creates two Sheet-owned UUIDv5 rows
            sync_from_sheet.sync_to_sqlite(tmpdir, initial_sheet, None, None, replace_synced_months=True)

            user_db = os.path.join(tmpdir, "kechimochi_user.db")
            shared_db = os.path.join(tmpdir, "kechimochi_shared_media.db")
            conn = sqlite3.connect(user_db)
            conn.execute("ATTACH DATABASE ? AS shared", (shared_db,))

            # Record stable id of row 2 ("Fate/Zero 6") and attach native tags/thumb to verify ON CONFLICT preserves them
            row2_uid = sync_from_sheet.sheet_row_uid("Dec-2026", 2)
            row2_id = conn.execute(
                "SELECT id FROM main.activity_logs WHERE uid = ?", (row2_uid,)
            ).fetchone()[0]
            conn.execute(
                "UPDATE main.activity_logs SET tags = 'favorite', thumbnail_filename = 'sheet_custom.jpg' WHERE id = ?",
                (row2_id,),
            )

            # Insert native photo-backed Art log (UUIDv4), native Output log (UUIDv4), and non-Sheet UUIDv5 log
            conn.execute(
                """INSERT INTO shared.media
                   (uid, title, default_activity_type, status, language, variant)
                   VALUES (?, '[Art]', 'None', 'Archived', 'Japanese', 'Art')""",
                (str(uuid.uuid4()),),
            )
            art_media_id = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
            native_art_uid = str(uuid.uuid4())
            conn.execute(
                """INSERT INTO main.activity_logs
                   (uid, media_id, duration_minutes, characters, pages, date, date_precision,
                    activity_type, category, project_name, notes, thumbnail_filename, tags)
                   VALUES (?, ?, 62, 0, 0, '2026-12-28', 'day', 'None', 'Art',
                           'Analog Sketch 2026-12-28', 'pencil study', 'log_99_photo.jpg', 'analog')""",
                (native_art_uid, art_media_id),
            )

            native_output_uid = str(uuid.uuid4())
            conn.execute(
                """INSERT INTO main.activity_logs
                   (uid, media_id, duration_minutes, characters, pages, date, date_precision,
                    activity_type, category, project_name, notes)
                   VALUES (?, ?, 120, 0, 0, '2026-12-29', 'day', 'None', 'Output', 'Tae', 'Discord call')""",
                (native_output_uid, art_media_id),
            )

            other_ns_v5_uid = str(uuid.uuid5(uuid.NAMESPACE_URL, "https://example.com/non-sheet-log"))
            conn.execute(
                """INSERT INTO main.activity_logs
                   (uid, media_id, duration_minutes, characters, pages, date, date_precision,
                    activity_type, category, project_name, notes)
                   VALUES (?, ?, 20, 0, 0, '2026-12-15', 'day', 'Reading', 'Book', '', 'legacy sync')""",
                (other_ns_v5_uid, art_media_id),
            )
            conn.commit()
            conn.close()

            # Re-run Sheet sync where row 2 is updated (45 -> 60 mins) and row 3 ("Stale Sheet Entry") is deleted
            refreshed_sheet = {
                "Dec-2026": [
                    header,
                    ["10", "Fate/Zero 6", "Book", "60", "12000", "", "", ""],
                ]
            }
            sync_from_sheet.sync_to_sqlite(tmpdir, refreshed_sheet, None, None, replace_synced_months=True)

            conn = sqlite3.connect(user_db)
            rows = {
                r[1]: r
                for r in conn.execute(
                    """SELECT id, uid, duration_minutes, characters, category, project_name,
                              notes, thumbnail_filename, tags
                       FROM main.activity_logs"""
                ).fetchall()
            }
            conn.close()

            # 1. Stale Sheet-owned row (row 3) was cleanly deleted
            row3_uid = sync_from_sheet.sheet_row_uid("Dec-2026", 3)
            self.assertNotIn(row3_uid, rows)

            # 2. Updated Sheet-owned row (row 2) kept its stable id, updated metrics, and preserved tags & thumbnail
            self.assertIn(row2_uid, rows)
            r2 = rows[row2_uid]
            self.assertEqual(r2[0], row2_id)
            self.assertEqual(r2[2], 60)
            self.assertEqual(r2[3], 12000)
            self.assertEqual(r2[7], "sheet_custom.jpg")
            self.assertEqual(r2[8], "favorite")

            # 3. Native photo-backed Art log is completely intact (duration, project_name, notes, thumbnail, tags)
            self.assertIn(native_art_uid, rows)
            art = rows[native_art_uid]
            self.assertEqual(art[2], 62)
            self.assertEqual(art[4], "Art")
            self.assertEqual(art[5], "Analog Sketch 2026-12-28")
            self.assertEqual(art[6], "pencil study")
            self.assertEqual(art[7], "log_99_photo.jpg")
            self.assertEqual(art[8], "analog")

            # 4. Native Output log and non-Sheet UUIDv5 log are completely intact
            self.assertIn(native_output_uid, rows)
            self.assertIn(other_ns_v5_uid, rows)

    def test_stale_sheet_row_with_attached_thumbnail_is_protected(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            create_disposable_mochieater_db(tmpdir)

            header = ["Date", "Name", "Type of Media", "Mins", "文字", "", "Episode", "Pages"]
            initial_sheet = {
                "Dec-2026": [
                    header,
                    ["10", "Book A", "Book", "30", "5000", "", "", ""],
                    ["11", "Sketch With Photo", "Art", "40", "", "", "", ""],
                ]
            }
            sync_from_sheet.sync_to_sqlite(tmpdir, initial_sheet, None, None, replace_synced_months=True)

            user_db = os.path.join(tmpdir, "kechimochi_user.db")
            row3_uid = sync_from_sheet.sheet_row_uid("Dec-2026", 3)
            conn = sqlite3.connect(user_db)
            conn.execute(
                "UPDATE main.activity_logs SET thumbnail_filename = 'attached_art.jpg', tags = 'analog' WHERE uid = ?",
                (row3_uid,),
            )
            conn.commit()
            conn.close()

            # Remove row 3 from the Sheet, re-sync -> must NOT drop the photo-backed row
            refreshed_sheet = {
                "Dec-2026": [
                    header,
                    ["10", "Book A", "Book", "30", "5000", "", "", ""],
                ]
            }
            sync_from_sheet.sync_to_sqlite(tmpdir, refreshed_sheet, None, None, replace_synced_months=True)

            conn = sqlite3.connect(user_db)
            row = conn.execute(
                "SELECT thumbnail_filename, tags FROM main.activity_logs WHERE uid = ?",
                (row3_uid,),
            ).fetchone()
            conn.close()
            self.assertEqual(row, ("attached_art.jpg", "analog"))


if __name__ == "__main__":
    unittest.main()
