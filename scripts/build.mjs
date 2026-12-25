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
const RESUME_LLMS_URL = 'https://zhenghe-md.github.io/resume/llms-full.txt';

let cachedResumeText = null;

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

function copySite(outDir = OUT) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const skip = new Set(['_site', '.git', 'node_modules', 'scripts', 'docs', '.github', 'workers']);
  for (const entry of fs.readdirSync(ROOT)) {
    if (skip.has(entry) || entry.startsWith('.') && entry !== '.nojekyll') continue;
    fs.cpSync(path.join(ROOT, entry), path.join(outDir, entry), {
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
    fs.copyFileSync(path.join(ROOT, '.nojekyll'), path.join(outDir, '.nojekyll'));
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

// ---------------------------------------------------------------- llms.txt

function decodeHtmlEntities(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractDivByClass(html, className) {
  const openRe = new RegExp(`<div\\b[^>]*\\bclass="[^"]*\\b${className}\\b[^"]*"[^>]*>`, 'i');
  const m = openRe.exec(html);
  if (!m) return null;
  const contentStart = m.index + m[0].length;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) return html.slice(contentStart, match.index);
    } else {
      depth += 1;
    }
  }
  return null;
}

function resolveUrl(rawUrl, basePath = '/') {
  const href = decodeHtmlEntities(String(rawUrl ?? '').trim());
  if (!href) return '';
  if (/^(https?:|mailto:|data:)/i.test(href)) return href;
  if (href.startsWith('#')) return '';
  if (href.startsWith('/')) return `${SITE_URL}${href}`;
  const cleanBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  return `${SITE_URL}${path.posix.normalize(`${cleanBase}${href}`)}`;
}

function stripInlineTags(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();
}

export function htmlToText(html, basePath = '/') {
  if (!html) return '';
  let s = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Preserve <pre> code blocks verbatim before collapsing whitespace.
  const preBlocks = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const langMatch = inner.match(/<code\b[^>]*class="[^"]*language-([a-z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1] : '';
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
    const token = `\n\n@@PRE_BLOCK_${preBlocks.length}@@\n\n`;
    preBlocks.push(`\`\`\`${lang}\n${code}\n\`\`\``);
    return token;
  });

  // Preserve <blockquote> recursively without exposing decoded '<' to tag stripping.
  const quoteBlocks = [];
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const text = htmlToText(inner, basePath);
    if (!text) return '\n\n';
    const quoted = text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
    const token = `\n\n@@QUOTE_BLOCK_${quoteBlocks.length}@@\n\n`;
    quoteBlocks.push(quoted);
    return token;
  });

  // Inline code (keep entities escaped until tag stripping completes)
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const code = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    return code ? `\`${code}\`` : '';
  });

  // Tables
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner) => {
    const rows = [];
    for (const rowMatch of tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [];
      for (const cellMatch of rowMatch[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
        cells.push(stripInlineTags(cellMatch[1]).replace(/\|/g, '\\|'));
      }
      if (cells.length) rows.push(`| ${cells.join(' | ')} |`);
    }
    return rows.length ? `\n\n${rows.join('\n')}\n\n` : '\n\n';
  });

  // Images & links
  s = s.replace(/<img\b([^>]*)>/gi, (_, attrs) => {
    const altMatch = attrs.match(/\balt="([^"]*)"/i);
    const srcMatch = attrs.match(/\bsrc="([^"]*)"/i);
    const alt = altMatch ? altMatch[1].trim() : '';
    const src = srcMatch ? resolveUrl(srcMatch[1], basePath) : '';
    if (!alt && !src) return '';
    return src ? `[Image${alt ? `: ${alt}` : ''}](${src})` : `[Image: ${alt}]`;
  });

  s = s.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const text = stripInlineTags(inner);
    const url = resolveUrl(href, basePath);
    if (!text) return url;
    return url ? `[${text}](${url})` : text;
  });

  // Headings (offset to ###+ so they nest under document sections)
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const hashes = '#'.repeat(Math.min(6, Number(level) + 2));
    const text = stripInlineTags(inner);
    return text ? `\n\n${hashes} ${text}\n\n` : '\n\n';
  });

  // Lists
  s = s.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
    let idx = 0;
    return '\n' + inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (__, liInner) => {
      idx += 1;
      return `\n${idx}. ${stripInlineTags(liInner)}`;
    }) + '\n';
  });
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${stripInlineTags(inner)}`);

  // Block breaks and remaining tags
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
    .replace(/<figcaption\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|figure|figcaption|aside|ul|ol|section)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  s = decodeHtmlEntities(s)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  for (let i = 0; i < quoteBlocks.length; i += 1) {
    const block = quoteBlocks[i];
    s = s.replace(`@@QUOTE_BLOCK_${i}@@`, () => block);
  }
  for (let i = 0; i < preBlocks.length; i += 1) {
    const block = preBlocks[i];
    s = s.replace(`@@PRE_BLOCK_${i}@@`, () => block);
  }
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

async function fetchResumeText(opts = {}) {
  if (typeof opts.resumeText === 'string') return opts.resumeText.replace(/\r\n/g, '\n').trim();
  if (cachedResumeText !== null && !opts.refreshResume) return cachedResumeText;
  if (opts.fetchResume === false) return null;
  try {
    const res = await fetch(RESUME_LLMS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = (await res.text()).replace(/\r\n/g, '\n').trim();
    if (!text) throw new Error('empty response');
    cachedResumeText = text;
    return text;
  } catch (err) {
    console.warn(`[build] Warning: could not fetch ${RESUME_LLMS_URL} (${err.message}); falling back to about/career.json`);
    return null;
  }
}

function formatCareerFallback(career) {
  if (!career) return '';
  const lines = [
    `Full Resume: ${career.meta?.resumeUrl || `${SITE_URL}/resume/`}`,
    career.meta?.pdfEnUrl ? `English PDF: ${career.meta.pdfEnUrl}` : '',
    career.meta?.pdfZhUrl ? `Chinese PDF: ${career.meta.pdfZhUrl}` : '',
    '',
    '### Experience',
  ].filter((x) => x !== undefined);

  for (const e of career.experience || []) {
    lines.push(`#### ${e.company} — ${e.position} (${formatPeriod(e.startDate, e.endDate)})`);
    if (e.url) lines.push(`URL: ${e.url}`);
    for (const h of e.highlights || []) lines.push(`- ${h}`);
    lines.push('');
  }

  lines.push('### Education');
  for (const ed of career.education || []) {
    const sub = [ed.area, ed.degree].filter(Boolean).join(' · ');
    lines.push(`#### ${ed.institution}${sub ? ` — ${sub}` : ''} (${formatPeriod(ed.startDate, ed.endDate)})`);
    for (const h of ed.highlights || []) lines.push(`- ${h}`);
    lines.push('');
  }
  return lines.join('\n').trim();
}

