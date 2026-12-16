#!/usr/bin/env python3
"""Batch high-confidence Jiten.moe matcher for MochiEater.

Queries https://api.jiten.moe for media items missing Jiten metadata or cover
art. Only auto-applies exact normalized title matches (original/romaji/english)
so it never attaches wrong covers or character counts.

Updates:
  - shared.media.extra_data (Source (Jiten.moe), Character count, Word count,
    Unique kanji, Jiten difficulty)
  - shared.media.target_units (from characterCount if target_units == 0)
  - Downloads cover art via POST /api/covers/download (if cover_image is empty)
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import time
import unicodedata
import urllib.parse
import urllib.request
from typing import Any

JITEN_BASE = "https://api.jiten.moe"
VARIANT_TO_MEDIA_TYPE = {
    "Video": 1,
    "Book": 4,
    "Game": 6,
    "VN": 7,
    "Manga": 9,
    "Audio": 10,
}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower()
    s = re.sub(r"[\s\-_!！?？.。,:：;；~～()（）\[\]［］{}｛｝'\"「」『』・]", "", s)
    return s


def http_get_json(url: str) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "MochiEater/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


def search_jiten(title: str, media_type: int) -> list[dict[str, Any]]:
    params = {"titleFilter": title, "limit": "10"}
    if media_type > 0:
        params["mediaType"] = str(media_type)
    url = f"{JITEN_BASE}/api/media-deck/get-media-decks?{urllib.parse.urlencode(params)}"
    data = http_get_json(url)
    results = data.get("data") or []
    if not results and media_type > 0:
        url2 = f"{JITEN_BASE}/api/media-deck/get-media-decks?{urllib.parse.urlencode({'titleFilter': title, 'limit': '10'})}"
        results = (http_get_json(url2)).get("data") or []
    return results


def pick_exact_match(title: str, results: list[dict[str, Any]]) -> dict[str, Any] | None:
    target = norm(title)
    if not target or len(target) < 2:
        return None
    for d in results:
        candidates = [
            d.get("originalTitle") or "",
            d.get("romajiTitle") or "",
            d.get("englishTitle") or "",
        ]
        if any(norm(c) == target for c in candidates if c):
            return d
    return None


def main() -> None:
    ap = argparse.ArgumentParser(description="Auto-match MochiEater media to Jiten.moe")
    ap.add_argument("--data-dir", default="/mnt/cc/srv/mochieater/data")
    ap.add_argument("--api-base", default="https://mochi.shke.xyz")
    ap.add_argument("--recent-only", action="store_true", help="Only match media logged in the last 120 days")
    ap.add_argument("--limit", type=int, default=150)
    args = ap.parse_args()

    user_db = f"{args.data_dir}/kechimochi_user.db"
    shared_db = f"{args.data_dir}/kechimochi_shared_media.db"

    conn = sqlite3.connect(user_db)
    conn.execute("ATTACH DATABASE ? AS shared", (shared_db,))

    if args.recent_only:
        query = """
            SELECT DISTINCT m.id, m.title, m.variant, m.cover_image, m.target_units, m.extra_data
            FROM shared.media m
            JOIN main.activity_logs l ON l.media_id = m.id
            WHERE m.status != 'Archived'
              AND l.date >= date('now', '-120 days')
              AND (TRIM(COALESCE(m.cover_image, '')) = '' OR m.target_units = 0 OR m.extra_data NOT LIKE '%jiten.moe%')
            ORDER BY m.id DESC
            LIMIT ?
        """
    else:
        query = """
            SELECT m.id, m.title, m.variant, m.cover_image, m.target_units, m.extra_data
            FROM shared.media m
            WHERE m.status != 'Archived'
              AND m.variant IN ('VN', 'Book', 'Manga', 'Game', 'Video', 'Audio')
              AND (TRIM(COALESCE(m.cover_image, '')) = '' OR m.target_units = 0 OR m.extra_data NOT LIKE '%jiten.moe%')
            ORDER BY m.id DESC
            LIMIT ?
        """

    rows = conn.execute(query, (args.limit,)).fetchall()
    print(f"Checking {len(rows)} candidate media items against Jiten.moe...")

    matched = 0
    covers_downloaded = 0
    for mid, title, variant, cover_img, target_units, extra_raw in rows:
        t = (title or "").strip()
        if not t or t.startswith("(") or t.startswith("["):
            continue
        mtype = VARIANT_TO_MEDIA_TYPE.get(variant or "", 0)
        try:
            results = search_jiten(t, mtype)
            hit = pick_exact_match(t, results)
            if not hit:
                time.sleep(0.15)
                continue

            deck_id = hit["deckId"]
            detail = http_get_json(f"{JITEN_BASE}/api/media-deck/{deck_id}/detail")
            main_deck = (detail.get("data") or {}).get("mainDeck") or hit

            try:
                extra = json.loads(extra_raw or "{}")
                if not isinstance(extra, dict):
                    extra = {}
            except Exception:
                extra = {}

            extra["Source (Jiten.moe)"] = f"https://jiten.moe/decks/{deck_id}"
            char_count = main_deck.get("characterCount")
            if isinstance(char_count, (int, float)) and char_count > 0:
                extra["Character count"] = f"{int(char_count):,}"
            word_count = main_deck.get("wordCount")
            if isinstance(word_count, (int, float)) and word_count > 0:
                extra["Word count"] = f"{int(word_count):,}"
            kanji_count = main_deck.get("uniqueKanjiCount")
            if isinstance(kanji_count, (int, float)) and kanji_count > 0:
                extra["Unique kanji"] = f"{int(kanji_count):,}"
            diff = main_deck.get("difficultyRaw")
            if isinstance(diff, (int, float)) and diff >= 0:
                extra["Jiten difficulty"] = f"{diff:.2f}/5"

            new_target = target_units
            if (
                (new_target or 0) <= 0
                and variant in ("VN", "Book", "Manga", "Game")
                and isinstance(char_count, (int, float))
                and char_count > 0
            ):
                new_target = int(char_count)

            conn.execute(
                "UPDATE shared.media SET extra_data = ?, target_units = ?, target_unit_type = CASE WHEN target_units = 0 AND ? > 0 THEN 'chars' ELSE target_unit_type END WHERE id = ?",
                (json.dumps(extra, ensure_ascii=False), new_target, new_target, mid),
            )
            conn.commit()
            matched += 1

            # Download cover via MochiEater HTTP API if missing
            if not (cover_img or "").strip():
                cover_id = main_deck.get("parentDeckId") or deck_id
                cover_url = f"https://cdn.jiten.moe/{cover_id}/cover.jpg"
                try:
                    req = urllib.request.Request(
                        f"{args.api_base}/api/covers/download",
                        data=json.dumps({"media_id": mid, "url": cover_url}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=20) as resp:
                        if resp.status == 200:
                            covers_downloaded += 1
                except Exception:
                    pass

            print(f"  [MATCH] #{mid} {t} -> deck {deck_id} (chars={char_count})")
            time.sleep(0.2)
        except Exception as exc:
            print(f"  [ERR] #{mid} {t}: {exc}")
            time.sleep(0.3)

    conn.close()
    print(f"Done: matched {matched} / {len(rows)} items on Jiten.moe, downloaded {covers_downloaded} covers.")


if __name__ == "__main__":
    main()
