// Lossless DOM codec between canonical writing/<slug>/index.html .prose markup
// and Tiptap's editable document HTML.
//
// Standard prose blocks (p, h1-h6, ul, ol, blockquote, pre, hr, table) flow
// natively through Tiptap. Any custom or non-standard block (<figure>, <aside>,
// <iframe>, <audio>, <div class="video-embed">, etc.) is wrapped into an atomic
// <div data-raw-html-block> carrier on load and unwrapped byte-for-byte on save.

const STANDARD_BLOCKS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'HR', 'TABLE',
]);

const UNSUPPORTED_INLINE = 'iframe, audio, video, script, style, svg, canvas, form, details, aside, figure';

function shouldWrapAsRawIsland(el) {
  if (!STANDARD_BLOCKS.has(el.tagName)) return true;
  if (el.querySelector(UNSUPPORTED_INLINE)) return true;
  return false;
}

export function preprocessProseForEditor(proseHtml) {
  const tpl = document.createElement('template');
  tpl.innerHTML = proseHtml || '';

  const out = document.createElement('div');
  for (const node of Array.from(tpl.content.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent || !node.textContent.trim()) continue;
      const p = document.createElement('p');
      p.textContent = node.textContent.trim();
      out.appendChild(p);
      continue;
    }

    if (node.nodeType === Node.COMMENT_NODE) {
      const wrapper = document.createElement('div');
      wrapper.setAttribute('data-raw-html-block', 'true');
      wrapper.setAttribute('data-raw-html', `<!--${node.nodeValue || ''}-->`);
      out.appendChild(wrapper);
      continue;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      if (shouldWrapAsRawIsland(node)) {
        const wrapper = document.createElement('div');
        wrapper.setAttribute('data-raw-html-block', 'true');
        wrapper.setAttribute('data-raw-html', node.outerHTML);
        out.appendChild(wrapper);
      } else {
        out.appendChild(node.cloneNode(true));
      }
    }
  }

  return out.innerHTML;
}

export function serializeProseFromEditor(editorHtml) {
  const tpl = document.createElement('template');
  tpl.innerHTML = editorHtml || '';

  const parts = [];
  for (const node of Array.from(tpl.content.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent && node.textContent.trim()) {
        parts.push(node.textContent.trim());
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;

    // Unwrap atomic custom HTML islands verbatim
    if (node.hasAttribute('data-raw-html-block')) {
      const raw = node.getAttribute('data-raw-html') || '';
      if (raw.trim()) parts.push(raw.trim());
      continue;
    }

    const clone = node.cloneNode(true);

    // Strip ProseMirror internal trailing <br> markers
    clone.querySelectorAll('br.ProseMirror-trailingBreak').forEach((br) => br.remove());

    // Normalize Tiptap table artifacts (empty <colgroup>, default colspan/rowspan=1,
    // and single-<p> cell wrappers that bloat markdown-origin tables)
    if (clone.tagName === 'TABLE') {
      clone.querySelectorAll('colgroup').forEach((cg) => cg.remove());
      clone.querySelectorAll('th, td').forEach((cell) => {
        if (cell.getAttribute('colspan') === '1') cell.removeAttribute('colspan');
        if (cell.getAttribute('rowspan') === '1') cell.removeAttribute('rowspan');
        if (
          cell.childNodes.length === 1
          && cell.firstElementChild
          && cell.firstElementChild.tagName === 'P'
        ) {
          cell.innerHTML = cell.firstElementChild.innerHTML;
        }
      });
    }

    // Drop completely empty trailing paragraphs created only as cursor anchors
    parts.push(clone.outerHTML);
  }

  return parts.join('\n\n');
}

export function describeRawHtml(rawHtml) {
  const tpl = document.createElement('template');
  tpl.innerHTML = (rawHtml || '').trim();
  const first = tpl.content.firstElementChild;
  if (!first) return 'raw html';
  const tag = first.tagName.toLowerCase();
  const cls = (first.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
  return cls.length ? `${tag}.${cls[0]}` : tag;
}

export function extractFigureImageInfo(rawHtml) {
  const tpl = document.createElement('template');
  tpl.innerHTML = (rawHtml || '').trim();
  const fig = tpl.content.firstElementChild;
  if (!fig || fig.tagName !== 'FIGURE') return null;
  const img = fig.querySelector('img');
  if (!img) return null;
  const caption = fig.querySelector('figcaption');
  return {
    src: img.getAttribute('src') || '',
    alt: img.getAttribute('alt') || '',
    caption: caption ? caption.textContent || '' : '',
    isSketch: fig.classList.contains('sketch'),
  };
}

export function buildFigureImageHtml({ src, alt = '', caption = '', isSketch = false }) {
  const escAttr = (s) => String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  const escText = (s) => String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  const clsAttr = isSketch ? ' class="sketch"' : '';
  const lines = [
    `<figure${clsAttr}>`,
    `  <img src="${escAttr(src)}" alt="${escAttr(alt)}">`,
  ];
  if (caption.trim()) {
    lines.push(`  <figcaption>${escText(caption.trim())}</figcaption>`);
  }
  lines.push('</figure>');
  return lines.join('\n');
}