function summarizeTalks() {
  const talksPath = path.join(ROOT, 'talks', 'index.html');
  if (!fs.existsSync(talksPath)) return '';
  const html = read(talksPath);
  const cards = [];
  for (const m of html.matchAll(/<div class="talk-card">([\s\S]*?)<\/div>\s*(?=<div class="talk-card">|<\/section>)/g)) {
    const block = m[1];
    const where = stripInlineTags((block.match(/<div class="where">([\s\S]*?)<\/div>/) || [])[1]);
    const title = stripInlineTags((block.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1]);
    const desc = stripInlineTags((block.match(/<p class="desc">([\s\S]*?)<\/p>/) || [])[1]);
    const links = [];
    for (const lm of block.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const url = resolveUrl(lm[1], '/talks/');
      const label = stripInlineTags(lm[2]);
      if (url) links.push(`- ${label}: ${url}`);
    }
    const parts = [];
    if (title) parts.push(`### ${title}`);
    if (where) parts.push(`Venue: ${where}`);
    if (desc) parts.push(desc);
    if (links.length) parts.push(links.join('\n'));
    if (parts.length) cards.push(parts.join('\n'));
  }
  return cards.join('\n\n');
}

function summarizeRunning() {
  const dataPath = path.join(ROOT, 'running', 'data.json');
  if (!fs.existsSync(dataPath)) return '';
  const raw = JSON.parse(read(dataPath));
  const byDate = new Map();
  for (const r of raw) {
    const cur = byDate.get(r.date);
    if (!cur || r.distance > cur.distance) byDate.set(r.date, r);
  }
  const records = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  if (!records.length) return '';

  const goalKm = 40075.02;
  const totalKm = records.reduce((sum, r) => sum + r.distance, 0);
  const pct = ((totalKm / goalKm) * 100).toFixed(1);
  const byYear = new Map();
  for (const r of records) {
    const y = r.date.slice(0, 4);
    const cur = byYear.get(y) || { km: 0, count: 0 };
    cur.km += r.distance;
    cur.count += 1;
    byYear.set(y, cur);
  }
  const years = Array.from(byYear.entries()).sort((a, b) => b[0].localeCompare(a[0]));

  const lines = [
    `URL: ${SITE_URL}/running/`,
    `Goal: Run ${goalKm.toLocaleString('en-US')} km (circumference of Earth's equator) before 2048-12-31.`,
    `Progress: ${totalKm.toFixed(1)} km completed (${pct}%), ${records.length} recorded runs from ${records[0].date} to ${records[records.length - 1].date}.`,
    '',
    'Annual breakdown:',
    ...years.map(([y, s]) => `- ${y}: ${s.km.toFixed(1)} km (${s.count} runs)`),
  ];
  return lines.join('\n');
}

