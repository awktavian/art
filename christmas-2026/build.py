"""Authoring helper. Commit the rendered HTML; GitHub Pages needs no build."""
from pathlib import Path
from html import escape
import hashlib
import json
import math

ROOT = Path(__file__).resolve().parent
BASE = "https://awktavian.github.io/art/christmas-2026/"
GIFTS = json.loads((ROOT / "gifts.json").read_text())
STYLE_VERSION = hashlib.sha256((ROOT / "site.css").read_bytes()).hexdigest()[:12]

STAR = '<svg class="brand-mark" aria-hidden="true" viewBox="0 0 40 40"><path d="M20 1 23.7 16.3 39 20 23.7 23.7 20 39 16.3 23.7 1 20 16.3 16.3Z" fill="none" stroke="currentColor" stroke-width="1"/><path d="m20 9 2.2 8.8L31 20l-8.8 2.2L20 31l-2.2-8.8L9 20l8.8-2.2Z" fill="currentColor"/><circle cx="20" cy="20" r="18.5" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width=".5"/></svg>'

def e(value):
    return escape(str(value), quote=True)

def figure(person):
    if person == "robert":
        pts = []
        for n in range(28 * 4):
            angle = n * math.tau / (28 * 4)
            radius = 67 if n % 4 < 2 else 73
            pts.append(f"{100 + math.cos(angle) * radius:.2f},{100 + math.sin(angle) * radius:.2f}")
        ticks = "".join(f'<path d="M100 46v7" transform="rotate({n*30} 100 100)"/>' for n in range(12))
        inside = f'<polygon points="{" ".join(pts)}" fill="none"/><circle cx="100" cy="100" r="58"/><circle cx="100" cy="100" r="43"/><circle cx="100" cy="100" r="7"/>{ticks}<path d="m100 100 28-28m-28 28-15 31"/><circle cx="100" cy="100" r="86" stroke-opacity=".24"/><path d="M100 7v8m0 170v8M7 100h8m170 0h8" stroke-opacity=".5"/>'
    elif person == "katie":
        inside = '<path d="M40 53c27-10 44-5 60 5 16-10 33-15 60-5v103c-27-10-44-5-60 5-16-10-33-15-60-5Zm60 5v103M49 67c16-5 28-2 40 4m22 0c12-6 24-9 40-4M49 82c16-5 28-2 40 4m22 0c12-6 24-9 40-4M49 97c16-5 28-2 40 4m22 0c12-6 24-9 40-4M49 112c16-5 28-2 40 4m22 0c12-6 24-9 40-4M49 127c16-5 28-2 40 4m22 0c12-6 24-9 40-4M31 60v106c30-9 51-6 69 4 18-10 39-13 69-4V60"/><path d="M98 48c6-20 12-30 23-33-1 12-7 22-21 32m-2-7c-15-7-20-17-18-26 10 5 17 13 18 26" stroke-opacity=".7"/><circle cx="100" cy="108" r="88" stroke-opacity=".17"/>'
    elif person == "kristi":
        inside = '<path d="m100 33-59 121h122Zm0 0 12 111 51 10m-122 0 71-10M8 90l65 12 56 12 63-49M129 117l63-28M130 120l62-7m-61 10 61 17m-60-14 60 38" fill="none"/><circle cx="28" cy="67" r="9"/><path d="M28 49v-5m0 46v-5M10 67H5m46 0h-5M15 54l-4-4m34 34-4-4m-26 0-4 4m34-34-4 4" stroke-opacity=".5"/><path d="M41 173h122M53 182h96" stroke-opacity=".35"/><circle cx="100" cy="100" r="88" stroke-opacity=".17"/>'
    else:
        inside = '<path d="M129 28c-34 4-59 28-65 64-4 23 3 40 5 55 2 13 2 25 4 33 12-9 21-23 31-35 18-24 39-48 43-76 3-18-3-32-18-41Z"/><path d="M129 28c-9 18-21 28-26 48-6 23-6 40-14 63-4 12-9 25-16 41M64 93l36-8m-35 24 30-9m-27 24 25-9m12-46 37 5m-33-19 35 6M89 143l15 2M100 85l24 22M95 100l17 21" stroke-opacity=".5"/><circle cx="105" cy="105" r="87" stroke-opacity=".17"/><path d="M24 145h20m-10-10v20M158 27h12m-6-6v12" stroke-opacity=".6"/>'
    return f'<svg class="slot-figure" aria-hidden="true" viewBox="0 0 200 200" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">{inside}</svg>'

def head(title, description, path, prefix, noindex=False):
    canonical = '<meta name="robots" content="noindex,follow">' if noindex else f'<link rel="canonical" href="{BASE}{path}">'
    return f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(title)}</title>
<meta name="description" content="{e(description)}">
<meta name="theme-color" content="#112421">
{canonical}
<meta property="og:type" content="website">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(description)}">
<meta property="og:url" content="{BASE}{path}">
<meta property="og:image" content="{BASE}assets/cover.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="{prefix}../favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="{prefix}site.css?v={STYLE_VERSION}">
<link rel="stylesheet" href="{prefix}experiments.css">
<script type="module" src="{prefix}site.js"></script>
</head>'''

def header(prefix, hub=False):
    return f'''<a class="skip-link" href="#main">Skip to {'the gifts' if hub else 'your gift'}</a>
