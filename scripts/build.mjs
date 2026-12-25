#!/usr/bin/env node
// Content indexer — the only build step of this site.
//
// Scans content folders, reads each page's embedded metadata, and generates
// all aggregates into _site/: the Blogs index list, the Podcast index and RSS
// feed, the About timelines (from about/career.json), cross-collection category
// pages, the Atom feed, and old-link forwarder stubs. Content pages (including
// the root index.html redirect) are copied verbatim; this script never rewrites
// them in place (the folder is the source of truth).
//
// Usage: node scripts/build.mjs [--out _site]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(ROOT, process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : '_site');

const SITE_URL = 'https://zhenghe-md.github.io';
const SITE_TITLE = '郑鹤 · ZhengHe';

// 白鹤札记 — see docs/podcast-pipeline.md. The feed URL is the show's permanent
// identity across Apple/Spotify/Overcast; changing it zeroes every subscriber.
const SHOW = {
  title: '白鹤札记',
  url: `${SITE_URL}/podcast/`,
  feed: `${SITE_URL}/podcast/feed.xml`,
  image: `${SITE_URL}/podcast/cover.jpg`,
  author: '郑鹤',
  email: 'ranchardzheng@gmail.com',
  language: 'zh-CN',
  description: '围绕我对这个世界的疑问展开：技术、教育、人性，以及那些还没想明白的事。不限定领域，只跟着问题走。\n\n本节目部分单集由文本转语音技术合成，具体见各单集说明。',
  categories: [['Society & Culture', 'Philosophy'], ['Technology', null]],
};

// ---------------------------------------------------------------- utilities

const read = (p) => fs.readFileSync(p, 'utf8');

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Narrow, safe inline Markdown renderer for resume-synced highlights:
// escapes all raw HTML and supports only **bold** and [label](https://...).
function renderInlineMd(s) {
  const text = String(s ?? '');
  const re = /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*)/g;
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push(esc(text.slice(last, m.index)));
    if (m[2] !== undefined) {
      parts.push(`<a href="${esc(m[3])}" target="_blank" rel="noopener">${esc(m[2])}</a>`);
    } else {
      parts.push(`<strong>${esc(m[4])}</strong>`);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(esc(text.slice(last)));
  return parts.join('');
}

function formatPeriod(startDate, endDate) {
  const fmt = (d) => String(d).replace(/^(\d{4})-(\d{2})$/, '$1.$2');
  const start = fmt(startDate);
  const end = endDate ? fmt(endDate) : '至今';
  return `${start} — ${end}`;
}

function condensedExperience(highlights) {
  if (!Array.isArray(highlights) || !highlights.length) return '';
  const topics = [];
  for (const h of highlights) {
    const m = String(h).trim().match(/^\*\*([^*]+)\*\*/);
    if (!m) continue;
    const label = m[1].trim();
    if (/^(其他|other)$/i.test(label)) continue;
    topics.push(label);
  }
  if (topics.length) {
    return `\n  <p class="detail">${esc(topics.join(' · '))}</p>`;
  }
  const compact = highlights
    .map((h) => String(h).trim().replace(/[。；;]+$/, ''))
    .join('；');
  return `\n  <p class="detail">${renderInlineMd(compact)}</p>`;
}

function compactEducationHighlights(highlights) {
  if (!Array.isArray(highlights) || !highlights.length) return '';
  const cleaned = highlights
    .map((h) => String(h)
      .split(/[；;]/)
      .map((part) => part.trim())
      .filter((part) => part && !/^GPA\s*[:：]/i.test(part))
      .join('；'))
    .filter(Boolean);
  if (!cleaned.length) return '';
  return `\n  <p class="detail">${cleaned.map(renderInlineMd).join('<br>')}</p>`;
}

function experienceItem(e) {
  const org = e.url
    ? `<a class="org" href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.company)}</a>`
    : `<span class="org">${esc(e.company)}</span>`;
  return `<div class="tl-item">
  <span class="dot"></span>
  <div class="period">${esc(formatPeriod(e.startDate, e.endDate))}</div>
  <div class="line"><h3>${esc(e.position)}</h3>${org}</div>${condensedExperience(e.highlights)}
</div>`;
}

