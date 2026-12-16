#!/usr/bin/env python3
"""Pull exact cover art & progress targets into MochiEater from schedule's local media sources.

Reads /mnt/cc/srv/schedule/time_usage/db.sqlite strictly READ-ONLY (?mode=ro)
and queries local services (Plex, Komga, Audiobookshelf) via `docker exec schedule`
plus public fallbacks (VNDB, cleaned Jiten, Steam Store) for VNs/Books/Games.

Never overwrites existing manual covers or existing non-zero target_units.
"""

from __future__ import annotations

import argparse
import base64
import html
import json
import os
import re
import sqlite3
import subprocess
import time
import unicodedata
import urllib.parse
import urllib.request
import uuid
import zipfile
from typing import Any

SCHEDULE_DB = "/mnt/cc/srv/schedule/time_usage/db.sqlite"
CALIBRE_DIR = "/mnt/rd/CalibreLibrary-scale"
PLAYNITE_DIR = "/mnt/wnplaynite"
MOCHI_DATA = "/mnt/cc/srv/mochieater/data"
MOCHI_API = "https://mochi.shke.xyz"

# Runs inside `schedule` container to fetch binary cover images & runtime/page metadata
# using schedule's own Plex/Komga/ABS credentials (without exposing secrets to stdout).
LOCAL_FETCHER = r"""
import base64, json, os, sys, urllib.error, urllib.parse, urllib.request

req = json.loads(sys.stdin.read())
kind = req["kind"]

def fetch_bytes(url, headers=None, timeout=20):
    r = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        ct = resp.headers.get("Content-Type", "image/jpeg")
        return resp.read(), ct

def fetch_json(url, headers=None, timeout=20):
    data, _ = fetch_bytes(url, headers=headers, timeout=timeout)
    return json.loads(data.decode("utf-8"))

out = {"ok": False}
try:
    if kind == "plex":
        plex_url = os.environ.get("PLEX_URL", "").rstrip("/")
        token = os.environ.get("PLEX_TOKEN", "")
        rk = req["rating_key"]
        hdr = {"X-Plex-Token": token, "Accept": "application/json"}
        meta = fetch_json(f"{plex_url}/library/metadata/{rk}", hdr)
        items = meta.get("MediaContainer", {}).get("Metadata", [])
        if items:
            item = items[0]
            show_key = item.get("grandparentRatingKey") or item.get("parentRatingKey") or item.get("ratingKey")
            thumb = item.get("grandparentThumb") or item.get("parentThumb") or item.get("thumb")
            total_mins = 0
            watched_mins = 0
            # If this is a show/episode, fetch all leaves to compute total & watched show runtime
            if item.get("type") in ("episode", "season", "show") and show_key:
                try:
                    leaves = fetch_json(f"{plex_url}/library/metadata/{show_key}/allLeaves", hdr)
                    eps = leaves.get("MediaContainer", {}).get("Metadata", [])
                    dur_ms = sum(int(e.get("duration") or 0) for e in eps)
                    wat_ms = sum(int(e.get("duration") or 0) for e in eps if (e.get("viewCount") or 0) > 0)
                    if dur_ms > 0:
                        total_mins = round(dur_ms / 60000)
                    if wat_ms > 0:
                        watched_mins = round(wat_ms / 60000)
                except Exception:
                    pass
            elif item.get("duration"):
                total_mins = round(int(item["duration"]) / 60000)
                if (item.get("viewCount") or 0) > 0:
                    watched_mins = total_mins

            img_b64 = None
            ct = "image/jpeg"
            if thumb and not req.get("skip_image"):
                raw, ct = fetch_bytes(f"{plex_url}{thumb}", hdr)
                img_b64 = base64.b64encode(raw).decode("ascii")
            out = {"ok": True, "image_b64": img_b64, "content_type": ct, "total_minutes": total_mins, "watched_minutes": watched_mins}

    elif kind == "komga":
        komga_url = os.environ.get("KOMGA_URL", "").rstrip("/")
        user = os.environ.get("KOMGA_USER", "")
        pwd = os.environ.get("KOMGA_PASSWORD", "")
        auth = base64.b64encode(f"{user}:{pwd}".encode()).decode("ascii")
        hdr = {"Authorization": f"Basic {auth}", "Accept": "application/json"}
        sid = req.get("series_id")
        bid = req.get("book_id")
        total_pages = 0
        if sid:
            try:
                smeta = fetch_json(f"{komga_url}/api/v1/series/{sid}", hdr)
                # Fetch books to sum pages
                books = fetch_json(f"{komga_url}/api/v1/series/{sid}/books?size=500", hdr)
                total_pages = sum(int((b.get("media") or {}).get("pagesCount") or 0) for b in books.get("content", []))
            except Exception:
                pass
            raw, ct = fetch_bytes(f"{komga_url}/api/v1/series/{sid}/thumbnail", {"Authorization": f"Basic {auth}"})
        elif bid:
            raw, ct = fetch_bytes(f"{komga_url}/api/v1/books/{bid}/thumbnail", {"Authorization": f"Basic {auth}"})
        else:
            raw, ct = b"", "image/jpeg"
        if raw:
            out = {
                "ok": True,
                "image_b64": base64.b64encode(raw).decode("ascii"),
                "content_type": ct,
                "total_pages": total_pages,
            }

    elif kind == "abs":
        abs_url = os.environ.get("ABS_URL", "").rstrip("/")
        api_key = os.environ.get("ABS_API_KEY", "")
        item_id = req["item_id"]
        hdr = {"Authorization": f"Bearer {api_key}"}
        raw, ct = fetch_bytes(f"{abs_url}/api/items/{item_id}/cover", hdr)
        if raw:
            out = {
                "ok": True,
                "image_b64": base64.b64encode(raw).decode("ascii"),
                "content_type": ct,
            }
except Exception as e:
    out = {"ok": False, "error": str(e)}

print(json.dumps(out))
"""


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower()
    s = re.sub(r"[\s\-_!！?？.。,:：;；~～()（）\[\]［］{}｛｝'\"「」『』・:：]", "", s)
    return s