<header class="site-header shell">
<a class="brand" href="{prefix}" aria-label="A Cabinet of Wonders, Christmas 2026">{STAR}<span class="brand-type">Jacoby family<span>Christmas 2026</span></span></a>
<span class="header-year">A FAMILY EDITION · MMXXVI</span>
<nav class="header-nav" aria-label="Main navigation"><a href="{'#gifts' if hub else prefix}">{'The gifts' if hub else 'The collection'}</a><a href="{prefix}cards.html">Print cards <span aria-hidden="true">↗</span></a></nav>
</header>'''

def footer(prefix):
    return f'''<footer class="site-footer shell"><span>Jacoby family · Christmas 2026 · With love, Tim</span><nav aria-label="Footer"><a href="{prefix}../gifts/">The 2025 collection ↗</a><a href="{prefix}../">Art &amp; other curiosities ↗</a></nav></footer>'''

def hub():
    cabinet_slots = "".join(f'<div class="cabinet-slot">{figure(d["id"])}<span class="slot-label">{e(d["name"]).upper()}</span></div>' for d in GIFTS)
    cards = "".join(f'''<li><a class="person-card {d["id"]}" href="./{d["id"]}/" aria-label="Open {d["name"]}’s Christmas gift">
<span class="card-edge" aria-hidden="true"></span><div class="card-copy"><span class="card-number">{d["number"]} / 04</span><span class="card-role">{e(d["role"])}</span><h3>{e(d["name"])}</h3><p class="card-hint">{e(d["hint"])}</p><span class="card-cta">Open your gift <span class="arrow" aria-hidden="true">↗</span></span></div><div class="card-art">{figure(d["id"])}</div></a></li>''' for d in GIFTS)
    return f'''{head("A Cabinet of Wonders · Jacoby Christmas 2026", "Four people. Four kinds of wonder. A personal Christmas collection for Robert, Katie, Kristi and Becky, with love from Tim.", "", "./")}
<body>
{header("./", True)}
<main id="main" class="shell">
<section class="hero" aria-labelledby="hero-title">
<div class="hero-copy"><p class="eyebrow">Four gifts. A world of wonder.</p><h1 id="hero-title">A Cabinet<br>of <em>Wonders.</em></h1><p class="hero-intro">For the people who make everything matter.<br>A few things to be curious about, to slow down for, and to call your own.</p><div class="hero-actions"><a class="pill-link" href="#gifts">Find your gift <span class="arrow" aria-hidden="true">↓</span></a><span class="quiet-link">With love, Tim</span></div><div class="hero-footnote"><span class="tiny-line"></span>Christmas · December 25, 2026</div></div>
<div class="cabinet-scene" aria-hidden="true"><div class="orbit-line"></div><span class="scene-annotation top">A collection for four</span><div class="cabinet">{cabinet_slots}<div class="cabinet-center">J</div></div><span class="scene-star one">✧</span><span class="scene-star two">✦</span><span class="scene-annotation bottom">Chosen with love · 2026</span></div>
</section>
<section class="collection" id="gifts" aria-labelledby="collection-heading"><div class="section-heading"><div><p class="eyebrow">The Christmas collection</p><h2 id="collection-heading">A little universe<br>for each of you.</h2></div><p>Find your name. Open your gift.<br>There’s a story waiting inside.</p></div><ul class="gift-grid">{cards}</ul><div class="collection-note"><span>Each gift has its own little door.</span><a href="./cards.html">Give it on paper · Print the four cards <span aria-hidden="true">↗</span></a></div></section>
<section class="closing" aria-label="A Christmas wish">{STAR}<p>May there always be something<br>that makes you look a little closer.</p><div class="signature">Merry Christmas. Love, Tim.</div></section>
</main>
{footer("./")}
</body></html>'''

def gift_page(d):
    image_sizes = {"robert": (1200,800), "katie": (1200,800), "kristi": (548,945), "becky": (1024,1024)}
    width, height = image_sizes[d["id"]]
    facts = "".join(f'<div class="gift-fact"><dt>{e(a)}</dt><dd>{e(b)}</dd></div>' for a,b in d["facts"])
    stories = "".join(f'<article class="story-card"><span class="story-index">0{i+1}</span><h3>{e(a)}</h3><p>{e(b)}</p></article>' for i,(a,b) in enumerate(d["stories"]))
    details = "".join(f'<div><dt>{e(a)}</dt><dd>{e(b)}</dd></div>' for a,b in d["details"])
    links = "".join(f'<a class="outline-link" href="{e(url)}" target="_blank" rel="noopener noreferrer">{e(label)} <span aria-hidden="true">↗</span></a>' for label,url in d["links"])
    related = "".join(f'<a href="../{p["id"]}/">For {e(p["name"])} <span aria-hidden="true">↗</span></a>' for p in GIFTS if p["id"] != d["id"])
    experiment = f'<section class="experiment" data-experiment="{d["id"]}"></section>' if d["id"] in ["robert", "kristi"] else ""
    if d["id"] == "becky":
        experiment = '<section class="deep-time" aria-label="The scale of deep time"><p class="eyebrow">A little perspective</p><div class="deep-time-number">Deep time.</div><p>Before books. Before buildings. Before people.<br>There is something extraordinary about sharing a room with a piece of that world.</p><div class="deep-time-axis"><span>Late Cretaceous<br>A very different Earth</span><span>Christmas 2026<br>A place on your shelf</span></div></section>'
    arrangement = ""
    if d.get("arrangementTitle"):
        arrangement = f'<aside class="arrangement">{STAR}<div><h3>{e(d["arrangementTitle"])}</h3><p>{e(d["arrangementText"])}</p></div></aside>'
    return f'''{head(f'For {d["name"]} · Christmas 2026 · A Cabinet of Wonders', f'A personal Christmas gift for {d["name"]}, with love from Tim. Open a little wonder.', d["id"]+"/", "../", True)}