function buildLlmsTxt({ blogs, podcast, career, resumeText }) {
  const parts = [];

  parts.push([
    '# 郑鹤 · ZhengHe (He Zheng)',
    '',
    '> Personal digital garden, technical writing, podcast, running log, and bilingual resume of He Zheng (郑鹤), Software Engineer & Cloud Platform Architect in Beijing.',
    '',
    `- Website: ${SITE_URL}/`,
    `- Resume: ${SITE_URL}/resume/`,
    `- Blogs: ${SITE_URL}/blogs/`,
    `- Podcast (白鹤札记): ${SITE_URL}/podcast/`,
    `- Running: ${SITE_URL}/running/`,
    `- Talks: ${SITE_URL}/talks/`,
    `- About: ${SITE_URL}/about/`,
    `- Atom Feed: ${SITE_URL}/feed.xml`,
    `- Podcast RSS: ${SITE_URL}/podcast/feed.xml`,
    `- GitHub: https://github.com/ZhengHe-MD`,
    `- Email: ${SHOW.email}`,
  ].join('\n'));

  // About
  const aboutPath = path.join(ROOT, 'about', 'index.html');
  if (fs.existsSync(aboutPath)) {
    const bio = htmlToText(extractDivByClass(read(aboutPath), 'prose'), '/about/');
    if (bio) {
      parts.push(`## About (${SITE_URL}/about/)\n\n${bio}`);
    }
  }

  // Resume
  if (resumeText) {
    parts.push(`## Resume (${SITE_URL}/resume/)\n\n${resumeText}`);
  } else if (career) {
    parts.push(`## Resume & Career (${SITE_URL}/about/)\n\n${formatCareerFallback(career)}`);
  }

  // Talks
  const talksText = summarizeTalks();
  if (talksText) {
    parts.push(`## Talks (${SITE_URL}/talks/)\n\n${talksText}`);
  }

  // Running
  const runningText = summarizeRunning();
  if (runningText) {
    parts.push(`## Running\n\n${runningText}`);
  }

  // Podcast
  if (podcast.length) {
    const epBlocks = podcast.map((ep) => {
      const body = htmlToText(extractDivByClass(ep.html, 'prose'), ep.url);
      const source = meta(ep.html, 'source');
      const header = [
        `### ${ep.title}`,
        `- URL: ${SITE_URL}${ep.url}`,
        `- Date: ${ep.date}`,
        ep.audioDuration ? `- Duration: ${hhmmss(ep.audioDuration)}` : '',
        ep.audioUrl ? `- Audio: ${ep.audioUrl}` : '',
        source ? `- Source post: ${SITE_URL}${source}` : '',
        ep.synthesized ? '- Note: Synthesized via TTS' : '',
        ep.summary ? `- Summary: ${decodeHtmlEntities(ep.summary)}` : '',
      ].filter(Boolean).join('\n');
      return body ? `${header}\n\n${body}` : header;
    });
    parts.push([
      `## Podcast — ${SHOW.title} (${SITE_URL}/podcast/)`,
      '',
      SHOW.description,
      '',
      epBlocks.join('\n\n---\n\n'),
    ].join('\n'));
  }

  // Blogs
  if (blogs.length) {
    const postBlocks = blogs.map((post) => {
      const body = htmlToText(extractDivByClass(post.html, 'prose'), post.url);
      const header = [
        `### ${post.title}`,
        `- URL: ${SITE_URL}${post.url}`,
        `- Date: ${post.date}`,
        post.category ? `- Category: ${post.category}` : '',
        `- Reading time: ${post.minutes} min`,
        post.summary ? `- Summary: ${decodeHtmlEntities(post.summary)}` : '',
      ].filter(Boolean).join('\n');
      return body ? `${header}\n\n${body}` : header;
    });
    parts.push(`## Blogs (${blogs.length} posts, ${SITE_URL}/blogs/)\n\n${postBlocks.join('\n\n---\n\n')}`);
  }

  return parts.join('\n\n================================================================================\n\n') + '\n';
}

