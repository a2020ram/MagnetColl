# -*- coding: utf-8 -*-
"""Local preview and catalog editor: site, photos, and magnet changes."""
import base64
import hashlib
import ipaddress
import json
import os
import re
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from PIL import Image

ROOT = Path(__file__).resolve().parent
PHOTOS = Path(r"X:\arslan_2020\Magnet_cloud_sync\Magnets_cloud")
COATS = Path(r"X:\CoA-media\coats")
THUMBS = Path(r"C:\pc-spool\magnetcoll\thumbs")
MAGNETS = ROOT / "data" / "magnets.json"
PLACES = ROOT / "data" / "places.json"
COAT_FILES = ROOT / "data" / "coat-files.json"
UPLOAD_CONFIG = ROOT / "data" / "upload.local.json"
PROGRESS = Path(r"C:\pc-spool\magnetcoll\meta\drive-progress.json")
FLUSH_EVERY = 50
FILE_MIME = {
    ".png": "image/png",
    ".gif": "image/gif",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
}
DIVISIONS = Path(r"C:\CoA-site\data\divisions.json")
COUNTRIES = Path(r"C:\CoA-site\data\countries.json")
SEARCH_INDEX = Path(r"C:\CoA-site\public\search-index.json")
COAT_SOURCES = Path(r"C:\CoA-site\data\coat-sources.jsonl")
CENTERS = Path(r"C:\pc-spool\magnetcoll\place-centers.json")
CRIMEA_LAT = 45.3
CRIMEA_LNG = 34.1
LOCK = threading.Lock()
REGION_CACHE = {}
COUNTRY_BOX = {}
NOMINATIM_LOCK = threading.Lock()
NOMINATIM_NEXT = 0.0
CRIMEA_BOX = (32.4, 44.3, 36.8, 46.3)
PLACE_TYPES = {"city", "town", "village", "hamlet", "administrative", "municipality", "suburb"}
COAT_INDEX = {"ready": False, "slug": {}, "city": {}, "division": {}, "division_wiki": {}, "wiki_by_path": {}}
COAT_TYPES = {
    ".png": "image/png",
    ".gif": "image/gif",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
}


def load_magnets():
    return json.loads(MAGNETS.read_text(encoding="utf-8"))


def save_magnets(items):
    MAGNETS.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def slug(name):
    text = (name or "").strip().casefold().replace("ё", "е")
    text = re.sub(r"[^\w]+", "-", text, flags=re.UNICODE).strip("-")
    return text or "magnet"


def unique_id(items, name):
    base = slug(name)
    taken = {item.get("id") for item in items}
    if base not in taken:
        return base
    number = 2
    while f"{base}-{number}" in taken:
        number += 1
    return f"{base}-{number}"


def safe_filename(name):
    name = Path(name or "photo.jpg").name
    name = re.sub(r"[^\w.\- ()]+", "_", name, flags=re.UNICODE).strip(" .")
    if not name or name.startswith("."):
        name = "photo.jpg"
    if "." not in name:
        name += ".jpg"
    return name


def unique_filename(name):
    candidate = safe_filename(name)
    stem = Path(candidate).stem
    suffix = Path(candidate).suffix
    number = 2
    while (PHOTOS / candidate).exists():
        candidate = f"{stem}-{number}{suffix}"
        number += 1
    return candidate


def titled_filename(title, suffix):
    suffix = (suffix or ".jpg").lower()
    if suffix not in FILE_MIME:
        suffix = ".jpg"
    base = safe_filename((title or "фото") + suffix)
    stem = Path(base).stem
    ext = Path(base).suffix or suffix
    number = 1
    while True:
        candidate = f"{stem}{ext}" if number == 1 else f"{stem} {number}{ext}"
        if not (PHOTOS / candidate).exists():
            return candidate
        number += 1


def store_photo(payload):
    raw_name = payload.get("name") or "photo.jpg"
    encoded = payload.get("base64") or ""
    if "," in encoded[:80]:
        encoded = encoded.split(",", 1)[1]
    data = base64.b64decode(encoded)
    if not data or len(data) > 15_000_000:
        raise ValueError("Фото пустое или больше 15 МБ")
    PHOTOS.mkdir(parents=True, exist_ok=True)
    filename = unique_filename(raw_name)
    (PHOTOS / filename).write_bytes(data)
    return filename


def public_http_url(raw):
    parsed = urlsplit((raw or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("Нужна ссылка http или https")
    if parsed.port not in (None, 80, 443):
        raise ValueError("Эта ссылка недоступна")
    host = parsed.hostname.strip(".").lower()
    if host in {"localhost"} or host.endswith(".local"):
        raise ValueError("Эта ссылка недоступна")
    drive = re.search(r"/file/d/([^/]+)", parsed.path or "")
    if host.endswith("drive.google.com") and drive:
        parsed = urlsplit("https://drive.google.com/uc?export=download&id=" + drive.group(1))
        host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        raise ValueError("Ссылка не открылась")
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if address.is_private or address.is_loopback or address.is_link_local or address.is_reserved or address.is_multicast or address.is_unspecified:
            raise ValueError("Эта ссылка недоступна")
    return urlsplit(parsed.geturl()).geturl()


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        public_http_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def image_suffix(kind, data):
    kind = (kind or "").split(";")[0].strip().lower()
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG"):
        return ".png"
    if data.startswith(b"GIF87a") or data.startswith(b"GIF89a"):
        return ".gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return ".webp"
    if kind == "image/jpeg":
        return ".jpg"
    if kind == "image/png":
        return ".png"
    if kind == "image/gif":
        return ".gif"
    if kind == "image/webp":
        return ".webp"
    return ""


def drive_file_id(raw):
    parsed = urlsplit((raw or "").strip())
    host = (parsed.hostname or "").lower()
    if "drive.google.com" not in host and "docs.google.com" not in host:
        return ""
    match = re.search(r"(?:/file/d/|[?&]id=)([A-Za-z0-9_-]{10,})", parsed.path + "?" + parsed.query)
    return match.group(1) if match else ""


def locate_drive_photo(file_id):
    config = load_upload_config()
    url = (config.get("uploadUrl") or "").strip()
    secret = (config.get("uploadSecret") or "").strip()
    if not url or not secret:
        raise ValueError("Сначала впишите адрес скрипта Google в data/upload.local.json.")
    payload = json.dumps({
        "secret": secret,
        "locate": True,
        "lookup": True,
        "kind": "photo",
        "id": file_id,
        "name": "link-" + file_id,
    }).encode("utf-8")
    request = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=60) as response:
            result = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, json.JSONDecodeError):
        raise ValueError("Скрипт Google не открылся")
    if result.get("error"):
        raise ValueError(str(result["error"]))
    if result.get("name") and result.get("id") == file_id:
        return {"id": file_id, "name": Path(result["name"]).name}
    return None


