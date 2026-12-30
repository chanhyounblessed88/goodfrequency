#!/usr/bin/env python3
"""Build the minimal 4-file flat HTTPS + Offline PWA package into dist/."""

from __future__ import annotations

import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import zlib

ROOT = Path(__file__).resolve().parent
DIST_DIR = ROOT / "dist"
OUTPUT_HTML = DIST_DIR / "index.html"
OUTPUT_MANIFEST = DIST_DIR / "manifest.webmanifest"
OUTPUT_SW = DIST_DIR / "sw.js"
ICON_FILENAME = "icon-512.png"

MINIMAL_PRECACHE_URLS = [
    "./index.html",
    "./manifest.webmanifest",
    f"./{ICON_FILENAME}",
]


def _clamp01(value: float) -> float:
    return 0.0 if value < 0.0 else (1.0 if value > 1.0 else value)


def _dist_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    abx = bx - ax
    aby = by - ay
    ab_len_sq = abx * abx + aby * aby
    if ab_len_sq <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = _clamp01(((px - ax) * abx + (py - ay) * aby) / ab_len_sq)
    proj_x = ax + t * abx
    proj_y = ay + t * aby
    return math.hypot(px - proj_x, py - proj_y)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _blend_over_opaque(
    dst_r: float,
    dst_g: float,
    dst_b: float,
    src_r: float,
    src_g: float,
    src_b: float,
    src_a: float,
) -> tuple[float, float, float]:
    inv_a = 1.0 - src_a
    return (
        src_r * src_a + dst_r * inv_a,
        src_g * src_a + dst_g * inv_a,
        src_b * src_a + dst_b * inv_a,
    )