// ---------------------------------------------------------------- build

export async function build(opts = {}) {
  const verbose = opts.verbose ?? true;
  const outDir = opts.outDir ? path.resolve(ROOT, opts.outDir) : OUT;

  copySite(outDir);

  const blogs = scanCollection('blogs');
  const podcast = scanCollection('podcast');

  // blogs index
  {
    let page = read(path.join(ROOT, 'blogs', 'index.html'));
    page = replaceRegion(page, 'blogs-list', blogs.map(postRow).join('\n'));
    fs.writeFileSync(path.join(outDir, 'blogs', 'index.html'), page);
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
      fs.writeFileSync(path.join(outDir, 'podcast', 'index.html'), page);
      fs.writeFileSync(path.join(outDir, 'podcast', 'feed.xml'), podcastFeed(podcast));
    }
  }

  // about timelines (synced from resume repo's about.zh.json)
  let career = null;
  {
    const aboutSrc = path.join(ROOT, 'about', 'index.html');
    const careerSrc = path.join(ROOT, 'about', 'career.json');
    if (fs.existsSync(aboutSrc) && fs.existsSync(careerSrc)) {
      const rawCareer = read(careerSrc);
      if (/"phone"\s*:/.test(rawCareer)) {
        throw new Error('about/career.json must not contain a phone field');
      }
      career = JSON.parse(rawCareer);
      let page = read(aboutSrc);
      page = replaceRegion(page, 'experience', (career.experience || []).map(experienceItem).join('\n'));
      page = replaceRegion(page, 'education', (career.education || []).map(educationItem).join('\n'));
      fs.writeFileSync(path.join(outDir, 'about', 'index.html'), page);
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
      const dir = path.join(outDir, 'categories', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), categoryPage(name, items));
    }
  }

  // atom feed
  {
    const items = [...blogs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
    fs.writeFileSync(path.join(outDir, 'feed.xml'), atomFeed(items));
  }

  // llms.txt (full site + resume concatenation for AI agents)
  const resumeText = await fetchResumeText(opts);
  fs.writeFileSync(path.join(outDir, 'llms.txt'), buildLlmsTxt({ blogs, podcast, career, resumeText }));

  // old-link forwarder stubs (from each page's own legacy meta), plus the old
  // blog's own landing pages and former /writing/ URLs.
  {
    let stubs = 0;
    const writeStub = (oldPath, newUrl) => {
      const rel = oldPath.replace(/^\//, '').replace(/\/$/, '');
      const dir = path.join(outDir, rel);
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
    console.log(`built → ${outDir}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--watch') || process.argv.includes('-w')) {
    import('./dev.mjs');
  } else {
    build().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
}