function educationItem(e) {
  const sub = [e.area, e.degree].filter(Boolean).join(' · ');
  return `<div class="tl-item">
  <span class="dot alt"></span>
  <div class="period">${esc(formatPeriod(e.startDate, e.endDate))}</div>
  <div class="line"><h3>${esc(e.institution)}</h3>${sub ? `<span class="org alt">${esc(sub)}</span>` : ''}</div>${compactEducationHighlights(e.highlights)}
</div>`;
}

function meta(html, name) {
  const re = new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
}

function titleOf(html) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  if (!m) return null;
  return m[1].replace(/\s*·\s*(郑鹤|白鹤札记)\s*$/, '').trim();
}

function replaceRegion(html, name, replacement) {
  const re = new RegExp(`(<!-- build:${name} -->)[\\s\\S]*?(<!-- /build:${name} -->)`);
  if (!re.test(html)) throw new Error(`region ${name} not found`);
  return html.replace(re, `$1\n${replacement}\n$2`);
}

// Reading time: CJK chars count 1, latin words count 1; ~400/min.
function readMinutes(html) {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ');
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  const words = (text.match(/[A-Za-z0-9]+/g) || []).length;
  return Math.max(1, Math.round((cjk + words) / 400));
}

// ---------------------------------------------------------------- scan

function scanCollection(dir) {
  const base = path.join(ROOT, dir);
  if (!fs.existsSync(base)) return [];
  const items = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const page = path.join(base, entry.name, 'index.html');
    if (!fs.existsSync(page)) continue;
    const html = read(page);
    items.push({
      collection: dir,
      slug: entry.name,
      url: `/${dir}/${entry.name}/`,
      title: titleOf(html) || entry.name,
      date: meta(html, 'date') || '1970-01-01',
      category: meta(html, 'category'),
      summary: meta(html, 'summary') || '',
      legacy: meta(html, 'legacy'),
      minutes: readMinutes(html),
      guid: meta(html, 'guid'),
      audioUrl: meta(html, 'audio-url'),
      audioBytes: Number(meta(html, 'audio-bytes') || 0),
      audioDuration: Number(meta(html, 'audio-duration') || 0),
      synthesized: meta(html, 'synthesized') === 'true',
      html,
    });
  }
  items.sort((a, b) => b.date.localeCompare(a.date));
  return items;
}

// ---------------------------------------------------------------- copy tree

function copySite() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const skip = new Set(['_site', '.git', 'node_modules', 'scripts', 'docs', '.github', 'workers']);
  for (const entry of fs.readdirSync(ROOT)) {
    if (skip.has(entry) || entry.startsWith('.') && entry !== '.nojekyll') continue;
    fs.cpSync(path.join(ROOT, entry), path.join(OUT, entry), {
      recursive: true,
      // Audio is served from R2 and the chunk cache and music bed are working
      // files — none of them belong in the published site. Download counts are the
      // author's record, not the Show's: publishing them is a separate decision.
      filter: (src) => {
        const rel = path.relative(ROOT, src);
        return !(rel.includes(`${path.sep}.cache`) || rel.endsWith(`${path.sep}audio.mp3`)
          || rel.endsWith(`${path.sep}cover.png`)
          || rel === path.join('podcast', 'stats.json')
          || rel === path.join('podcast', 'music') || rel.startsWith(path.join('podcast', 'music') + path.sep));
      },
    });
  }
  if (fs.existsSync(path.join(ROOT, '.nojekyll'))) {
    fs.copyFileSync(path.join(ROOT, '.nojekyll'), path.join(OUT, '.nojekyll'));
  }
}

// ---------------------------------------------------------------- renderers

function latestRow(item) {
  const typeLabel = { blogs: '博客', talks: '演讲' }[item.collection] || item.collection;
  return `<a class="latest-item" href="${item.url}">
  <span class="chip">${esc(typeLabel)}</span>
  <div><div class="t">${esc(item.title)}</div><div class="s">${esc(item.summary)}</div></div>
  <span class="d">${esc(item.date.slice(5))}</span>
</a>`;
}

function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function postRow(p) {
  const cat = p.category
    ? `<span class="chip cat">${esc(p.category)}</span>` : '';
  return `<a class="post-row" data-cat="${esc(p.category || '')}" href="${p.url}">
  <div class="date">${esc(p.date)}</div>
  <div>
    <div class="meta-line">${cat}<span class="read-time">${p.minutes} min</span></div>
    <h3>${esc(p.title)}</h3>
    <p>${esc(p.summary)}</p>
  </div>
</a>`;
}

