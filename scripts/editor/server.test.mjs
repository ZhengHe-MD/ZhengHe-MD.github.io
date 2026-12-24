#!/usr/bin/env node
// Integration tests for scripts/editor/server.mjs against an isolated temp repo.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createEditorServer } from './server.mjs';
import { createManuscript, parseManuscript } from './manuscript.mjs';

describe('editor HTTP server', () => {
  let tmpRoot;
  let server;
  let baseUrl;
  let buildCount = 0;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-editor-test-'));
    fs.mkdirSync(path.join(tmpRoot, 'writing', 'alpha-post'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'writing', 'beta-post'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'assets', 'css'), { recursive: true });

    fs.writeFileSync(path.join(tmpRoot, 'assets', 'css', 'site.css'), 'body { color: #222; }');
    fs.writeFileSync(path.join(tmpRoot, 'writing', 'alpha-post', 'diagram.gif'), Buffer.from('GIF89a'));

    const alphaHtml = createManuscript({
      title: 'Alpha Essay',
      date: '2026-12-20',
      category: '思考',
      summary: 'Alpha summary',
      proseHtml: '<p>Hello alpha.</p><figure class="sketch"><img src="./diagram.gif" alt="d"></figure>',
    });
    fs.writeFileSync(path.join(tmpRoot, 'writing', 'alpha-post', 'index.html'), alphaHtml);

    const betaHtml = createManuscript({
      title: 'Beta Essay',
      date: '2026-12-24',
      category: '实践',
      summary: 'Beta summary',
      mathjax: true,
      proseHtml: '<p>Formula $x^2$.</p>',
    });
    fs.writeFileSync(path.join(tmpRoot, 'writing', 'beta-post', 'index.html'), betaHtml);

    server = createEditorServer({
      rootDir: tmpRoot,
      onBuild: () => { buildCount += 1; },
      clientAssets: () => ({ js: 'console.log("ok");', css: '.ed{}' }),
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('lists writing posts sorted by date descending', async () => {
    const res = await fetch(`${baseUrl}/__api/posts`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.posts.length, 2);
    assert.equal(body.posts[0].slug, 'beta-post');
    assert.equal(body.posts[1].slug, 'alpha-post');
    assert.equal(body.posts[0].mathjax, true);
  });

  it('loads a single post with metadata, proseHtml, and local image assets', async () => {
    const res = await fetch(`${baseUrl}/__api/posts/alpha-post`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.slug, 'alpha-post');
    assert.equal(body.meta.title, 'Alpha Essay');
    assert.deepEqual(body.assets, ['diagram.gif']);
    assert.match(body.proseHtml, /diagram\.gif/);
  });

  it('saves updates to disk and triggers site rebuild', async () => {
    const beforeBuilds = buildCount;
    const res = await fetch(`${baseUrl}/__api/posts/alpha-post`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        meta: {
          title: 'Alpha Revised',
          date: '2026-12-21',
          category: '实践',
          summary: 'Updated summary',
          mathjax: false,
        },
        proseHtml: '<p>Revised paragraph.</p>',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(buildCount, beforeBuilds + 1);

    const disk = fs.readFileSync(path.join(tmpRoot, 'writing', 'alpha-post', 'index.html'), 'utf8');
    const parsed = parseManuscript(disk);
    assert.equal(parsed.meta.title, 'Alpha Revised');
    assert.equal(parsed.meta.category, '实践');
    assert.match(parsed.proseHtml, /Revised paragraph/);
  });

  it('creates a new post, rejects duplicate or invalid slugs, and triggers rebuild', async () => {
    const beforeBuilds = buildCount;
    const res = await fetch(`${baseUrl}/__api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'gamma-notes',
        title: 'Gamma Notes',
        date: '2026-12-24',
        category: '思考',
        summary: 'Short note',
      }),
    });
    assert.equal(res.status, 201);
    assert.equal(buildCount, beforeBuilds + 1);
    assert.ok(fs.existsSync(path.join(tmpRoot, 'writing', 'gamma-notes', 'index.html')));

    // Duplicate rejected
    const dup = await fetch(`${baseUrl}/__api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'gamma-notes', title: 'Dup' }),
    });
    assert.equal(dup.status, 409);

    // Invalid slug rejected
    const bad = await fetch(`${baseUrl}/__api/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: '../escape', title: 'Bad' }),
    });
    assert.equal(bad.status, 400);
  });

  it('uploads image assets into writing/<slug>/ and deduplicates filenames', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const res1 = await fetch(`${baseUrl}/__api/posts/gamma-notes/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'shot 1.png',
        dataBase64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(res1.status, 201);
    const body1 = await res1.json();
    assert.equal(body1.filename, 'shot-1.png');
    assert.equal(body1.src, './shot-1.png');
    assert.deepEqual(
      fs.readFileSync(path.join(tmpRoot, 'writing', 'gamma-notes', 'shot-1.png')),
      pngBytes,
    );

    // Second upload with same name deduplicates
    const res2 = await fetch(`${baseUrl}/__api/posts/gamma-notes/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'shot 1.png',
        dataBase64: pngBytes.toString('base64'),
      }),
    });
    assert.equal(res2.status, 201);
    const body2 = await res2.json();
    assert.equal(body2.filename, 'shot-1-2.png');
  });

  it('renders unsaved preview HTML with base href without mutating disk', async () => {
    const res = await fetch(`${baseUrl}/__api/posts/beta-post/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        meta: { title: 'Unsaved Preview', date: '2026-12-24', category: '思考', summary: 'S', mathjax: true },
        proseHtml: '<p>Preview $$E=mc^2$$.</p>',
      }),
    });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<base href="\/writing\/beta-post\/">/);
    assert.match(html, /Unsaved Preview/);
    assert.match(html, /Preview \$\$E=mc\^2\$\$\./);

    // Disk file remains untouched
    const disk = fs.readFileSync(path.join(tmpRoot, 'writing', 'beta-post', 'index.html'), 'utf8');
    assert.match(disk, /Beta Essay/);
  });

  it('serves static /assets and /writing/<slug> files safely', async () => {
    const css = await fetch(`${baseUrl}/assets/css/site.css`);
    assert.equal(css.status, 200);
    assert.match(await css.text(), /color: #222/);

    const gif = await fetch(`${baseUrl}/writing/alpha-post/diagram.gif`);
    assert.equal(gif.status, 200);
    assert.equal(gif.headers.get('content-type'), 'image/gif');

    const traversal = await fetch(`${baseUrl}/writing/..%2F..%2Fetc/passwd`);
    assert.equal(traversal.status, 404);
  });
});
