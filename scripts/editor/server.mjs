// Local HTTP server for the Writing WYSIWYG editor.
//
// Accepts rootDir, onBuild, and clientAssets as injected dependencies so the
// entire server seam is testable against isolated temp directories without
// touching the real site or running esbuild.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseManuscript,
  applyManuscriptUpdate,
  createManuscript,
} from './manuscript.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
};

const ASSET_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.mp3', '.mp4', '.pdf',
]);

const NEW_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function readMinutes(html) {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.match(/[A-Za-z0-9]+/g) || []).length;
  return Math.max(1, Math.round((cjk + words) / 400));
}

function isSafeSegment(seg) {
  if (!seg || seg === '.' || seg === '..') return false;
  if (seg.includes('/') || seg.includes('\\') || seg.includes('\0')) return false;
  return true;
}

function resolveWithin(baseDir, ...segments) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return resolvedTarget;
  }
  return null;
}

function sanitizeAssetFilename(rawName) {
  const base = path.basename(String(rawName || 'image.png'));
  const ext = path.extname(base).toLowerCase() || '.png';
  const stem = path.basename(base, path.extname(base))
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || `img-${Date.now()}`;
  return { stem, ext };
}

function uniqueFilename(dir, rawName) {
  const { stem, ext } = sanitizeAssetFilename(rawName);
  let candidate = `${stem}${ext}`;
  let idx = 2;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${stem}-${idx}${ext}`;
    idx++;
  }
  return candidate;
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
}

function editorShellHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <base id="post-base" href="/">
  <title>Writing Editor · 郑鹤</title>
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/css/site.css">
  <link rel="stylesheet" href="/__editor/app.css">
  <style id="post-local-styles"></style>
  <script>
    (function () {
      var stored = null;
      try { stored = localStorage.getItem('theme'); } catch (e) {}
      document.documentElement.setAttribute('data-theme', stored === 'dark' ? 'dark' : 'light');
    })();
  </script>
</head>
<body class="editor-body">
  <div id="editor-root"></div>
  <script type="module" src="/__editor/app.js"></script>
</body>
</html>
`;
}