def strip_parens(s: str) -> str:
    return re.sub(r"\s*[\(（][^\)）]*[\)）]\s*", " ", s or "").strip()


def call_schedule_fetcher(payload: dict[str, Any]) -> dict[str, Any]:
    proc = subprocess.run(
        ["docker", "exec", "-i", "schedule", "python3", "-c", LOCAL_FETCHER],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        timeout=35,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return {"ok": False, "error": proc.stderr.strip()}
    return json.loads(proc.stdout)


def upload_cover_bytes(api_base: str, media_id: int, raw: bytes, content_type: str) -> bool:
    ext = "png" if "png" in content_type.lower() else ("webp" if "webp" in content_type.lower() else "jpg")
    boundary = f"----MochiBoundary{uuid.uuid4().hex}"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="cover.{ext}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode("utf-8") + raw + f"\r\n--{boundary}--\r\n".encode("utf-8")

    req = urllib.request.Request(
        f"{api_base}/api/covers/{media_id}",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status in (200, 201, 204)
    except Exception as e:
        print(f"    [upload err] media {media_id}: {e}")
        return False


def download_cover_url(api_base: str, media_id: int, url: str) -> bool:
    req = urllib.request.Request(
        f"{api_base}/api/covers/download",
        data=json.dumps({"media_id": media_id, "url": url}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status in (200, 201, 204)
    except Exception:
        return False


def lookup_vndb(title: str, vndb_id: str | None = None) -> tuple[str | None, int]:
    """Returns (image_url, char_count_or_0)."""
    fields = "id,title,alttitle,titles.title,aliases,image.url,length_minutes"
    payload = (
        {"filters": ["id", "=", vndb_id], "fields": fields, "results": 1}
        if vndb_id
        else {"filters": ["search", "=", strip_parens(title)], "fields": fields, "results": 5}
    )
    req = urllib.request.Request(
        "https://api.vndb.org/kana/vn",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "MochiEater/1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.load(r)
        results = data.get("results") or []
        if not results:
            return None, 0
        if vndb_id:
            hit = results[0]
        else:
            tn = norm(strip_parens(title))
            tn_short = norm(re.sub(r"\s*for\s+nintendo\s+switch.*$", "", strip_parens(title), flags=re.I))
            hit = None
            for cand in results:
                names = [cand.get("title") or "", cand.get("alttitle") or ""]
                for t_obj in (cand.get("titles") or []):
                    if isinstance(t_obj, dict) and t_obj.get("title"):
                        names.append(t_obj["title"])
                for al in (cand.get("aliases") or []):
                    if isinstance(al, str):
                        names.append(al)
                for nm in names:
                    cn = norm(nm)
                    if not cn:
                        continue
                    if tn == cn or tn_short == cn or (len(tn_short) >= 4 and (cn.startswith(tn_short) or tn_short.startswith(cn))):
                        hit = cand
                        break
                if hit:
                    break
            # If VNDB returned exactly 1 result for a specific query (>= 8 normalized chars), trust it
            if not hit and len(results) == 1 and len(tn_short) >= 8:
                hit = results[0]
            if not hit:
                return None, 0
        img = (hit.get("image") or {}).get("url")
        return img, 0
    except Exception:
        return None, 0


def build_playnite_index(playnite_dir: str) -> tuple[dict[str, str], dict[str, str]]:
    """Returns (by_norm_title -> cover_path, by_uuid -> cover_path) from Playnite's local library."""
    by_title: dict[str, str] = {}
    by_uuid: dict[str, str] = {}
    games_db = os.path.join(playnite_dir, "library", "games.db")
    files_dir = os.path.join(playnite_dir, "library", "files")
    if not os.path.exists(games_db) or not os.path.isdir(files_dir):
        return by_title, by_uuid

    with open(games_db, "rb") as f:
        raw = f.read()

    pat = re.compile(rb"CoverImage\x00.{4}([0-9a-fA-F-]{36})[\\/]([^\x00]{3,120})\x00", re.DOTALL)
    for m in pat.finditer(raw):
        uid = m.group(1).decode().lower()
        fname = m.group(2).decode("utf-8", "ignore")
        cpath = os.path.join(files_dir, uid, fname)
        if not os.path.isfile(cpath):
            continue
        by_uuid[uid] = cpath
        chunk = raw[max(0, m.start() - 1500):m.end() + 1500]
        nm = re.search(rb"\x02Name\x00(.{4})", chunk, re.DOTALL)
        if nm:
            nlen = int.from_bytes(nm.group(1), "little")
            if 1 < nlen < 200:
                gname = chunk[nm.end():nm.end() + nlen - 1].decode("utf-8", "ignore").strip()
                for k in (norm(gname), norm(strip_parens(gname))):
                    if k:
                        by_title.setdefault(k, cpath)

    # Also cross-reference GameActivity JSONs (exact game_uuid -> Name)
    ga_dir = os.path.join(playnite_dir, "ExtensionsData", "afbb1a0d-04a1-4d0c-9afa-c6e42ca855b4", "GameActivity")
    if os.path.isdir(ga_dir):
        for fn in os.listdir(ga_dir):
            if not fn.endswith(".json"):
                continue
            uid = fn[:-5].lower()
            cpath = by_uuid.get(uid)
            if not cpath:
                continue
            try:
                with open(os.path.join(ga_dir, fn), encoding="utf-8") as f:
                    gname = (json.load(f).get("Name") or "").strip()
                for k in (norm(gname), norm(strip_parens(gname))):
                    if k:
                        by_title.setdefault(k, cpath)
            except Exception:
                pass

    return by_title, by_uuid


def lookup_steam(title: str) -> str | None:
    clean = strip_parens(title)
    url = f"https://store.steampowered.com/api/storesearch/?term={urllib.parse.quote(clean)}&l=english&cc=US"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "MochiEater/1.0"}), timeout=15) as r:
            data = json.load(r)
        items = data.get("items") or []
        tn = norm(clean)
        for it in items[:5]:
            inorm = norm(it.get("name") or "")
            if inorm == tn or (len(tn) >= 5 and (inorm.startswith(tn) or tn.startswith(inorm))):
                appid = it.get("id")
                if appid:
                    return f"https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/library_600x900.jpg"
        return None
    except Exception:
        return None


_TTU_CHAR_RE = re.compile(
    r"[0-9A-Za-z\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A々〆〇ヶー]"
)


def count_epub_chars(folder_path: str) -> int:
    """Count ttu-style characters (excluding ruby <rt>/<rp>, whitespace, punctuation) from the EPUB in folder_path."""
    if not folder_path or not os.path.isdir(folder_path):
        return 0
    epubs = [f for f in os.listdir(folder_path) if f.lower().endswith(".epub")]
    if not epubs:
        return 0
    epub_path = os.path.join(folder_path, epubs[0])
    total = 0
    try:
        with zipfile.ZipFile(epub_path, "r") as z:
            for name in z.namelist():
                nl = name.lower()
                if not nl.endswith((".xhtml", ".html", ".htm")):
                    continue
                if any(skip in nl for skip in ("toc", "nav", "cover", "titlepage", "colophon")):
                    continue
                raw = z.read(name).decode("utf-8", errors="ignore")
                m = re.search(r"<body[^>]*>(.*?)</body>", raw, re.S | re.I)
                txt = m.group(1) if m else raw
                txt = re.sub(r"<(script|style|rt|rp)[^>]*>.*?</\1>", "", txt, flags=re.S | re.I)
                txt = re.sub(r"<[^>]+>", "", txt)
                txt = html.unescape(txt)
                total += len(_TTU_CHAR_RE.findall(txt))
    except Exception:
        return 0
    return total


def build_calibre_index(calibre_dir: str) -> dict[str, tuple[str, str, int, float | None]]:
    """Returns norm_title -> (cover_path, folder_path, japanese_characters, difficulty)."""
    db_path = os.path.join(calibre_dir, "metadata.db")
    if not os.path.exists(db_path):
        return {}
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    index: dict[str, tuple[str, str, int, float | None]] = {}
    query = """
        SELECT b.title, b.path, b.has_cover,
               COALESCE(c3.value, 0) AS jp_chars,
               c1.value AS difficulty
        FROM books b
        LEFT JOIN custom_column_3 c3 ON c3.book = b.id
        LEFT JOIN custom_column_1 c1 ON c1.book = b.id
        WHERE b.path IS NOT NULL AND b.path != ''
    """
    for title, rel_path, has_cover, jp_chars, diff in conn.execute(query):
        folder_path = os.path.join(calibre_dir, rel_path) if rel_path else ""
        cover_path = os.path.join(folder_path, "cover.jpg") if has_cover and folder_path else ""
        jp_c = int(jp_chars or 0)
        d_val = float(diff) if diff is not None else None
        for key in (norm(title or ""), norm(strip_parens(title or ""))):
            if not key:
                continue
            prev = index.get(key)
            # Prefer entries that have both cover and jp_chars
            if prev is None or (not prev[0] and cover_path) or (prev[2] == 0 and jp_c > 0):
                index[key] = (cover_path, folder_path, jp_c, d_val)
    conn.close()
    return index


def main() -> None:
    ap = argparse.ArgumentParser(description="Backfill MochiEater covers & targets from schedule's local media sources")
    ap.add_argument("--recent-days", type=int, default=180, help="Prioritize media logged in last N days (0 = all)")
    ap.add_argument("--calibre-only", action="store_true", help="Only run the fast local CalibreLibrary-scale pass")
    ap.add_argument("--playnite-only", action="store_true", help="Only run Playnite + improved VNDB pass for Games/VNs")
    ap.add_argument("--api-base", default=MOCHI_API)
    args = ap.parse_args()

    if args.playnite_only:
        pn_by_title, pn_by_uuid = build_playnite_index(PLAYNITE_DIR)
        print(f"Indexed Playnite: {len(pn_by_title)} titles, {len(pn_by_uuid)} game UUIDs with covers")
        # Also read schedule DB (RO) for title -> playnite game_uuid
        sched_pn_uuid: dict[str, str] = {}
        if os.path.exists(SCHEDULE_DB):
            sconn = sqlite3.connect(f"file:{SCHEDULE_DB}?mode=ro", uri=True)
            for title, meta_raw in sconn.execute("SELECT title, metadata FROM time_entries WHERE source='playnite' AND title IS NOT NULL"):
                try:
                    gu = (json.loads(meta_raw or "{}").get("game_uuid") or "").lower()
                    if gu:
                        sched_pn_uuid.setdefault(norm(title), gu)
                        sched_pn_uuid.setdefault(norm(strip_parens(title)), gu)
                except Exception:
                    pass
            sconn.close()

        mconn = sqlite3.connect(f"{MOCHI_DATA}/kechimochi_user.db")
        mconn.execute("ATTACH DATABASE ? AS shared", (f"{MOCHI_DATA}/kechimochi_shared_media.db",))
        rows = mconn.execute(
            """SELECT id, title, variant
               FROM shared.media
               WHERE status != 'Archived'
                 AND variant IN ('Game', 'VN')
                 AND TRIM(COALESCE(cover_image, '')) = ''
               ORDER BY id DESC"""
        ).fetchall()
        uploaded = 0
        for mid, title, variant in rows:
            t = (title or "").strip()
            if not t:
                continue
            tn = norm(t)
            tn_s = norm(strip_parens(t))
            # 1. Playnite exact UUID or title match
            cpath = (
                pn_by_uuid.get(sched_pn_uuid.get(tn, "") or sched_pn_uuid.get(tn_s, ""))
                or pn_by_title.get(tn)
                or pn_by_title.get(tn_s)
            )
            if cpath and os.path.isfile(cpath):
                ext = os.path.splitext(cpath)[1].lower()
                ctype = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
                with open(cpath, "rb") as f:
                    if upload_cover_bytes(args.api_base, mid, f.read(), ctype):
                        uploaded += 1
                        print(f"  [Playnite] #{mid} [{variant}] {t}")
                        continue
            # 2. Improved VNDB fallback for VNs
            if variant == "VN":
                img_url, _ = lookup_vndb(t)
                if img_url and download_cover_url(args.api_base, mid, img_url):
                    uploaded += 1
                    print(f"  [VNDB] #{mid} [{variant}] {t}")
                time.sleep(0.15)
        mconn.close()
        print(f"Playnite + VNDB pass done: uploaded {uploaded} covers.")
        return

    calibre_index = build_calibre_index(CALIBRE_DIR)
    print(f"Indexed CalibreLibrary-scale: {len(calibre_index)} normalized titles")

    if args.calibre_only:
        mconn = sqlite3.connect(f"{MOCHI_DATA}/kechimochi_user.db")
        mconn.execute("ATTACH DATABASE ? AS shared", (f"{MOCHI_DATA}/kechimochi_shared_media.db",))
        rows = mconn.execute(
            """SELECT id, title, variant, cover_image, target_units, extra_data
               FROM shared.media
               WHERE status != 'Archived'
                 AND variant IN ('Book', 'Manga', 'VN')
                 AND (TRIM(COALESCE(cover_image, '')) = '' OR target_units = 0)
               ORDER BY id DESC"""
        ).fetchall()
        covers_added = 0
        targets_added = 0
        for mid, title, variant, cover_img, target_units, extra_raw in rows:
            t = (title or "").strip()
            if not t:
                continue
            hit = calibre_index.get(norm(t)) or calibre_index.get(norm(strip_parens(t)))
            if not hit:
                continue
            cover_path, folder_path, jp_chars, diff = hit
            did = []
            if not (cover_img or "").strip() and cover_path and os.path.exists(cover_path):
                with open(cover_path, "rb") as f:
                    if upload_cover_bytes(args.api_base, mid, f.read(), "image/jpeg"):
                        covers_added += 1
                        did.append("cover")
            if (target_units or 0) <= 0 and variant == "Book":
                char_count = jp_chars if jp_chars > 0 else count_epub_chars(folder_path)
                if char_count > 0:
                    try:
                        extra = json.loads(extra_raw or "{}")
                        if not isinstance(extra, dict):
                            extra = {}
                    except Exception:
                        extra = {}
                    extra.setdefault("Character count", f"{char_count:,}")
                    if jp_chars <= 0:
                        extra.setdefault("Character count source", "Calibre EPUB")
                    if diff is not None:
                        extra.setdefault("Calibre difficulty", f"{diff:.2f}")
                    mconn.execute(
                        "UPDATE shared.media SET target_units = ?, target_unit_type = 'chars', extra_data = ? WHERE id = ?",
                        (char_count, json.dumps(extra, ensure_ascii=False), mid),
                    )
                    mconn.commit()
                    targets_added += 1
                    did.append(f"{char_count:,} chars")
            if did:
                print(f"  [Calibre] #{mid} [{variant}] {t} ({', '.join(did)})")
        mconn.close()
        print(f"Calibre sync done: uploaded {covers_added} covers, set {targets_added} book character targets.")
        return

    # 1. Read schedule DB strictly READ-ONLY to build title -> source_id index
    sconn = sqlite3.connect(f"file:{SCHEDULE_DB}?mode=ro", uri=True)
    plex_by_title: dict[str, int] = {}
    komga_by_title: dict[str, tuple[str | None, str | None]] = {}
    abs_by_title: dict[str, str] = {}
    vndb_by_title: dict[str, str] = {}

    for title, meta_raw in sconn.execute("SELECT title, metadata FROM time_entries WHERE source = 'tautulli' ORDER BY id DESC"):
        try:
            meta = json.loads(meta_raw or "{}")
        except Exception:
            continue
        rk = meta.get("rating_key")
        if not rk:
            continue
        gp = (meta.get("grandparent_title") or "").strip()
        for key in (gp, (title or "").split(" - Episode ")[0].strip(), (title or "").strip()):
            kn = norm(key)
            if kn and kn not in plex_by_title:
                plex_by_title[kn] = int(rk)

    for title, meta_raw in sconn.execute("SELECT title, metadata FROM time_entries WHERE source = 'komga' ORDER BY id DESC"):
        try:
            meta = json.loads(meta_raw or "{}")
        except Exception:
            continue
        sid = meta.get("series_id")
        bid = meta.get("book_id")
        series_name = (title or "").split(" › ")[0].strip()
        for key in (series_name, (title or "").strip()):
            kn = norm(key)
            if kn and kn not in komga_by_title:
                komga_by_title[kn] = (sid, bid)

    for title, meta_raw in sconn.execute("SELECT title, metadata FROM time_entries WHERE source = 'abs' ORDER BY id DESC"):
        try:
            meta = json.loads(meta_raw or "{}")
        except Exception:
            continue
        lid = meta.get("libraryItemId")
        kn = norm(title or "")
        if kn and lid and kn not in abs_by_title:
            abs_by_title[kn] = lid

    for title, vid in sconn.execute("SELECT title, vndb_id FROM pc_vn_classification WHERE TRIM(COALESCE(vndb_id, '')) != ''"):
        kn = norm(title or "")
        if kn:
            vndb_by_title[kn] = vid

    sconn.close()
    print(f"Indexed schedule sources: Plex={len(plex_by_title)}, Komga={len(komga_by_title)}, ABS={len(abs_by_title)}, VNDB={len(vndb_by_title)}")

    # 2. Query MochiEater media needing covers or targets
    mconn = sqlite3.connect(f"{MOCHI_DATA}/kechimochi_user.db")
    mconn.execute("ATTACH DATABASE ? AS shared", (f"{MOCHI_DATA}/kechimochi_shared_media.db",))

    if args.recent_days > 0:
        rows = mconn.execute(
            """SELECT DISTINCT m.id, m.title, m.variant, m.cover_image, m.target_units
               FROM shared.media m
               JOIN main.activity_logs l ON l.media_id = m.id
               WHERE m.status != 'Archived'
                 AND l.date >= date('now', ?)
                 AND (TRIM(COALESCE(m.cover_image, '')) = '' OR (m.variant = 'Video' AND m.target_units = 0))
               ORDER BY m.id DESC""",
            (f"-{args.recent_days} days",),
        ).fetchall()
    else:
        rows = mconn.execute(
            """SELECT id, title, variant, cover_image, target_units
               FROM shared.media
               WHERE status != 'Archived'
                 AND (TRIM(COALESCE(cover_image, '')) = '' OR (variant = 'Video' AND target_units = 0))
               ORDER BY id DESC"""
        ).fetchall()

    print(f"Processing {len(rows)} MochiEater media items...")
    covers_added = 0
    targets_added = 0

    for mid, title, variant, cover_img, target_units in rows:
        t = (title or "").strip()
        if not t or t.startswith("(") or t.startswith("["):
            continue
        tn = norm(t)
        needs_cover = not (cover_img or "").strip()
        needs_target = (target_units or 0) <= 0
        matched_source = None

        # A. Plex (for Video)
        if variant == "Video" and tn in plex_by_title:
            res = call_schedule_fetcher({"kind": "plex", "rating_key": plex_by_title[tn]})
            if res.get("ok"):
                if needs_cover and res.get("image_b64"):
                    if upload_cover_bytes(args.api_base, mid, base64.b64decode(res["image_b64"]), res.get("content_type", "image/jpeg")):
                        covers_added += 1
                        needs_cover = False
                        matched_source = "Plex"
                if needs_target and (res.get("total_minutes") or 0) > 0:
                    mconn.execute(
                        "UPDATE shared.media SET target_units = ?, target_unit_type = 'minutes' WHERE id = ?",
                        (int(res["total_minutes"]), mid),
                    )
                    mconn.commit()
                    targets_added += 1
                    matched_source = matched_source or "Plex(runtime)"

        # B. Komga (for Manga)
        if variant == "Manga" and tn in komga_by_title and (needs_cover or needs_target):
            sid, bid = komga_by_title[tn]
            res = call_schedule_fetcher({"kind": "komga", "series_id": sid, "book_id": bid})
            if res.get("ok"):
                if needs_cover and res.get("image_b64"):
                    if upload_cover_bytes(args.api_base, mid, base64.b64decode(res["image_b64"]), res.get("content_type", "image/jpeg")):
                        covers_added += 1
                        needs_cover = False
                        matched_source = "Komga"
                if needs_target and (res.get("total_pages") or 0) > 0:
                    mconn.execute(
                        "UPDATE shared.media SET target_units = ?, target_unit_type = 'pages' WHERE id = ?",
                        (int(res["total_pages"]), mid),
                    )
                    mconn.commit()
                    targets_added += 1
                    matched_source = matched_source or "Komga(pages)"

        # C. Audiobookshelf (for Audio / Book)
        if tn in abs_by_title and needs_cover:
            res = call_schedule_fetcher({"kind": "abs", "item_id": abs_by_title[tn]})
            if res.get("ok") and res.get("image_b64"):
                if upload_cover_bytes(args.api_base, mid, base64.b64decode(res["image_b64"]), res.get("content_type", "image/jpeg")):
                    covers_added += 1
                    needs_cover = False
                    matched_source = "ABS"

        # D. VNDB (for VN & VN-Games)
        if needs_cover and variant in ("VN", "Game"):
            vid = vndb_by_title.get(tn)
            img_url, _ = lookup_vndb(t, vid)
            if img_url and download_cover_url(args.api_base, mid, img_url):
                covers_added += 1
                needs_cover = False
                matched_source = "VNDB"
            time.sleep(0.15)

        # E. Steam Store (for remaining Games)
        if needs_cover and variant == "Game":
            steam_url = lookup_steam(t)
            if steam_url and download_cover_url(args.api_base, mid, steam_url):
                covers_added += 1
                needs_cover = False
                matched_source = "Steam"
            time.sleep(0.15)

        if matched_source:
            print(f"  [{matched_source}] #{mid} [{variant}] {t}")

    mconn.close()
    print(f"Done: uploaded {covers_added} covers, set {targets_added} show/manga targets.")


if __name__ == "__main__":
    main()