def generate_pwa_icon_png(size: int = 512) -> bytes:
    """Render a crisp lossless 24-bit RGB PNG icon using only Python stdlib."""
    cx = size * 0.5
    cy = size * 0.5
    scale = size / 64.0

    # Tuning fork SDF geometry centered at (cx, cy) from 64x64 viewBox center (32, 32)
    prong_left_x = cx + (25.0 - 32.0) * scale
    prong_right_x = cx + (39.0 - 32.0) * scale
    prong_top_y = cy + (14.5 - 32.0) * scale
    u_center_y = cy + (29.0 - 32.0) * scale
    u_radius = 7.0 * scale
    stem_top_y = cy + (36.0 - 32.0) * scale
    stem_bot_y = cy + (49.5 - 32.0) * scale
    knob_r = 2.4 * scale
    stroke_half = 1.9 * scale

    ring_r = 22.0 * scale
    ring_half = 0.95 * scale

    rows = bytearray()
    for y in range(size):
        rows.append(0)  # PNG filter type 0 (None)
        py = y + 0.5
        for x in range(size):
            px = x + 0.5
            dx = px - cx
            dy = py - cy
            center_dist = math.hypot(dx, dy)

            # Deep navy background with subtle center radial lift (opaque for iOS home screen)
            glow = math.exp(-((center_dist / (size * 0.44)) ** 2))
            r = 9.0 + 14.0 * glow
            g = 13.0 + 21.0 * glow
            b = 22.0 + 34.0 * glow

            # Soft teal ambient aura inside the ring
            if center_dist < ring_r + 4.0 * scale:
                inner_cov = _clamp01((ring_r - center_dist) / 1.4 + 0.5)
                if inner_cov > 0.0:
                    r, g, b = _blend_over_opaque(r, g, b, 95.0, 209.0, 197.0, 0.13 * inner_cov)

            # Resonance ring stroke
            ring_dist = abs(center_dist - ring_r)
            ring_cov = _clamp01((ring_half - ring_dist) + 0.65)
            if ring_cov > 0.0:
                r, g, b = _blend_over_opaque(r, g, b, 95.0, 209.0, 197.0, 0.48 * ring_cov)

            # Tuning fork strokes
            d_left = _dist_segment(px, py, prong_left_x, prong_top_y, prong_left_x, u_center_y)
            d_right = _dist_segment(px, py, prong_right_x, prong_top_y, prong_right_x, u_center_y)
            d_stem = _dist_segment(px, py, cx, stem_top_y, cx, stem_bot_y)
            if py >= u_center_y:
                d_u = abs(math.hypot(px - cx, py - u_center_y) - u_radius)
            else:
                d_u = min(
                    math.hypot(px - prong_left_x, py - u_center_y),
                    math.hypot(px - prong_right_x, py - u_center_y),
                )
            d_fork = min(d_left, d_right, d_stem, d_u)
            d_knob = math.hypot(px - cx, py - stem_bot_y) - knob_r

            # Subtle cyan glow behind tuning fork
            if d_fork < stroke_half + 4.0 * scale:
                halo = _clamp01(1.0 - (max(0.0, d_fork - stroke_half) / (4.0 * scale)))
                r, g, b = _blend_over_opaque(r, g, b, 95.0, 209.0, 197.0, 0.16 * halo * halo)

            fork_cov = max(
                _clamp01((stroke_half - d_fork) + 0.65),
                _clamp01(0.65 - d_knob),
            )
            if fork_cov > 0.0:
                r, g, b = _blend_over_opaque(r, g, b, 127.0, 229.0, 218.0, fork_cov)

            rows.extend((
                int(round(min(255.0, max(0.0, r)))),
                int(round(min(255.0, max(0.0, g)))),
                int(round(min(255.0, max(0.0, b)))),
            ))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _assert_balanced_js(code: str, label: str) -> None:
    """Verify balanced {}, (), [] delimiters outside JS strings and comments."""
    pairs = {"{": "}", "(": ")", "[": "]"}
    closers = set(pairs.values())
    stack: list[str] = []
    i = 0
    n = len(code)
    in_str: str | None = None
    while i < n:
        ch = code[i]
        if in_str:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch in ("'", '"'):
            in_str = ch
            i += 1
            continue
        if ch == "/" and i + 1 < n and code[i + 1] == "/":
            i += 2
            while i < n and code[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and code[i + 1] == "*":
            i += 2
            while i + 1 < n and not (code[i] == "*" and code[i + 1] == "/"):
                i += 1
            i += 2
            continue
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in closers:
            if not stack or stack.pop() != ch:
                raise ValueError(f"Unbalanced JS delimiter {ch!r} in {label}.")
        i += 1
    if in_str:
        raise ValueError(f"Unterminated string literal ({in_str}) in {label}.")
    if stack:
        raise ValueError(f"Unclosed JS delimiters in {label}: {stack!r}")


def minify_js(text: str, label: str) -> str:
    """Safely strip JS comments and blank/indent whitespace while preserving statement newlines."""
    src = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    i = 0
    n = len(src)
    in_str: str | None = None
    while i < n:
        ch = src[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                i += 1
                out.append(src[i])
            elif ch == in_str:
                in_str = None
            i += 1
        else:
            if ch in ("'", '"'):
                in_str = ch
                out.append(ch)
                i += 1
            elif ch == "/" and i + 1 < n and src[i + 1] == "/":
                i += 2
                while i < n and src[i] != "\n":
                    i += 1
            elif ch == "/" and i + 1 < n and src[i + 1] == "*":
                i += 2
                while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                    if src[i] == "\n":
                        out.append("\n")
                    i += 1
                i += 2
            else:
                out.append(ch)
                i += 1
    lines = [line.strip() for line in "".join(out).split("\n")]
    result = "\n".join(line for line in lines if line)
    _assert_balanced_js(result, label)
    return result


def minify_css(text: str) -> str:
    """Safely strip CSS comments and superfluous whitespace without breaking calc() or selectors."""
    src = text.replace("\r\n", "\n").replace("\r", "\n")
    tokens: list[tuple[str, str]] = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in ("'", '"'):
            quote = ch
            start = i
            i += 1
            while i < n:
                if src[i] == "\\" and i + 1 < n:
                    i += 2
                elif src[i] == quote:
                    i += 1
                    break
                else:
                    i += 1
            tokens.append(("str", src[start:i]))
        elif ch == "/" and i + 1 < n and src[i + 1] == "*":
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                i += 1
            i += 2
        else:
            start = i
            while i < n and src[i] not in ("'", '"') and not (src[i] == "/" and i + 1 < n and src[i + 1] == "*"):
                i += 1
            chunk = re.sub(r"\s+", " ", src[start:i])
            tokens.append(("code", chunk))

    out: list[str] = []
    for kind, val in tokens:
        if kind == "str":
            out.append(val)
            continue
        # Never strip spaces before ':' (preserves descendant pseudo-class selectors)
        # Never strip spaces around '+' or '-' (preserves calc() expressions)
        val = re.sub(r"\s*([{};,])\s*", r"\1", val)
        val = re.sub(r":\s+", ":", val)
        val = re.sub(r"\band\(", "and (", val)
        out.append(val)
    result = "".join(out).strip().replace(";}", "}")
    if result.count("{") != result.count("}"):
        raise ValueError(f"Unbalanced CSS braces: {{={result.count('{')}, }}={result.count('}')}")
    if result.count("(") != result.count(")"):
        raise ValueError(f"Unbalanced CSS parens: (={result.count('(')}, )={result.count(')')}")
    return result


def generate_pwa_icon() -> bytes:
    """Generate the single flat 512x512 PNG icon for both root and dist/."""
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    png_data = generate_pwa_icon_png(512)
    (ROOT / ICON_FILENAME).write_bytes(png_data)
    (DIST_DIR / ICON_FILENAME).write_bytes(png_data)
    return png_data


def build_dist_sw(root_sw_text: str, cache_name: str) -> str:
    """Generate dist/sw.js from root sw.js with content-hashed cache name and minimal precache list."""
    cache_pattern = re.compile(r"var\s+CACHE_NAME\s*=\s*['\"][^'\"]+['\"]\s*;")
    precache_pattern = re.compile(r"var\s+PRECACHE_URLS\s*=\s*\[.*?\];", flags=re.DOTALL)

    if not cache_pattern.search(root_sw_text):
        raise ValueError("Could not locate CACHE_NAME declaration in sw.js.")
    if not precache_pattern.search(root_sw_text):
        raise ValueError("Could not locate PRECACHE_URLS declaration in sw.js.")

    precache_lines = ",\n".join(f"    '{url}'" for url in MINIMAL_PRECACHE_URLS)
    precache_decl = f"var PRECACHE_URLS = [\n{precache_lines}\n  ];"

    dist_sw = cache_pattern.sub(lambda _m: f"var CACHE_NAME = '{cache_name}';", root_sw_text, count=1)
    dist_sw = precache_pattern.sub(lambda _m: precache_decl, dist_sw, count=1)
    return dist_sw.replace("\r\n", "\n").rstrip() + "\n"


def build_package() -> None:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    icon_png = generate_pwa_icon()

    index_html = (ROOT / "index.html").read_text(encoding="utf-8").replace("\r\n", "\n")
    styles_css = minify_css((ROOT / "styles.css").read_text(encoding="utf-8"))
    audio_engine_js = minify_js((ROOT / "audio-engine.js").read_text(encoding="utf-8"), "audio-engine.js")
    app_js = minify_js((ROOT / "app.js").read_text(encoding="utf-8"), "app.js")
    pwa_register_js = minify_js((ROOT / "pwa-register.js").read_text(encoding="utf-8"), "pwa-register.js")
    manifest_raw = (ROOT / "manifest.webmanifest").read_text(encoding="utf-8").replace("\r\n", "\n").strip() + "\n"
    root_sw_text = (ROOT / "sw.js").read_text(encoding="utf-8")

    # Guard against closing tags inside inline assets
    if re.search(r"</style", styles_css, flags=re.IGNORECASE):
        raise ValueError("styles.css contains an unescaped '</style' sequence.")
    for label, js_code in (
        ("audio-engine.js", audio_engine_js),
        ("app.js", app_js),
        ("pwa-register.js", pwa_register_js),
    ):
        if re.search(r"</script", js_code, flags=re.IGNORECASE):
            raise ValueError(f"{label} contains an unescaped '</script' sequence.")

    # Validate manifest JSON
    manifest_data = json.loads(manifest_raw)

    apple_icon_tag = f'<link rel="apple-touch-icon" href="./{ICON_FILENAME}">'
    style_link = '<link rel="stylesheet" href="styles.css">'
    audio_tag = '  <script src="audio-engine.js" defer></script>\n'
    app_tag = '  <script src="app.js" defer></script>\n'
    pwa_tag = '  <script src="pwa-register.js" defer></script>\n'

    if apple_icon_tag not in index_html:
        raise ValueError(f"Could not locate apple-touch-icon link ({apple_icon_tag}) in index.html.")
    if style_link not in index_html:
        raise ValueError("Could not locate stylesheet link in index.html.")
    if audio_tag not in index_html or app_tag not in index_html or pwa_tag not in index_html:
        raise ValueError("Could not locate external script tags in index.html.")
    if "</body>" not in index_html:
        raise ValueError("Could not locate closing </body> tag in index.html.")

    bundled = index_html
    bundled = bundled.replace(
        style_link,
        f"<style>\n{styles_css}\n  </style>",
        1,
    )
    bundled = bundled.replace(audio_tag, "", 1)
    bundled = bundled.replace(app_tag, "", 1)
    bundled = bundled.replace(pwa_tag, "", 1)

    inline_scripts = (
        "  <script>\n"
        f"{audio_engine_js}\n"
        "  </script>\n"
        "  <script>\n"
        f"{app_js}\n"
        "  </script>\n"
        "  <script>\n"
        f"{pwa_register_js}\n"
        "  </script>\n"
        "</body>"
    )
    bundled = bundled.replace("</body>", inline_scripts, 1)
    bundled = bundled.rstrip() + "\n"

    html_bytes = bundled.encode("utf-8")
    manifest_compact = json.dumps(manifest_data, ensure_ascii=False, separators=(",", ":")) + "\n"
    manifest_bytes = manifest_compact.encode("utf-8")

    # Compute deterministic content-hash cache name for dist/sw.js
    hasher = hashlib.sha256()
    hasher.update(html_bytes)
    hasher.update(manifest_bytes)
    hasher.update(icon_png)
    cache_hash = hasher.hexdigest()[:8]
    cache_name = f"meditation-tuner-pwa-{cache_hash}"
    dist_sw_text = minify_js(build_dist_sw(root_sw_text, cache_name), "dist/sw.js") + "\n"

    OUTPUT_HTML.write_bytes(html_bytes)
    OUTPUT_MANIFEST.write_bytes(manifest_bytes)
    OUTPUT_SW.write_text(dist_sw_text, encoding="utf-8", newline="\n")

    # Remove any stray files and subdirectories in dist/ outside the exact 4-file flat set
    expected_rel_paths = {
        "index.html",
        "manifest.webmanifest",
        "sw.js",
        ICON_FILENAME,
    }
    for path in list(DIST_DIR.rglob("*")):
        if path.is_file():
            rel = path.relative_to(DIST_DIR).as_posix()
            if rel not in expected_rel_paths:
                path.unlink()
    for subdir in sorted((p for p in DIST_DIR.rglob("*") if p.is_dir()), reverse=True):
        subdir.rmdir()

    assert not any(p.is_dir() for p in DIST_DIR.iterdir()), "dist/ must be strictly flat with no subdirectories"
    actual_rel_paths = {
        p.relative_to(DIST_DIR).as_posix() for p in DIST_DIR.rglob("*") if p.is_file()
    }
    assert actual_rel_paths == expected_rel_paths, f"Unexpected dist/ layout: {sorted(actual_rel_paths)}"

    # Assertions for clean self-contained HTML + valid PWA bundle
    assert '<link rel="stylesheet"' not in bundled, "Unexpected external stylesheet link found."
    assert "<script src=" not in bundled, "Unexpected external script src found."
    for forbidden_ref in ("styles.css", "audio-engine.js", "app.js", "pwa-register.js"):
        assert forbidden_ref not in bundled, f"Unexpected external reference left in HTML: {forbidden_ref}"
    for forbidden_syntax in ('type="module"', "fetch(", "AudioWorklet"):
        assert forbidden_syntax not in bundled, f"Disallowed syntax found in HTML: {forbidden_syntax}"
    for required_token in (
        "MeditationAudioEngine",
        "meditation_freq_gen_v1",
        "wakeLock",
        "audioSession",
        "safe-area-inset-top",
        "apple-touch-icon",
        "setKeepAlive",
        "STRIKE_LOOKAHEAD",
        "serviceWorker.register",
        "./manifest.webmanifest",
        "createLoopingFrictionBuffer",
        "ensureWetBus",
        "DEFAULT_PROFILES",
        "STORAGE_SCHEMA_VERSION",
        "setBodySize",
        "BODY_SIZE_SNAP_TOL",
        "low-freq-notice",
        "LOW_FREQ_WARN_HZ",
        "MAX_DECAY = 45",
        "sustainWarmthRolloff",
        "MIN_FREQ = 40",
        "setBeatRate",
        "setBeatDepth",
        "OVERTONE_BEAT_PROFILES",
        "computeBeatPairGains",
        "beat-rate-slider",
        "beat-depth-slider",
        "beat-preset-btn",
        "FREQ_LOG_OFFSET",
        "freq-scale-ticks",
    ):
        assert required_token in bundled, f"Expected feature token missing in HTML: {required_token}"

    assert f'href="./{ICON_FILENAME}"' in bundled, "Expected flat apple-touch-icon href missing in HTML."
    assert "data:image/png;base64," not in bundled, "Inline base64 PNG should not remain in HTML."
    assert "icons/" not in bundled, "Legacy icons/ path found in HTML."
    assert "icons/" not in manifest_raw, "Legacy icons/ path found in manifest."
    assert "icons/" not in dist_sw_text, "Legacy icons/ path found in dist/sw.js."
    assert cache_name in dist_sw_text, "dist/sw.js missing expected cache_name."
    assert icon_png[12:16] == b"IHDR", "Generated PNG missing IHDR."
    png_w, png_h, png_bd, png_ct = struct.unpack(">IIBB", icon_png[16:26])
    assert (png_w, png_h, png_bd, png_ct) == (512, 512, 8, 2), f"Expected 512x512 8-bit RGB PNG, got {(png_w, png_h, png_bd, png_ct)}"

    for url in MINIMAL_PRECACHE_URLS:
        if url == "./":
            continue
        assert url in dist_sw_text, f"Precache URL missing in dist/sw.js: {url}"
        assert (DIST_DIR / url[2:]).is_file(), f"Precache target missing in dist/: {url}"
    assert manifest_data.get("start_url") == "./index.html", "Manifest start_url must point to ./index.html"
    assert "./" not in MINIMAL_PRECACHE_URLS, "PRECACHE_URLS must not include directory './'"
    assert "'./'" not in dist_sw_text, "dist/sw.js must not reference directory './' in precache"
    manifest_icons = manifest_data.get("icons", [])
    assert len(manifest_icons) == 2, f"Expected 2 manifest icon entries sharing {ICON_FILENAME}, got {len(manifest_icons)}"
    purposes = set()
    for icon_entry in manifest_icons:
        src = icon_entry.get("src", "")
        assert src == f"./{ICON_FILENAME}", f"Unexpected manifest icon src: {src}"
        assert icon_entry.get("sizes") == "512x512", f"Unexpected manifest icon sizes: {icon_entry.get('sizes')}"
        assert (DIST_DIR / src[2:]).is_file(), f"Manifest icon missing in dist/: {src}"
        purposes.add(icon_entry.get("purpose"))
    assert purposes == {"any", "maskable"}, f"Unexpected manifest icon purposes: {purposes}"
    for excluded in ("./styles.css", "./audio-engine.js", "./app.js", "./pwa-register.js"):
        assert excluded not in dist_sw_text, f"Inlined file must not appear in dist/sw.js: {excluded}"

    gz_html_bytes = gzip.compress(html_bytes, compresslevel=9)
    total_dist_bytes = sum((DIST_DIR / rel).stat().st_size for rel in expected_rel_paths)

    print(f"Built flat {len(actual_rel_paths)}-file PWA package in: {DIST_DIR}")
    print(f"Cache name: {cache_name}")
    for rel in sorted(expected_rel_paths):
        sz = (DIST_DIR / rel).stat().st_size
        print(f"  - dist/{rel}: {sz:,} bytes ({sz / 1024:.1f} KiB)")
    print(f"dist/index.html gzipped: {len(gz_html_bytes):,} bytes ({len(gz_html_bytes) / 1024:.1f} KiB)")
    print(f"Total dist/ size:        {total_dist_bytes:,} bytes ({total_dist_bytes / 1024:.1f} KiB)")
    print("All packaging assertions passed.")

    # Automatically mirror offline bundle and launcher icon into android/ if present
    android_main = ROOT / "android" / "app" / "src" / "main"
    if android_main.is_dir():
        www_dir = android_main / "assets" / "www"
        www_dir.mkdir(parents=True, exist_ok=True)
        (www_dir / "index.html").write_bytes(html_bytes)
        (www_dir / ICON_FILENAME).write_bytes(icon_png)
        mipmap_dir = android_main / "res" / "mipmap-xxxhdpi"
        mipmap_dir.mkdir(parents=True, exist_ok=True)
        (mipmap_dir / "ic_launcher.png").write_bytes(icon_png)
        (mipmap_dir / "ic_launcher_round.png").write_bytes(icon_png)
        print(f"Synced offline assets to: {www_dir}")


if __name__ == "__main__":
    build_package()