def matching_photo(data):
    size = len(data)
    digest = hashlib.sha1(data).digest()
    if not PHOTOS.is_dir():
        return ""
    for file in PHOTOS.iterdir():
        if not file.is_file():
            continue
        try:
            if file.stat().st_size != size:
                continue
            if hashlib.sha1(file.read_bytes()).digest() == digest:
                return file.name
        except OSError:
            continue
    return ""


def drive_bytes(file_id):
    url = "https://drive.google.com/uc?export=download&id=" + quote(file_id)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, headers={"User-Agent": "MagnetColl/1.0"})
    try:
        with opener.open(req, timeout=60) as res:
            kind = (res.headers.get("Content-Type") or "").lower()
            data = res.read(15_000_001)
    except Exception:
        return b""
    if "image/" not in kind or not data or len(data) > 15_000_000:
        return b""
    return data


def attach_drive_photo(magnet, file_id, file_name, same_as=""):
    file_id = (file_id or "").strip()
    file_name = Path(file_name or "").name
    if not file_id:
        return
    photos = magnet.setdefault("drivePhotos", [])
    if not isinstance(photos, list):
        photos = []
        magnet["drivePhotos"] = photos
    pair = next((item for item in photos if isinstance(item, dict) and item.get("id") == file_id), None)
    if pair is None:
        pair = {"name": file_name, "id": file_id}
        photos.append(pair)
    elif file_name:
        pair["name"] = file_name
    if same_as:
        pair["sameAs"] = same_as
        local = magnet.setdefault("localPhotos", [])
        if same_as not in local:
            local.append(same_as)
    if not (magnet.get("driveFileId") or "").strip():
        magnet["driveFileId"] = file_id


def reuse_photo(magnet, data, title, suffix):
    photos = magnet.setdefault("localPhotos", [])
    existing = matching_photo(data)
    if existing:
        if existing not in photos:
            photos.append(existing)
        filename = existing
        data_bytes = data
    else:
        filename = titled_filename(title, suffix)
        PHOTOS.mkdir(parents=True, exist_ok=True)
        (PHOTOS / filename).write_bytes(data)
        photos.append(filename)
        data_bytes = data
    # Phone / downloaded photo: upload to Drive now, then the card shows Drive thumbnails.
    try:
        file_id = upload_file("photo", filename)
        if not file_id:
            file_id = upload_file("photo", filename, data_bytes)
        if file_id:
            progress = load_progress()
            progress["photos"][filename] = file_id
            save_progress(progress)
            attach_drive_photo(magnet, file_id, filename, "")
    except ValueError:
        pass
    return filename


def fetch_image(raw_url):
    url = public_http_url(raw_url)
    opener = urllib.request.build_opener(PublicRedirect, urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, headers={"User-Agent": "MagnetColl/1.0"})
    try:
        with opener.open(req, timeout=30) as res:
            kind = res.headers.get("Content-Type") or ""
            data = res.read(15_000_001)
    except ValueError:
        raise
    except Exception:
        raise ValueError("Ссылка не открылась")
    if not data or len(data) > 15_000_000:
        raise ValueError("Фото пустое или больше 15 МБ")
    suffix = image_suffix(kind, data)
    if not suffix:
        raise ValueError("По ссылке нет картинки")
    return data, suffix


RU_EXTRA_REGIONS = ("Республика Крым", "Севастополь")


def regions_for(code):
    code = (code or "").upper()
    if code in REGION_CACHE:
        return REGION_CACHE[code]
    names = []
    seen = set()
    if DIVISIONS.is_file():
        divisions = json.loads(DIVISIONS.read_text(encoding="utf-8"))
        for item in divisions:
            if item.get("countryCode") != code or item.get("navLevel") != 1:
                continue
            title = item.get("name") or {}
            # GB (and similar) store English in both fields; ru sometimes has ugly codes like "Wales [Cymru GB-CYM]".
            if code == "GB":
                name = (title.get("en") or title.get("ru") or "").strip()
            else:
                name = (title.get("ru") or title.get("en") or "").strip()
            if not name or name in seen:
                continue
            seen.add(name)
            names.append(name)
    if code == "RU":
        for name in RU_EXTRA_REGIONS:
            if name not in seen:
                seen.add(name)
                names.append(name)
    names.sort(key=lambda value: value.casefold())
    REGION_CACHE[code] = names
    return names


def fold(value):
    return (value or "").strip().casefold()