<body class="gift-page" data-person="{d["id"]}">
{header("../")}
<main class="shell" id="main">
<details class="gift-reveal" id="your-gift">
<summary class="gift-seal" aria-label="Open {e(d["name"])}’s Christmas gift">
<div class="seal-inner"><div class="seal-monogram" aria-hidden="true">{d["name"][0]}</div><p class="eyebrow">Christmas 2026 · {e(d["role"])}</p><h1>For {e(d["name"])}.</h1><p class="seal-message">{e(d["seal"])}</p><span class="seal-open">Open your gift <span aria-hidden="true">↗</span></span><p class="seal-from">With love, Tim</p></div>
</summary>
<div class="gift-content">
<div class="gift-tools"><p class="eyebrow">The Christmas collection / {d["number"]} of 04</p><div class="gift-tools-right"><button class="text-button" type="button" data-copy="{BASE}{d["id"]}/">Copy gift link <span aria-hidden="true">↗</span></button><button class="text-button" type="button" data-wrap>Wrap it again <span aria-hidden="true">↺</span></button></div></div>
<div data-share-fallback hidden><label class="small" for="share-url">Your gift link</label><input id="share-url" readonly type="url" value="{BASE}{d["id"]}/" style="width:100%;padding:12px;border:1px solid var(--line);background:var(--ink-deep);color:var(--paper);font-size:14px"></div>
<section class="gift-hero" aria-labelledby="gift-title"><div><p class="eyebrow">{e(d["role"])} · With love, Tim</p><h1 id="gift-title" class="gift-title" tabindex="-1">{d["headline"]}</h1><p class="gift-subtitle">{e(d["subtitle"])}</p><p class="gift-name">{e(d["gift"])}</p></div>
<figure class="gift-photo-wrap"><div class="photo-mat {e(d["photoLayout"])}"><span class="photo-washi" aria-hidden="true"></span><img src="../assets/{d["image"]}" alt="{e(d["imageAlt"])}" width="{width}" height="{height}" loading="lazy" decoding="async"><div class="photo-label"><span>For {e(d["name"])}</span><span>Christmas 2026</span></div></div><figcaption class="photo-caption">{e(d["photoNote"])}<br>Photograph: <a href="{e(d["photoUrl"])}" target="_blank" rel="noopener noreferrer">{e(d["photoCredit"])} ↗</a></figcaption></figure></section>
<dl class="gift-facts">{facts}</dl>
<section class="personal-note" aria-labelledby="note-heading"><div class="note-label">{STAR}<h2 id="note-heading" class="eyebrow">A note for you</h2></div><div><blockquote>{e(d["note"])}</blockquote><div class="signature">Love, Tim</div></div></section>
<section class="story-section" aria-labelledby="story-heading"><div class="story-heading"><h2 id="story-heading">{d["storyHeading"]}</h2><p>{e(d["storyIntro"])}</p></div><div class="story-grid">{stories}</div><a class="source-link" href="{e(d["source"])}" target="_blank" rel="noopener noreferrer">{e(d["sourceLabel"])} <span aria-hidden="true">↗</span></a></section>
{experiment}
<section class="story-section" aria-labelledby="details-heading"><div class="story-heading"><h2 id="details-heading">{d["detailsHeading"]}</h2><p>{e(d["detailsText"])}</p></div><dl class="detail-list">{details}</dl>{arrangement}<div class="links-row">{links}</div></section>
<section class="gift-ending" aria-label="Merry Christmas"><p class="eyebrow">Chosen for you</p><p>Merry Christmas, {e(d["name"])}.</p><div class="signature">Love, Tim.</div><nav aria-label="Explore the other gifts"><a href="../">Back to the collection</a>{related}</nav></section>
</div>
</details>
</main>
{footer("../")}
<div class="toast" data-notice role="status" aria-live="polite" hidden></div>
</body></html>'''

(ROOT / "index.html").write_text(hub())
for gift in GIFTS:
    directory = ROOT / gift["id"]
    directory.mkdir(exist_ok=True)
    (directory / "index.html").write_text(gift_page(gift))
print("Rendered the collection and four personal gift pages.")