export function createEditorServer({
  rootDir,
  onBuild = () => {},
  clientAssets = () => ({ js: '', css: '' }),
}) {
  const writingDir = path.join(rootDir, 'writing');

  function listPosts() {
    if (!fs.existsSync(writingDir)) return [];
    const posts = [];
    for (const entry of fs.readdirSync(writingDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pagePath = path.join(writingDir, entry.name, 'index.html');
      if (!fs.existsSync(pagePath)) continue;
      try {
        const html = fs.readFileSync(pagePath, 'utf8');
        const parsed = parseManuscript(html);
        posts.push({
          slug: entry.name,
          title: parsed.meta.title || entry.name,
          date: parsed.meta.date || '1970-01-01',
          category: parsed.meta.category || '',
          summary: parsed.meta.summary || '',
          mathjax: parsed.meta.mathjax,
          hasStyle: parsed.styles.length > 0,
          minutes: readMinutes(html),
        });
      } catch {
        // Skip malformed directories without crashing the listing
      }
    }
    posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
    return posts;
  }

  function listPostAssets(postDir) {
    if (!fs.existsSync(postDir)) return [];
    return fs.readdirSync(postDir, { withFileTypes: true })
      .filter((e) => e.isFile() && ASSET_EXTS.has(path.extname(e.name).toLowerCase()))
      .map((e) => e.name)
      .sort();
  }

  function resolvePostFile(rawSlug) {
    let slug;
    try {
      slug = decodeURIComponent(rawSlug);
    } catch {
      return null;
    }
    if (!isSafeSegment(slug)) return null;
    const postDir = resolveWithin(writingDir, slug);
    if (!postDir) return null;
    return { slug, postDir, indexPath: path.join(postDir, 'index.html') };
  }

  function serveStatic(res, baseDir, relPath) {
    let decoded;
    try {
      decoded = decodeURIComponent(relPath);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }
    const stripped = decoded.replace(/^\/+/, '');
    const target = resolveWithin(baseDir, stripped);
    if (!target || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      return sendText(res, 404, 'Not Found');
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(target).pipe(res);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Editor SPA shell
      if (method === 'GET' && (pathname === '/' || pathname === '/edit' || pathname.startsWith('/edit/'))) {
        return sendText(res, 200, editorShellHtml(), 'text/html; charset=utf-8');
      }

      // Bundled editor client assets
      if (method === 'GET' && pathname === '/__editor/app.js') {
        const assets = typeof clientAssets === 'function' ? await clientAssets() : clientAssets;
        return sendText(res, 200, assets.js, 'text/javascript; charset=utf-8');
      }
      if (method === 'GET' && pathname === '/__editor/app.css') {
        const assets = typeof clientAssets === 'function' ? await clientAssets() : clientAssets;
        return sendText(res, 200, assets.css, 'text/css; charset=utf-8');
      }

      // API: list posts
      if (method === 'GET' && pathname === '/__api/posts') {
        return sendJson(res, 200, { posts: listPosts() });
      }

      // API: create new post
      if (method === 'POST' && pathname === '/__api/posts') {
        const body = await readJsonBody(req);
        const slug = String(body.slug || '').trim().toLowerCase();
        if (!NEW_SLUG_RE.test(slug)) {
          return sendJson(res, 400, { error: 'Slug must be lowercase kebab-case (a-z, 0-9, hyphens).' });
        }
        const postDir = resolveWithin(writingDir, slug);
        if (!postDir) return sendJson(res, 400, { error: 'Invalid slug' });
        const indexPath = path.join(postDir, 'index.html');
        if (fs.existsSync(indexPath)) {
          return sendJson(res, 409, { error: `Post "${slug}" already exists.` });
        }
        const title = String(body.title || '').trim() || slug;
        const date = String(body.date || new Date().toISOString().slice(0, 10)).trim();
        const category = String(body.category || '').trim();
        const summary = String(body.summary || '').trim();
        const mathjax = Boolean(body.mathjax);

        fs.mkdirSync(postDir, { recursive: true });
        const html = createManuscript({
          title,
          date,
          category,
          summary,
          mathjax,
          proseHtml: '<p></p>',
        });
        fs.writeFileSync(indexPath, html, 'utf8');
        await onBuild();
        return sendJson(res, 201, { ok: true, slug });
      }

      // API: post asset upload
      const assetMatch = pathname.match(/^\/__api\/posts\/([^/]+)\/assets$/);
      if (method === 'POST' && assetMatch) {
        const resolved = resolvePostFile(assetMatch[1]);
        if (!resolved || !fs.existsSync(resolved.postDir)) {
          return sendJson(res, 404, { error: 'Post not found' });
        }
        const body = await readJsonBody(req);
        if (!body.dataBase64) {
          return sendJson(res, 400, { error: 'Missing dataBase64' });
        }
        const filename = uniqueFilename(resolved.postDir, body.filename || 'image.png');
        const dest = resolveWithin(resolved.postDir, filename);
        if (!dest) return sendJson(res, 400, { error: 'Invalid filename' });
        fs.writeFileSync(dest, Buffer.from(body.dataBase64, 'base64'));
        return sendJson(res, 201, {
          ok: true,
          filename,
          src: `./${filename}`,
          assets: listPostAssets(resolved.postDir),
        });
      }

      // API: live unsaved preview HTML (does not mutate disk)
      const previewMatch = pathname.match(/^\/__api\/posts\/([^/]+)\/preview$/);
      if (method === 'POST' && previewMatch) {
        const resolved = resolvePostFile(previewMatch[1]);
        if (!resolved || !fs.existsSync(resolved.indexPath)) {
          return sendText(res, 404, 'Post not found');
        }
        const body = await readJsonBody(req);
        const original = fs.readFileSync(resolved.indexPath, 'utf8');
        let rendered = applyManuscriptUpdate(original, {
          meta: body.meta || {},
          proseHtml: typeof body.proseHtml === 'string' ? body.proseHtml : undefined,
        });
        const baseHref = `/writing/${encodeURIComponent(resolved.slug)}/`;
        rendered = rendered.replace(
          /<head([^>]*)>/i,
          (m) => `${m}\n  <base href="${baseHref}">`,
        );
        // Avoid triggering external giscus.app iframe inside opaque-origin srcdoc preview
        rendered = rendered.replace(
          /<div\s+class="post-comments">/i,
          '<div class="post-comments-preview" style="max-width:720px;margin:0 auto;padding:20px 0 90px;border-top:1px solid var(--line);">',
        );
        return sendText(res, 200, rendered, 'text/html; charset=utf-8');
      }

      // API: load or save a single post
      const postMatch = pathname.match(/^\/__api\/posts\/([^/]+)$/);
      if (postMatch) {
        const resolved = resolvePostFile(postMatch[1]);
        if (!resolved || !fs.existsSync(resolved.indexPath)) {
          return sendJson(res, 404, { error: 'Post not found' });
        }

        if (method === 'GET') {
          const html = fs.readFileSync(resolved.indexPath, 'utf8');
          const parsed = parseManuscript(html);
          return sendJson(res, 200, {
            slug: resolved.slug,
            meta: parsed.meta,
            styles: parsed.styles,
            proseHtml: parsed.proseHtml,
            assets: listPostAssets(resolved.postDir),
            minutes: readMinutes(html),
          });
        }

        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const original = fs.readFileSync(resolved.indexPath, 'utf8');
          const updated = applyManuscriptUpdate(original, {
            meta: body.meta || {},
            proseHtml: typeof body.proseHtml === 'string' ? body.proseHtml : undefined,
          });
          fs.writeFileSync(resolved.indexPath, updated, 'utf8');
          await onBuild();
          return sendJson(res, 200, {
            ok: true,
            slug: resolved.slug,
            minutes: readMinutes(updated),
            builtAt: new Date().toISOString(),
          });
        }
      }

      // Static: /assets/*
      if (method === 'GET' && pathname.startsWith('/assets/')) {
        return serveStatic(res, path.join(rootDir, 'assets'), pathname.slice('/assets/'.length));
      }

      // Static: /writing/* (images, GIFs, audio, etc.)
      if (method === 'GET' && pathname.startsWith('/writing/')) {
        return serveStatic(res, writingDir, pathname.slice('/writing/'.length));
      }

      sendText(res, 404, 'Not Found');
    } catch (err) {
      const code = err?.statusCode || 500;
      sendJson(res, code, { error: err?.message || 'Internal Server Error' });
    }
  });
}