def wiki_file(url):
    if not url:
        return ""
    pos = url.lower().find("file:")
    if pos < 0:
        return ""
    name = unquote(url[pos + 5:].split("?", 1)[0].split("#", 1)[0]).strip()
    if not name:
        return ""
    return "https://commons.wikimedia.org/wiki/Special:FilePath/" + quote(name) + "?width=480"


def ensure_coat_index():
    if COAT_INDEX["ready"]:
        return
    slug = {}
    if COUNTRIES.is_file():
        for item in json.loads(COUNTRIES.read_text(encoding="utf-8")):
            code = item.get("countryCode")
            if code and item.get("slug"):
                slug[code] = item["slug"]
    city = {}
    division = {}
    if SEARCH_INDEX.is_file():
        for item in json.loads(SEARCH_INDEX.read_text(encoding="utf-8")):
            kind = item.get("type")
            path = item.get("coatPath") or ""
            href = item.get("href") or ""
            if kind not in ("city", "division") or not path or not href.startswith("/country/"):
                continue
            parts = [part for part in href.split("/") if part]
            if len(parts) < 2:
                continue
            parent = item.get("parentLabel") or {}
            parents = {fold(parent.get("ru")), fold(parent.get("en"))} - {""}
            names = []
            title = item.get("name") or {}
            names.extend([title.get("ru"), title.get("en")])
            names.extend(item.get("aliases") or [])
            bucket = city if kind == "city" else division
            for name in names:
                key = (parts[1], fold(name))
                if key[1]:
                    bucket.setdefault(key, []).append({"path": path, "parents": parents})
    division_wiki = {}
    if DIVISIONS.is_file():
        for item in json.loads(DIVISIONS.read_text(encoding="utf-8")):
            if item.get("navLevel") != 1:
                continue
            code = item.get("countryCode") or ""
            source = ((item.get("coatOfArms") or {}).get("source")) or ""
            wiki = wiki_file(source)
            if not wiki:
                for coat in item.get("coats") or []:
                    wiki = wiki_file(coat.get("source") or "")
                    if not wiki and coat.get("commonsFile"):
                        wiki = wiki_file("File:" + coat["commonsFile"])
                    if wiki:
                        break
            if not wiki:
                continue
            title = item.get("name") or {}
            for name in (title.get("ru"), title.get("en")):
                key = (code, fold(name))
                if key[1]:
                    division_wiki.setdefault(key, wiki)
    wiki_by_path = {}
    if COAT_SOURCES.is_file():
        for line in COAT_SOURCES.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            rel = row.get("relPath") or ""
            source = row.get("sourceUrl") or ""
            if "commons.wikimedia.org" not in source and "upload.wikimedia.org" not in source:
                continue
            wiki = wiki_file(source) or wiki_file("File:" + (row.get("commonsFile") or ""))
            if rel.startswith("/media/coats/") and wiki:
                wiki_by_path[rel] = wiki
    COAT_INDEX.update(
        ready=True,
        slug=slug,
        city=city,
        division=division,
        division_wiki=division_wiki,
        wiki_by_path=wiki_by_path,
    )


def pick_coat(entries, region):
    if not entries:
        return ""
    wanted = fold(region)
    if wanted:
        for entry in entries:
            if wanted in entry["parents"]:
                return entry["path"]
    return entries[0]["path"]


def wiki_for_path(path):
    ensure_coat_index()
    found = COAT_INDEX["wiki_by_path"].get(path or "")
    if found:
        return found
    rel = path[len("/media/coats/"):] if (path or "").startswith("/media/coats/") else ""
    if not rel:
        return ""
    meta_path = COATS / (rel + ".meta.json")
    if not meta_path.is_file():
        return ""
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    source = meta.get("source") or ""
    if "commons.wikimedia.org" not in source and "upload.wikimedia.org" not in source:
        return ""
    return wiki_file(source) or wiki_file("File:" + (meta.get("file") or ""))


def specific_coat(country_code, region, city):
    ensure_coat_index()
    slug = COAT_INDEX["slug"].get(country_code, "")
    if not slug:
        return "", ""
    if city:
        path = pick_coat(COAT_INDEX["city"].get((slug, fold(city))), region)
        if path:
            return path, ""
    if region:
        path = pick_coat(COAT_INDEX["division"].get((slug, fold(region))), "")
        if path:
            return path, COAT_INDEX["division_wiki"].get((country_code, fold(region)), "")
    return "", ""


def center_key(code, region, city):
    return "|".join([(code or "").upper(), fold(region), fold(city)])


def country_point(code):
    if code == "CRIMEA":
        return {"lat": CRIMEA_LAT, "lng": CRIMEA_LNG, "label": "Крым"}
    places = json.loads(PLACES.read_text(encoding="utf-8"))
    place = next((item for item in places if item.get("countryCode") == code), None)
    if not place or place.get("lat") is None or place.get("lng") is None:
        return None
    return {"lat": place["lat"], "lng": place["lng"], "label": place.get("name") or code}


