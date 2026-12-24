// Pure round-trip module for Writing manuscripts (writing/<slug>/index.html).
//
// Owns all knowledge of how standalone HTML essays store metadata, page-local
// styles, and <div class="prose"> markup, so callers (the local editor server
// and tests) never parse or regex-patch HTML themselves.

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function unescapeHtml(str) {
  return String(str ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function readMeta(html, name) {
  const re1 = new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 'i');
  const m1 = html.match(re1);
  if (m1) return unescapeHtml(m1[1]);
  const re2 = new RegExp(`<meta\\s+content="([^"]*)"\\s+name="${name}"`, 'i');
  const m2 = html.match(re2);
  return m2 ? unescapeHtml(m2[1]) : null;
}

function readTitle(html) {
  const m = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (m) {
    return unescapeHtml(m[1].replace(/\s*·\s*(郑鹤|白鹤札记)\s*$/, '').trim());
  }
  const h1 = html.match(/<h1\s+class="title">([\s\S]*?)<\/h1>/i);
  return h1 ? unescapeHtml(h1[1].trim()) : '';
}

function extractHeadStyles(html) {
  const headMatch = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (!headMatch) return [];
  const styles = [];
  for (const m of headMatch[1].matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    styles.push(m[1]);
  }
  return styles;
}

const PROSE_RE = /([ \t]*)(<div\s+class="prose">)([\s\S]*?)([ \t]*<\/div>\s*<\/article>)/i;

export function parseManuscript(html) {
  const proseMatch = html.match(PROSE_RE);
  if (!proseMatch) {
    throw new Error('Could not locate <div class="prose">...</div></article> in manuscript');
  }

  return {
    meta: {
      title: readTitle(html),
      date: readMeta(html, 'date') || '',
      category: readMeta(html, 'category') || '',
      summary: readMeta(html, 'summary') ?? readMeta(html, 'description') ?? '',
      mathjax: readMeta(html, 'mathjax') === 'true',
      legacy: readMeta(html, 'legacy') || '',
    },
    styles: extractHeadStyles(html),
    proseHtml: proseMatch[3].trim(),
  };
}

/**
 * Splits raw inner HTML of .prose into top-level nodes while respecting nested
 * tags and never mutating <pre>, <script>, <style>, or comment contents.
 */
function splitTopLevelBlocks(html) {
  const blocks = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    // Skip inter-block whitespace
    while (i < len && /\s/.test(html[i])) i++;
    if (i >= len) break;

    if (html[i] !== '<') {
      // Loose text node up to the next tag
      const start = i;
      while (i < len && html[i] !== '<') i++;
      const text = html.slice(start, i).trim();
      if (text) blocks.push(text);
      continue;
    }

    // HTML comment
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const stop = end === -1 ? len : end + 3;
      blocks.push(html.slice(i, stop));
      i = stop;
      continue;
    }

    // Element open tag
    const start = i;
    const tagMatch = html.slice(i).match(/^<([a-zA-Z][a-zA-Z0-9-]*)\b/);
    if (!tagMatch) {
      // Malformed '<', consume one char safely
      i++;
      continue;
    }

    const rootTag = tagMatch[1].toLowerCase();
    // Advance past opening tag (respecting quoted attribute values)
    let j = advancePastTag(html, i);
    const selfClosing = html.slice(i, j).trimEnd().endsWith('/>');

    if (selfClosing || VOID_TAGS.has(rootTag)) {
      blocks.push(html.slice(start, j));
      i = j;
      continue;
    }

    // Walk nested tags of the same name until matching close tag
    let depth = 1;
    while (j < len && depth > 0) {
      const nextLt = html.indexOf('<', j);
      if (nextLt === -1) {
        j = len;
        break;
      }
      if (html.startsWith('<!--', nextLt)) {
        const cEnd = html.indexOf('-->', nextLt + 4);
        j = cEnd === -1 ? len : cEnd + 3;
        continue;
      }
      const closeMatch = html.slice(nextLt).match(/^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/);
      if (closeMatch) {
        if (closeMatch[1].toLowerCase() === rootTag) depth--;
        j = nextLt + closeMatch[0].length;
        continue;
      }
      const openMatch = html.slice(nextLt).match(/^<([a-zA-Z][a-zA-Z0-9-]*)\b/);
      if (openMatch) {
        const tagEnd = advancePastTag(html, nextLt);
        const tagName = openMatch[1].toLowerCase();
        const isSelf = html.slice(nextLt, tagEnd).trimEnd().endsWith('/>');
        if (tagName === rootTag && !isSelf && !VOID_TAGS.has(tagName)) {
          depth++;
        }
        j = tagEnd;
        continue;
      }
      j = nextLt + 1;
    }

    blocks.push(html.slice(start, j));
    i = j;
  }

  return blocks;
}