function categoryPage(name, items) {
  const rows = items.map(latestRow).join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} · 郑鹤</title>
<meta name="description" content="类目「${esc(name)}」下的全部内容。">
<link rel="stylesheet" href="/assets/css/site.css">
<link rel="alternate" type="application/atom+xml" title="${SITE_TITLE}" href="/feed.xml">
<link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
<script src="/assets/js/site.js"></script>
</head>
<body>
<site-nav></site-nav>
<main class="container">
  <section class="page-head">
    <div class="eyebrow">Category</div>
    <h1>${esc(name)}</h1>
    <p class="lede">跨越所有栏目的「${esc(name)}」内容，共 ${items.length} 篇。</p>
  </section>
  <section class="latest" style="padding-top:8px;">
${rows}
  </section>
</main>
<site-footer></site-footer>
</body>
</html>
`;
}

function forwarderStub(oldPath, newUrl) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=${newUrl}">
<link rel="canonical" href="${SITE_URL}${newUrl}">
<title>已迁移</title>
</head>
<body>
<p>此页面已迁移至 <a href="${newUrl}">${SITE_URL}${newUrl}</a></p>
</body>
</html>
`;
}

function hhmmss(total) {
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function episodeRow(e) {
  return `<a class="episode-row" href="${e.url}">
  <div class="date">${esc(e.date)}</div>
  <div><div class="t">${esc(e.title)}</div><div class="s">${esc(truncate(e.summary, 110))}</div></div>
  <div class="dur">${hhmmss(e.audioDuration)}</div>
</a>`;
}

function rfc822(date) {
  return new Date(`${date}T08:00:00+08:00`).toUTCString();
}

function podcastFeed(episodes) {
  const cats = SHOW.categories.map(([top, sub]) => sub
    ? `    <itunes:category text="${esc(top)}"><itunes:category text="${esc(sub)}"/></itunes:category>`
    : `    <itunes:category text="${esc(top)}"/>`).join('\n');

  const items = episodes.filter(e => e.audioUrl).map((e) => {
    const disclosure = e.synthesized ? '\n\n本集音频由文本转语音技术合成。' : '';
    const desc = `${e.summary}${disclosure}`;
    const cover = fs.existsSync(path.join(ROOT, 'podcast', e.slug, 'cover.jpg'))
      ? `\n      <itunes:image href="${SITE_URL}/podcast/${e.slug}/cover.jpg"/>` : '';
    return `    <item>
      <title>${esc(e.title)}</title>
      <link>${SITE_URL}${e.url}</link>
      <guid isPermaLink="false">${esc(e.guid || e.slug)}</guid>
      <pubDate>${rfc822(e.date)}</pubDate>
      <description>${esc(desc)}</description>
      <itunes:summary>${esc(desc)}</itunes:summary>
      <enclosure url="${esc(e.audioUrl)}" length="${e.audioBytes}" type="audio/mpeg"/>
      <itunes:duration>${hhmmss(e.audioDuration)}</itunes:duration>
      <itunes:explicit>false</itunes:explicit>${cover}
    </item>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"
     xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
     xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(SHOW.title)}</title>
    <link>${SHOW.url}</link>
    <atom:link href="${SHOW.feed}" rel="self" type="application/rss+xml"/>
    <language>${SHOW.language}</language>
    <description>${esc(SHOW.description)}</description>
    <itunes:author>${esc(SHOW.author)}</itunes:author>
    <itunes:summary>${esc(SHOW.description)}</itunes:summary>
    <itunes:owner>
      <itunes:name>${esc(SHOW.author)}</itunes:name>
      <itunes:email>${esc(SHOW.email)}</itunes:email>
    </itunes:owner>
    <itunes:image href="${SHOW.image}"/>
${cats}
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
${items}
  </channel>
</rss>
`;
}

function atomFeed(items) {
  const updated = items.length ? `${items[0].date}T00:00:00Z` : new Date().toISOString();
  const entries = items.map((it) => `  <entry>
    <title>${esc(it.title)}</title>
    <link href="${SITE_URL}${it.url}"/>
    <id>${SITE_URL}${it.url}</id>
    <updated>${it.date}T00:00:00Z</updated>
    <summary>${esc(it.summary)}</summary>
    ${it.category ? `<category term="${esc(it.category)}"/>` : ''}
  </entry>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${SITE_TITLE}</title>
  <link href="${SITE_URL}/"/>
  <link rel="self" href="${SITE_URL}/feed.xml"/>
  <id>${SITE_URL}/</id>
  <updated>${updated}</updated>
  <author><name>郑鹤</name></author>
${entries}
</feed>
`;
}

// ---------------------------------------------------------------- build

export function build(opts = {}) {
  const verbose = opts.verbose ?? true;

  copySite();

  const blogs = scanCollection('blogs');
  const podcast = scanCollection('podcast');

  // blogs index
  {
    let page = read(path.join(ROOT, 'blogs', 'index.html'));
    page = replaceRegion(page, 'blogs-list', blogs.map(postRow).join('\n'));
    fs.writeFileSync(path.join(OUT, 'blogs', 'index.html'), page);
  }

  // podcast index + RSS feed
  {
    const src = path.join(ROOT, 'podcast', 'index.html');
    if (fs.existsSync(src)) {
      let page = read(src);
      const rows = podcast.length
        ? podcast.map(episodeRow).join('\n')
        : '<p style="color:var(--muted);padding:20px 0;">第一期正在录制中。</p>';
      page = replaceRegion(page, 'podcast-list', rows);
      fs.writeFileSync(path.join(OUT, 'podcast', 'index.html'), page);
      fs.writeFileSync(path.join(OUT, 'podcast', 'feed.xml'), podcastFeed(podcast));
    }
  }

  // about timelines (synced from resume repo's about.zh.json)
  {
    const aboutSrc = path.join(ROOT, 'about', 'index.html');
    const careerSrc = path.join(ROOT, 'about', 'career.json');
    if (fs.existsSync(aboutSrc) && fs.existsSync(careerSrc)) {
      const rawCareer = read(careerSrc);
      if (/"phone"\s*:/.test(rawCareer)) {
        throw new Error('about/career.json must not contain a phone field');
      }
      const career = JSON.parse(rawCareer);
      let page = read(aboutSrc);
      page = replaceRegion(page, 'experience', (career.experience || []).map(experienceItem).join('\n'));
      page = replaceRegion(page, 'education', (career.education || []).map(educationItem).join('\n'));
      fs.writeFileSync(path.join(OUT, 'about', 'index.html'), page);
    }
  }

  // category pages (site-wide taxonomy: 思考 / 实践)
  {
    const byCat = new Map();
    for (const item of blogs) {
      if (!item.category) continue;
      if (!byCat.has(item.category)) byCat.set(item.category, []);
      byCat.get(item.category).push(item);
    }
    for (const [name, items] of byCat) {
      items.sort((a, b) => b.date.localeCompare(a.date));
      const dir = path.join(OUT, 'categories', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), categoryPage(name, items));
    }
  }

  // atom feed
  {
    const items = [...blogs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
    fs.writeFileSync(path.join(OUT, 'feed.xml'), atomFeed(items));
  }

  // old-link forwarder stubs (from each page's own legacy meta), plus the old
  // blog's own landing pages and former /writing/ URLs.
  {
    let stubs = 0;
    const writeStub = (oldPath, newUrl) => {
      const rel = oldPath.replace(/^\//, '').replace(/\/$/, '');
      const dir = path.join(OUT, rel);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), forwarderStub(oldPath, newUrl));
      stubs += 1;
    };

    for (const item of blogs) {
      if (item.legacy) writeStub(item.legacy, item.url);
      writeStub(`/writing/${item.slug}/`, item.url);
    }
    writeStub('/til/', '/blogs/');
    writeStub('/blog/', '/blogs/');
    writeStub('/blog/about/', '/about/');
    writeStub('/blog/categories/', '/blogs/');
    writeStub('/blog/tags/', '/blogs/');
    writeStub('/writing/', '/blogs/');

    if (verbose) console.log(`stubs: ${stubs}`);
  }

  if (verbose) {
    console.log(`blogs: ${blogs.length}, podcast: ${podcast.length}`);
    console.log(`built → ${OUT}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--watch') || process.argv.includes('-w')) {
    import('./dev.mjs');
  } else {
    build();
  }
}