def nominatim(params):
    global NOMINATIM_NEXT
    query = urlencode(dict(params, format="jsonv2"))
    url = "https://nominatim.openstreetmap.org/search?" + query
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, headers={"User-Agent": "MagnetColl/1.0 (local catalog)"})
    with NOMINATIM_LOCK:
        wait = NOMINATIM_NEXT - time.time()
        if wait > 0:
            time.sleep(wait)
        try:
            with opener.open(req, timeout=25) as res:
                data = json.loads(res.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            raise ValueError("Карта не ответила")
        finally:
            NOMINATIM_NEXT = time.time() + 1.1
    return data if isinstance(data, list) else []


def place_box(raw):
    if not raw or len(raw) < 4:
        return None
    south, north, west, east = (float(raw[0]), float(raw[1]), float(raw[2]), float(raw[3]))
    return (west, south, east, north)


def box_text(box):
    west, south, east, north = box
    return f"{west},{north},{east},{south}"


def point_in_box(lat, lng, box, pad=0.6):
    west, south, east, north = box
    if west <= east:
        lng_ok = (west - pad) <= lng <= (east + pad)
    else:
        lng_ok = lng >= (west - pad) or lng <= (east + pad)
    return (south - pad) <= lat <= (north + pad) and lng_ok


def hit_point(hit):
    return {"lat": round(float(hit["lat"]), 5), "lng": round(float(hit["lon"]), 5)}


def country_box(code):
    if code == "CRIMEA":
        return CRIMEA_BOX
    if code in COUNTRY_BOX:
        return COUNTRY_BOX[code]
    places = json.loads(PLACES.read_text(encoding="utf-8"))
    place = next((item for item in places if item.get("countryCode") == code), None)
    if not place:
        return None
    hits = nominatim({
        "q": place.get("nameEn") or place.get("name") or code,
        "countrycodes": code.lower(),
        "featuretype": "country",
        "limit": "1",
    })
    box = place_box(hits[0].get("boundingbox")) if hits else None
    if box:
        COUNTRY_BOX[code] = box
    return box


def pick_hit(hits, box):
    ranked = []
    for hit in hits:
        try:
            point = hit_point(hit)
        except (TypeError, ValueError, KeyError):
            continue
        if box and not point_in_box(point["lat"], point["lng"], box):
            continue
        kind = (hit.get("type") or "").lower()
        ranked.append((0 if kind in PLACE_TYPES else 1, point))
    if not ranked:
        return None
    ranked.sort(key=lambda item: item[0])
    return ranked[0][1]


def find_region(code, region):
    params = {"q": region, "limit": "5", "accept-language": "ru"}
    if code == "CRIMEA":
        params["viewbox"] = box_text(CRIMEA_BOX)
        params["bounded"] = "1"
    else:
        params["countrycodes"] = code.lower()
        params["featuretype"] = "state"
    hits = nominatim(params)
    if not hits and code != "CRIMEA":
        params.pop("featuretype", None)
        hits = nominatim(params)
    for hit in hits:
        try:
            point = hit_point(hit)
        except (TypeError, ValueError, KeyError):
            continue
        box = place_box(hit.get("boundingbox"))
        if box:
            return point, box
    return None, None


def find_city(code, city, box):
    params = {
        "q": city,
        "limit": "5",
        "accept-language": "ru",
        "featuretype": "settlement",
    }
    if code != "CRIMEA":
        params["countrycodes"] = code.lower()
    if box:
        params["viewbox"] = box_text(box)
        params["bounded"] = "1"
    hits = nominatim(params)
    found = pick_hit(hits, box)
    if found:
        return found
    params.pop("featuretype", None)
    return pick_hit(nominatim(params), box)


def cached_center(code, region, city):
    if not CENTERS.is_file():
        return None
    saved = json.loads(CENTERS.read_text(encoding="utf-8")).get(center_key(code, region, city))
    if not saved:
        return None
    lat = number_or_none(saved.get("lat"))
    lng = number_or_none(saved.get("lng"))
    if lat is None or lng is None:
        return None
    return {"lat": lat, "lng": lng}


def lookup_center(code, region, city):
    code = (code or "").strip().upper()
    region = (region or "").strip()
    city = (city or "").strip()
    if not (city or region):
        if not code:
            return None
        return country_point(code)
    if not code:
        raise ValueError("Сначала выберите страну")
    region_point = None
    area = None
    if region:
        region_point, area = find_region(code, region)
        if not city:
            if region_point is None:
                raise ValueError("Регион в этой стране не нашёлся")
            return remember_center({
                "countryCode": code,
                "region": region,
                "city": "",
                "lat": region_point["lat"],
                "lng": region_point["lng"],
            })
        if area is None:
            area = country_box(code)
    else:
        area = country_box(code)
    cached = cached_center(code, region, city)
    if cached and area and point_in_box(cached["lat"], cached["lng"], area):
        return cached
    point = find_city(code, city, area)
    if point is None:
        if region and region_point:
            raise ValueError("Город в этой области не нашёлся")
        raise ValueError("Город в этой стране не нашёлся")
    return remember_center({
        "countryCode": code,
        "region": region,
        "city": city,
        "lat": point["lat"],
        "lng": point["lng"],
    })


def remember_center(data):
    code = (data.get("countryCode") or "").strip().upper()
    region = (data.get("region") or "").strip()
    city = (data.get("city") or "").strip()
    lat = number_or_none(data.get("lat"))
    lng = number_or_none(data.get("lng"))
    if lat is None or lng is None or not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise ValueError("Неверные координаты")
    if not (city or region):
        point = country_point(code)
        if point is None:
            raise ValueError("Страна без центра")
        return point
    point = {"lat": round(lat, 5), "lng": round(lng, 5)}
    with LOCK:
        cached = json.loads(CENTERS.read_text(encoding="utf-8")) if CENTERS.is_file() else {}
        cached[center_key(code, region, city)] = point
        CENTERS.parent.mkdir(parents=True, exist_ok=True)
        CENTERS.write_text(json.dumps(cached, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return point


def apply_place(magnet, country_code, region, city, previous_code):
    places = json.loads(PLACES.read_text(encoding="utf-8"))
    region = (region or "").strip()
    city = (city or "").strip()
    # Old editor value: keep saving as Russia + Crimea/Sevastopol subject.
    if country_code == "CRIMEA":
        country_code = "RU"
        city_fold = fold(city)
        if city_fold == "севастополь" or fold(region) == "севастополь":
            region = "Севастополь"
            city = city or "Севастополь"
        else:
            region = region or "Республика Крым"
    place = next((item for item in places if item.get("countryCode") == country_code), None)
    magnet["crimea"] = False
    magnet["region"] = region
    magnet["city"] = city
    if not place:
        magnet["continent"] = ""
        magnet["country"] = ""
        magnet["countryCode"] = ""
        if previous_code:
            magnet["coaPath"] = ""
            magnet["coaWiki"] = ""
        return
    magnet["continent"] = place.get("continent") or ""
    magnet["country"] = place.get("name") or ""
    magnet["countryCode"] = place.get("countryCode") or ""
    if not (region or city):
        magnet["coaPath"] = place.get("coaPath") or ""
        magnet["coaWiki"] = place.get("coaWiki") or ""
        return
    path, _wiki = specific_coat(country_code, region, city)
    if path:
        magnet["coaPath"] = path
    elif country_code != previous_code:
        magnet["coaPath"] = ""


def source_host_label(url):
    try:
        host = (urlsplit(url).hostname or "").lower()
    except Exception:
        return ""
    if not host:
        return ""
    if "wikipedia.org" in host or "wikimedia.org" in host:
        return "Викисклад"
    if host.endswith("geraldika.ru"):
        return "Геральдика"
    if host.endswith("heraldicum.ru"):
        return "Геральдикум"
    short = host[4:] if host.startswith("www.") else host
    name = short.split(".")[0]
    return name[:1].upper() + name[1:] if name else ""


def fetch_page_title(url):
    text = (url or "").strip()
    if not text.startswith(("http://", "https://")):
        raise ValueError("Нужна ссылка http(s)")
    request = urllib.request.Request(
        text,
        headers={
            "User-Agent": "MagnetColl/1.0 (local catalog; source title)",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=12) as response:
            raw = response.read(200_000)
            charset = "utf-8"
            ctype = response.headers.get_content_charset()
            if ctype:
                charset = ctype
    except urllib.error.HTTPError as error:
        raise ValueError("Страница не открылась: " + str(error.code)) from error
    except urllib.error.URLError as error:
        raise ValueError("Страница не открылась: " + str(error.reason)) from error
    html = raw.decode(charset, "replace")
    match = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    if not match:
        return ""
    title = re.sub(r"\s+", " ", match.group(1)).strip()
    title = re.sub(r"<[^>]+>", "", title)
    return title


def suggest_source_label(url, title=""):
    known = source_host_label(url)
    if known in ("Викисклад", "Геральдика", "Геральдикум"):
        return known
    raw = re.sub(r"\s+", " ", (title or "")).strip()
    if not raw:
        return known or "Источник"
    short = re.split(r"\s+[|\u2013\u2014\-]\s+", raw, maxsplit=1)[0].strip()
    short = re.sub(r"\s*[·•].*$", "", short).strip()
    if len(short) > 40:
        short = short[:37].rstrip() + "…"
    return short or known or "Источник"


def blank_magnet(name):
    return {
        "id": "",
        "name": name,
        "status": "owned",
        "addedAt": datetime.now(timezone.utc).date().isoformat(),
        "lat": None,
        "lng": None,
        "driveFileId": "",
        "resourceKey": "",
        "localPhotos": [],
        "continent": "",
        "country": "",
        "region": "",
        "city": "",
        "coaImageUrl": "",
        "notes": "",
        "crimea": False,
        "countryCode": "",
        "coaPath": "",
        "coaWiki": "",
        "coaSource": "",
        "coaSourceLabel": "",
    }


def number_or_none(value):
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number:
        return None
    return number


def save_card(data):
    if (data.get("region") or "").strip() or (data.get("city") or "").strip():
        ensure_coat_index()
    linked = []
    linked_drive = []
    for raw_url in data.get("photoUrls") or []:
        text = str(raw_url or "").strip()
        if not text:
            continue
        file_id = drive_file_id(text)
        if file_id:
            found = locate_drive_photo(file_id)
            if not found:
                raise ValueError("Этого файла нет в папке Magnets cloud")
            # Drive link = reference only. Do not download, hash, or pair with local files.
            linked_drive.append(found)
            continue
        linked.append(fetch_image(text))
    with LOCK:
        items = load_magnets()
        incoming_id = (data.get("id") or "").strip()
        current = next((item for item in items if item.get("id") == incoming_id), None) if incoming_id else None
        name = (data.get("name") or "").strip()
        if not name:
            raise ValueError("Нужно название")
        if current is None:
            current = blank_magnet(name)
            current["id"] = unique_id(items, name)
            items.append(current)
        previous = (current.get("countryCode") or "") or ("CRIMEA" if current.get("crimea") else "")
        current["name"] = name
        current["status"] = "missing" if data.get("status") == "missing" else "owned"
        current["notes"] = (data.get("notes") or "").strip()
        current["lat"] = number_or_none(data.get("lat"))
        current["lng"] = number_or_none(data.get("lng"))
        previous_wiki = (current.get("coaWiki") or "").strip()
        typed_coat = (data.get("coaWiki") or "").strip() if "coaWiki" in data else None
        apply_place(current, (data.get("countryCode") or "").strip(), data.get("region"), data.get("city"), previous)
        if typed_coat is not None and (typed_coat or incoming_id):
            current["coaWiki"] = typed_coat
        if "coaSource" in data:
            current["coaSource"] = (data.get("coaSource") or "").strip()
        elif typed_coat is not None and typed_coat != previous_wiki:
            current["coaSource"] = ""
        if "coaSourceLabel" in data:
            current["coaSourceLabel"] = (data.get("coaSourceLabel") or "").strip()
        elif typed_coat is not None and typed_coat != previous_wiki:
            current["coaSourceLabel"] = ""
        for payload in data.get("photos") or []:
            encoded = payload.get("base64") or ""
            if "," in encoded[:80]:
                encoded = encoded.split(",", 1)[1]
            data_bytes = base64.b64decode(encoded)
            if not data_bytes or len(data_bytes) > 15_000_000:
                raise ValueError("Фото пустое или больше 15 МБ")
            suffix = Path((payload.get("name") or "photo.jpg")).suffix
            reuse_photo(current, data_bytes, current.get("name"), suffix)
        for found in linked_drive:
            attach_drive_photo(current, found["id"], found["name"], "")
        for data_bytes, suffix in linked:
            reuse_photo(current, data_bytes, current.get("name"), suffix)
        save_magnets(items)
        return current


def photo_name(filename):
    filename = Path(filename or "").name
    if not filename or filename.startswith(".") or "/" in filename or "\\" in filename:
        raise ValueError("Неверное имя фото")
    return filename


def unlink_photo(magnet_id, filename, drive_id):
    filename = (filename or "").strip()
    drive_id = (drive_id or "").strip()
    if filename:
        filename = photo_name(filename)
    if not filename and not drive_id:
        raise ValueError("Не указано фото")
    with LOCK:
        items = load_magnets()
        current = next((item for item in items if item.get("id") == magnet_id), None)
        if current is None:
            raise ValueError("Карточка не найдена")
        if filename:
            current["localPhotos"] = [name for name in current.get("localPhotos") or [] if name != filename]
        photos = []
        for pair in current.get("drivePhotos") or []:
            if not isinstance(pair, dict):
                continue
            if drive_id and pair.get("id") == drive_id:
                continue
            if filename and pair.get("sameAs") == filename:
                continue
            photos.append(pair)
        current["drivePhotos"] = photos
        remaining = [pair.get("id") for pair in photos if pair.get("id")]
        if current.get("driveFileId") not in remaining:
            current["driveFileId"] = remaining[0] if remaining else ""
        save_magnets(items)
        return current


def delete_photo(magnet_id, filename):
    filename = photo_name(filename)
    with LOCK:
        items = load_magnets()
        current = next((item for item in items if item.get("id") == magnet_id), None)
        if current is None:
            raise ValueError("Карточка не найдена")
        photos = [name for name in current.get("localPhotos") or [] if name != filename]
        current["localPhotos"] = photos
        used = any(filename in (item.get("localPhotos") or []) for item in items)
        save_magnets(items)
    if not used:
        file = PHOTOS / filename
        if file.is_file():
            file.unlink()
    return current


def delete_magnet(magnet_id):
    with LOCK:
        items = load_magnets()
        current = next((item for item in items if item.get("id") == magnet_id), None)
        if current is None:
            raise ValueError("Карточка не найдена")
        filenames = list(current.get("localPhotos") or [])
        items = [item for item in items if item.get("id") != magnet_id]
        still = {name for item in items for name in (item.get("localPhotos") or [])}
        save_magnets(items)
    for filename in filenames:
        if filename in still:
            continue
        file = PHOTOS / filename
        if file.is_file():
            file.unlink()
    return {"ok": True}


def load_upload_config():
    if not UPLOAD_CONFIG.is_file():
        return {}
    return json.loads(UPLOAD_CONFIG.read_text(encoding="utf-8"))


def load_progress():
    if not PROGRESS.is_file():
        return {"photos": {}, "coats": {}, "skip": [], "since_flush": 0}
    data = json.loads(PROGRESS.read_text(encoding="utf-8"))
    data.setdefault("photos", {})
    data.setdefault("coats", {})
    data.setdefault("skip", [])
    data.setdefault("since_flush", 0)
    return data


def save_progress(data):
    PROGRESS.parent.mkdir(parents=True, exist_ok=True)
    PROGRESS.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def coat_disk_file(coa_path):
    rel = (coa_path or "").replace("\\", "/")
    if "/media/coats/" in rel:
        rel = rel.split("/media/coats/", 1)[1]
    rel = rel.lstrip("/")
    if not rel or ".." in rel.split("/"):
        return None, ""
    file = (COATS / rel).resolve()
    if not str(file).startswith(str(COATS.resolve())) or not file.is_file():
        return None, rel
    return file, rel


def collect_jobs(items, places, progress):
    jobs = []
    photos = progress["photos"]
    skip = set(progress["skip"])
    seen = set()
    for item in items:
        names = []
        for raw in item.get("localPhotos") or []:
            name = Path(str(raw)).name
            if name and name not in names:
                names.append(name)
        known = {}
        for pair in item.get("drivePhotos") or []:
            if pair.get("name") and pair.get("id"):
                known[pair["name"]] = pair["id"]
                photos.setdefault(pair["name"], pair["id"])
        file_id = (item.get("driveFileId") or "").strip()
        if len(names) == 1 and file_id and "/" not in file_id and "?" not in file_id and names[0] not in known:
            known[names[0]] = file_id
            photos.setdefault(names[0], file_id)
        # New editor cards (addedAt) always sync. Old cards sync only if they already live on Drive —
        # so a second local photo on СССР/Пенза is uploaded, but pure local-only legacy stays local.
        fresh = bool((item.get("addedAt") or "").strip())
        on_drive = bool(file_id) or bool(known)
        if not fresh and not on_drive:
            continue
        for name in names:
            key = "photo:" + name
            if name in known or name in photos or key in skip or key in seen:
                continue
            if not (PHOTOS / name).is_file():
                progress["skip"].append(key)
                skip.add(key)
                continue
            seen.add(key)
            jobs.append({"kind": "photo", "name": name})
    return jobs


def upload_file(kind, drive_name, data_bytes=None):
    config = load_upload_config()
    url = (config.get("uploadUrl") or "").strip()
    secret = (config.get("uploadSecret") or "").strip()
    if not url or not secret:
        raise ValueError("Сначала впишите адрес скрипта Google в data/upload.local.json.")
    payload_data = {"secret": secret, "kind": kind, "name": drive_name}
    if data_bytes is None:
        payload_data["lookup"] = True
    else:
        payload_data["mime"] = FILE_MIME.get(Path(drive_name).suffix.lower(), "application/octet-stream")
        payload_data["base64"] = base64.b64encode(data_bytes).decode("ascii")
    payload = json.dumps(payload_data).encode("utf-8")
    request = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=180) as response:
            body = response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")[:300]
        raise ValueError("Диск ответил ошибкой: " + detail) from error
    except urllib.error.URLError as error:
        raise ValueError("Скрипт Google не открылся: " + str(error.reason)) from error
    try:
        result = json.loads(body)
    except json.JSONDecodeError as error:
        raise ValueError("Скрипт Google вернул страницу вместо ответа. Проверьте адрес, он должен кончаться на /exec, и доступ «Все».") from error
    if result.get("error"):
        raise ValueError(str(result["error"]))
    if result.get("missing"):
        return ""
    if not result.get("id"):
        raise ValueError("Диск не вернул ссылку на файл")
    return result["id"]


def flush_catalog(progress):
    with LOCK:
        items = load_magnets()
        photos = progress.get("photos") or {}
        for item in items:
            names = []
            for raw in item.get("localPhotos") or []:
                name = Path(str(raw)).name
                if name and name not in names:
                    names.append(name)
            by_name = {}
            for pair in item.get("drivePhotos") or []:
                name = (pair.get("name") or "").strip()
                file_id = (pair.get("id") or "").strip()
                if name and file_id:
                    by_name[name] = dict(pair)
            file_id = (item.get("driveFileId") or "").strip()
            if len(names) == 1 and file_id and names[0] not in by_name:
                entry = {"name": names[0], "id": file_id}
                if (item.get("resourceKey") or "").strip():
                    entry["resourceKey"] = item["resourceKey"]
                by_name[names[0]] = entry
            for name in names:
                file_id = (photos.get(name) or "").strip()
                if not file_id:
                    continue
                prev = by_name.get(name) or {}
                entry = {"name": name, "id": file_id}
                if prev.get("resourceKey") and prev.get("id") == file_id:
                    entry["resourceKey"] = prev["resourceKey"]
                elif (item.get("resourceKey") or "").strip() and item.get("driveFileId") == file_id:
                    entry["resourceKey"] = item["resourceKey"]
                by_name[name] = entry
            if not by_name:
                continue
            ordered = []
            seen = set()
            for name in names:
                if name in by_name and name not in seen:
                    ordered.append(by_name[name])
                    seen.add(name)
            for name, pair in by_name.items():
                if name not in seen:
                    ordered.append(pair)
                    seen.add(name)
            item["drivePhotos"] = ordered
            if not (item.get("driveFileId") or "").strip():
                item["driveFileId"] = ordered[0]["id"]
        save_magnets(items)
        COAT_FILES.write_text(json.dumps(progress.get("coats") or {}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    progress["since_flush"] = 0


def publish_plan():
    config = load_upload_config()
    if not (config.get("uploadUrl") or "").strip() or not (config.get("uploadSecret") or "").strip():
        raise ValueError("Сначала впишите адрес скрипта Google в data/upload.local.json.")
    progress = load_progress()
    items = load_magnets()
    places = json.loads(PLACES.read_text(encoding="utf-8"))
    jobs = collect_jobs(items, places, progress)
    save_progress(progress)
    return {"ok": True, "left": len(jobs), "message": "Осталось отправить на Диск: " + str(len(jobs))}


def publish_step():
    config = load_upload_config()
    if not (config.get("uploadUrl") or "").strip() or not (config.get("uploadSecret") or "").strip():
        raise ValueError("Сначала впишите адрес скрипта Google в data/upload.local.json.")
    progress = load_progress()
    items = load_magnets()
    places = json.loads(PLACES.read_text(encoding="utf-8"))
    jobs = collect_jobs(items, places, progress)
    if not jobs:
        flush_catalog(progress)
        save_progress(progress)
        return {"done": True, "message": "На Диске всё, что нужно."}
    job = jobs[0]
    if job["kind"] == "photo":
        file_id = upload_file("photo", job["name"])
        label = "Фото уже в папке"
        if not file_id:
            file_id = upload_file("photo", job["name"], (PHOTOS / job["name"]).read_bytes())
            label = "Новое фото"
        progress["photos"][job["name"]] = file_id
        shown = job["name"]
    else:
        file, rel = coat_disk_file(job["name"])
        drive_name = rel.replace("/", "__")
        file_id = upload_file("coat", drive_name)
        label = "Герб уже в папке"
        if not file_id:
            file_id = upload_file("coat", drive_name, file.read_bytes())
            label = "Герб"
        progress["coats"][job["name"]] = file_id
        shown = rel
    progress["since_flush"] = int(progress.get("since_flush") or 0) + 1
    save_progress(progress)
    if progress["since_flush"] >= FLUSH_EVERY:
        flush_catalog(progress)
        save_progress(progress)
    left = len(jobs) - 1
    return {"done": False, "message": label + ": " + shown + " · осталось " + str(left)}


def git_env():
    env = os.environ.copy()
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
        env.pop(key, None)
    return env


def publish_git():
    progress = load_progress()
    if progress.get("photos") or progress.get("coats"):
        flush_catalog(progress)
        save_progress(progress)
    if not (ROOT / ".git").exists():
        return "Каталог записан на компьютере. Репозиторий Git ещё не создан, на GitHub ничего не ушло."
    git = [
        "git",
        "-c", "safe.directory=H:/E/Arslan/AI_Cursor_projs/MagnetColl",
        "-c", "http.proxy=",
        "-c", "https.proxy=",
        "-C", str(ROOT),
    ]
    env = git_env()
    paths = [
        "data/magnets.json",
        "data/places.json",
        "data/coat-files.json",
        "js/app.js",
    ]
    subprocess.run(git + ["add", "--"] + paths, check=True, env=env)
    status = subprocess.run(git + ["status", "--porcelain", "--"] + paths, capture_output=True, text=True, check=True, env=env)
    if status.stdout.strip():
        subprocess.run(
            git + ["commit", "-m", "Обновить каталог и страницу магнитов"],
            check=True,
            env=env,
        )
    push = subprocess.run(git + ["push"], capture_output=True, text=True, env=env)
    if push.returncode != 0:
        detail = (push.stderr or push.stdout or "").strip()
        return "Изменения записаны в Git. Отправка не прошла: " + detail
    return "Каталог отправлен на GitHub."


def lan_addresses():
    found = []
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        infos = []
    for info in infos:
        ip = info[4][0]
        if ip.startswith("127.") or ip.startswith("169.254.") or ip in found:
            continue
        found.append(ip)
    home = [ip for ip in found if ip.startswith("192.168.")]
    return home or found


def lan_url():
    addresses = lan_addresses()
    ip = addresses[0] if addresses else "127.0.0.1"
    return f"http://{ip}:8765/"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        parts = urlsplit(self.path)
        path = unquote(parts.path)
        if path == "/api/publish/plan":
            try:
                self.send_json(200, publish_plan())
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            return
        if path == "/api/info":
            self.send_json(200, {"lan": lan_url()})
            return
        if path == "/api/center":
            query = parse_qs(parts.query)
            try:
                point = lookup_center(
                    (query.get("code") or [""])[0],
                    (query.get("region") or [""])[0],
                    (query.get("city") or [""])[0],
                )
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
                return
            if point is None:
                self.send_json(404, {"error": "Для этой страны центр не задан"})
            else:
                self.send_json(200, point)
            return
        if path == "/api/regions":
            code = (parse_qs(parts.query).get("code") or [""])[0]
            self.send_json(200, {"regions": regions_for(code)})
            return
        if path == "/api/source-title":
            url = (parse_qs(parts.query).get("url") or [""])[0]
            try:
                title = fetch_page_title(url)
                self.send_json(200, {
                    "title": title,
                    "label": suggest_source_label(url, title),
                })
            except ValueError as error:
                self.send_json(400, {
                    "error": str(error),
                    "label": suggest_source_label(url, ""),
                })
            return
        if path.startswith("/photos/"):
            name = path[len("/photos/"):]
            if not name or "/" in name or "\\" in name or name.startswith("."):
                self.send_error(404)
                return
            file = PHOTOS / name
            if not file.is_file():
                self.send_error(404)
                return
            width = 0
            raw_w = (parse_qs(parts.query).get("w") or [""])[0]
            if raw_w.isdigit():
                width = min(int(raw_w), 800)
            data = thumb_bytes(file, width) if width else file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            self.wfile.write(data)
            return
        if path.startswith("/coats/"):
            rel = path[len("/coats/"):]
            if not rel or ".." in rel.split("/"):
                self.send_error(404)
                return
            file = (COATS / rel).resolve()
            if not str(file).startswith(str(COATS.resolve())) or not file.is_file():
                self.send_error(404)
                return
            data = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", COAT_TYPES.get(file.suffix.lower(), "application/octet-stream"))
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def end_headers(self):
        path = urlsplit(self.path).path
        if path == "/" or path.endswith((".html", ".js", ".css")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_POST(self):
        path = unquote(urlsplit(self.path).path)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            data = json.loads(raw.decode("utf-8") or "{}")
            if path == "/api/save":
                saved = save_card(data)
                self.send_json(200, saved)
            elif path == "/api/photo/delete":
                saved = delete_photo(data.get("id") or "", data.get("name") or "")
                self.send_json(200, saved)
            elif path == "/api/photo/unlink":
                saved = unlink_photo(data.get("id") or "", data.get("name") or "", data.get("driveId") or "")
                self.send_json(200, saved)
            elif path == "/api/delete":
                self.send_json(200, delete_magnet(data.get("id") or ""))
            elif path == "/api/center":
                self.send_json(200, remember_center(data))
            elif path == "/api/publish/step":
                self.send_json(200, publish_step())
            elif path == "/api/publish":
                self.send_json(200, {"message": publish_git()})
            else:
                self.send_json(404, {"error": "Нет такого действия"})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except Exception as error:
            self.send_json(500, {"error": str(error)})

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


def thumb_bytes(file, width):
    stamp = file.stat().st_mtime_ns
    key = hashlib.sha1(f"{file.name}|{stamp}|{width}".encode("utf-8")).hexdigest()
    dest = THUMBS / (key + ".jpg")
    if dest.is_file():
        return dest.read_bytes()
    image = Image.open(file)
    image = image.convert("RGB")
    image.thumbnail((width, width))
    THUMBS.mkdir(parents=True, exist_ok=True)
    image.save(dest, "JPEG", quality=72)
    return dest.read_bytes()


if __name__ == "__main__":
    try:
        print("http://127.0.0.1:8765/")
        print("С телефона в этой сети: " + lan_url())
        ThreadingHTTPServer(("0.0.0.0", 8765), Handler).serve_forever()
    except OSError:
        print("Порт 8765 занят. Закройте предыдущее окно запуска.")
        raise SystemExit(1)