function advancePastTag(html, start) {
  let j = start + 1;
  let quote = null;
  while (j < html.length) {
    const ch = html[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return j + 1;
    }
    j++;
  }
  return html.length;
}

function reindentBlock(block, baseIndent) {
  if (!block.includes('\n')) {
    return `${baseIndent}${block}`;
  }
  const lines = block.split('\n');
  // Find minimum indentation of non-empty lines after the first line
  let minIndent = Infinity;
  for (let idx = 1; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!line.trim()) continue;
    const m = line.match(/^([ \t]*)/);
    minIndent = Math.min(minIndent, m[1].length);
  }
  if (!Number.isFinite(minIndent)) minIndent = 0;

  return lines
    .map((line, idx) => {
      if (idx === 0) return `${baseIndent}${line.trimStart()}`;
      if (!line.trim()) return '';
      return `${baseIndent}${line.slice(minIndent)}`;
    })
    .join('\n');
}

export function formatProseHtml(rawProseHtml, baseIndent = '        ') {
  const trimmed = String(rawProseHtml ?? '').trim();
  if (!trimmed) return '';

  // Protect <pre>, <script>, <style> regions verbatim so internal whitespace/newlines
  // are never touched by block splitting or indentation normalization.
  const preserved = [];
  const protectedHtml = trimmed.replace(
    /<(pre|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,
    (match) => {
      const token = `\u0000KEEP_${preserved.length}\u0000`;
      preserved.push(match);
      return token;
    },
  );

  // Split into top-level blocks. Because placeholders are bare tokens when <pre>
  // is itself a top-level block, we wrap top-level placeholders temporarily as
  // self-closing tags so splitTopLevelBlocks isolates each one cleanly.
  const tagified = protectedHtml.replace(/\u0000KEEP_(\d+)\u0000/g, '<x-keep-$1 />');
  const blocks = splitTopLevelBlocks(tagified);

  const restore = (s) =>
    s.replace(/<x-keep-(\d+)\s*\/>/g, (_, idx) => preserved[Number(idx)]);

  return blocks
    .map((block) => restore(reindentBlock(block.trim(), baseIndent)))
    .join('\n\n');
}

function detectHeadIndent(html) {
  const m = html.match(/\n([ \t]*)<meta\s+name="date"/i)
    || html.match(/\n([ \t]*)<title>/i);
  return m ? m[1] : '  ';
}

function upsertMeta(html, name, value, { after = 'date', headIndent = '  ' } = {}) {
  const existingRe = new RegExp(`[ \\t]*<meta\\s+name="${name}"\\s+content="[^"]*"\\s*\\/?>\\r?\\n?`, 'i');
  if (!value) {
    return html.replace(existingRe, '');
  }
  const tag = `<meta name="${name}" content="${escapeHtml(value)}">`;
  const replaceOnlyRe = new RegExp(`(<meta\\s+name="${name}"\\s+content=")[^"]*(")`, 'i');
  if (replaceOnlyRe.test(html)) {
    return html.replace(replaceOnlyRe, (_, pre, post) => `${pre}${escapeHtml(value)}${post}`);
  }
  // Insert after anchor meta tag or before </head>
  const anchorRe = new RegExp(`(<meta\\s+name="${after}"[^>]*>)`, 'i');
  if (anchorRe.test(html)) {
    return html.replace(anchorRe, (match) => `${match}\n${headIndent}${tag}`);
  }
  return html.replace(/<\/head>/i, (match) => `${headIndent}${tag}\n${match}`);
}

export function applyManuscriptUpdate(originalHtml, { meta = {}, proseHtml }) {
  let html = originalHtml;
  const headIndent = detectHeadIndent(html);

  const title = meta.title ?? '';
  const date = meta.date ?? '';
  const category = (meta.category ?? '').trim();
  const summary = meta.summary ?? '';
  const mathjax = Boolean(meta.mathjax);

  // 1. <title> and <h1 class="title">
  if (title) {
    html = html.replace(
      /<title>[\s\S]*?<\/title>/i,
      () => `<title>${escapeHtml(title)} · 郑鹤</title>`,
    );
    html = html.replace(
      /<h1\s+class="title">[\s\S]*?<\/h1>/i,
      () => `<h1 class="title">${escapeHtml(title)}</h1>`,
    );
  }

  // 2. <meta> tags
  html = upsertMeta(html, 'date', date, { after: 'viewport', headIndent });
  html = upsertMeta(html, 'category', category, { after: 'date', headIndent });
  html = upsertMeta(html, 'summary', summary, { after: category ? 'category' : 'date', headIndent });
  html = upsertMeta(html, 'mathjax', mathjax ? 'true' : '', { after: 'summary', headIndent });
  html = upsertMeta(html, 'description', summary, { after: mathjax ? 'mathjax' : 'summary', headIndent });

  // 3. Body .meta-line (category chip + date)
  html = html.replace(
    /(<div\s+class="meta-line">)([\s\S]*?)(<\/div>)/i,
    (_, open, inner, close) => {
      const lineIndentMatch = inner.match(/\n([ \t]*)</);
      const itemIndent = lineIndentMatch ? lineIndentMatch[1] : '        ';
      const closeIndentMatch = inner.match(/\n([ \t]*)$/);
      const closeIndent = closeIndentMatch ? closeIndentMatch[1] : '      ';
      const parts = [];
      if (category) {
        parts.push(`${itemIndent}<a class="chip cat" href="/categories/${encodeURIComponent(category)}/">${escapeHtml(category)}</a>`);
      }
      if (date) {
        parts.push(`${itemIndent}<span class="when">${escapeHtml(date)}</span>`);
      }
      return `${open}\n${parts.join('\n')}\n${closeIndent}${close}`;
    },
  );

  // 4. <div class="prose">...</div></article>
  if (typeof proseHtml === 'string') {
    const proseMatch = html.match(PROSE_RE);
    if (!proseMatch) {
      throw new Error('Could not locate <div class="prose">...</div></article> in manuscript');
    }
    const outerIndent = proseMatch[1];
    const blockIndent = `${outerIndent}  `;
    const formatted = formatProseHtml(proseHtml, blockIndent);
    const bodySection = formatted ? `\n${formatted}\n` : '\n';
    html = html.replace(
      PROSE_RE,
      (_, indent, open, _oldBody, close) => `${indent}${open}${bodySection}${close}`,
    );
  }

  return html;
}

export function createManuscript({
  title,
  date = new Date().toISOString().slice(0, 10),
  category = '',
  summary = '',
  mathjax = false,
  proseHtml = '<p></p>',
}) {
  const cat = (category || '').trim();
  const metaLines = [
    `  <meta name="date" content="${escapeHtml(date)}">`,
  ];
  if (cat) {
    metaLines.push(`  <meta name="category" content="${escapeHtml(cat)}">`);
  }
  metaLines.push(`  <meta name="summary" content="${escapeHtml(summary)}">`);
  if (mathjax) {
    metaLines.push(`  <meta name="mathjax" content="true">`);
  }
  metaLines.push(`  <meta name="description" content="${escapeHtml(summary)}">`);

  const metaLineItems = [];
  if (cat) {
    metaLineItems.push(`        <a class="chip cat" href="/categories/${encodeURIComponent(cat)}/">${escapeHtml(cat)}</a>`);
  }
  metaLineItems.push(`        <span class="when">${escapeHtml(date)}</span>`);

  const formattedProse = formatProseHtml(proseHtml, '        ');
  const proseSection = formattedProse ? `\n${formattedProse}\n      ` : '\n      ';

  return `<!DOCTYPE html>
<html lang="zh-CN">

<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · 郑鹤</title>
${metaLines.join('\n')}
  <link rel="stylesheet" href="/assets/css/site.css">
  <link rel="alternate" type="application/atom+xml" title="郑鹤 · ZhengHe" href="/feed.xml">
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
  <script src="/assets/js/site.js"></script>
</head>

<body>
  <site-nav active="writing"></site-nav>

  <main class="container">
    <article class="post">
      <a class="back" href="/writing/">← 写作</a>
      <div class="meta-line">
${metaLineItems.join('\n')}
      </div>
      <h1 class="title">${escapeHtml(title)}</h1>
      <div class="prose">${proseSection}</div>
    </article>
    <div class="post-comments">
      <div class="label">COMMENTS · GISCUS</div>
      <div class="giscus-placeholder">giscus · GitHub Discussions</div>
    </div>
  </main>

  <site-footer></site-footer>
</body>

</html>
`;
}
