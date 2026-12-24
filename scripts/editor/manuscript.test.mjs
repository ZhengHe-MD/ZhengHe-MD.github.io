#!/usr/bin/env node
// Round-trip tests for scripts/editor/manuscript.mjs.
// Covers parsing, surgical metadata/prose updates, <pre>-safe formatting,
// new manuscript scaffolding, and lossless round-trip across all real
// writing/<slug>/index.html posts in this repository.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseManuscript,
  applyManuscriptUpdate,
  createManuscript,
  formatProseHtml,
} from './manuscript.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">

<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>示例文章 &amp; 思考 · 郑鹤</title>
  <meta name="date" content="2026-12-24">
  <meta name="category" content="思考">
  <meta name="summary" content="这是一段 &quot;摘要&quot;。">
  <meta name="legacy" content="/blog/2026/12/24/sample/">
  <meta name="description" content="这是一段 &quot;摘要&quot;。">
  <link rel="stylesheet" href="/assets/css/site.css">
  <link rel="alternate" type="application/atom+xml" title="郑鹤 · ZhengHe" href="/feed.xml">
  <link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
  <script src="/assets/js/site.js"></script>
  <style>
    .prose figure.sketch { margin: 34px 0 38px; }
  </style>
</head>

<body>
  <site-nav active="writing"></site-nav>

  <main class="container">
    <article class="post">
      <a class="back" href="/writing/">← 写作</a>
      <div class="meta-line">
        <a class="chip cat" href="/categories/%E6%80%9D%E8%80%83/">思考</a>
        <span class="when">2026-12-24</span>
      </div>
      <h1 class="title">示例文章 &amp; 思考</h1>
      <div class="prose">
        <p>第一段正文。</p>

        <figure class="sketch">
          <img src="./01.gif" alt="示意图">
        </figure>
      </div>
    </article>
    <div class="post-comments">
      <div class="label">COMMENTS · GISCUS</div>
      <div class="giscus-placeholder">giscus · GitHub Discussions</div>
    </div>
  </main>

  <site-footer></site-footer>
</body>

</html>`;

describe('manuscript round-trip', () => {
  it('parses metadata, unescaped entities, page-local styles, and prose HTML', () => {
    const parsed = parseManuscript(SAMPLE_HTML);
    assert.equal(parsed.meta.title, '示例文章 & 思考');
    assert.equal(parsed.meta.date, '2026-12-24');
    assert.equal(parsed.meta.category, '思考');
    assert.equal(parsed.meta.summary, '这是一段 "摘要"。');
    assert.equal(parsed.meta.legacy, '/blog/2026/12/24/sample/');
    assert.equal(parsed.meta.mathjax, false);
    assert.equal(parsed.styles.length, 1);
    assert.match(parsed.styles[0], /\.prose figure\.sketch/);
    assert.match(parsed.proseHtml, /<p>第一段正文。<\/p>/);
    assert.match(parsed.proseHtml, /<figure class="sketch">/);
  });

  it('updates metadata and prose surgically while preserving head, style, legacy, nav, footer, comments', () => {
    const updated = applyManuscriptUpdate(SAMPLE_HTML, {
      meta: {
        title: '新标题 <测试>',
        date: '2026-12-25',
        category: '实践',
        summary: '新的摘要 & 说明',
        mathjax: true,
      },
      proseHtml: '<p>改写后的段落。</p><h2>小节</h2><figure class="sketch"><img src="./01.gif" alt="示意图"></figure>',
    });

    // Preserved untouched elements
    assert.match(updated, /<meta name="legacy" content="\/blog\/2026\/12\/24\/sample\/">/);
    assert.match(updated, /<style>\s*\.prose figure\.sketch \{ margin: 34px 0 38px; \}\s*<\/style>/);
    assert.match(updated, /<site-nav active="writing"><\/site-nav>/);
    assert.match(updated, /<div class="giscus-placeholder">giscus · GitHub Discussions<\/div>/);
    assert.match(updated, /<site-footer><\/site-footer>/);

    // Synced fields
    assert.match(updated, /<title>新标题 &lt;测试&gt; · 郑鹤<\/title>/);
    assert.match(updated, /<h1 class="title">新标题 &lt;测试&gt;<\/h1>/);
    assert.match(updated, /<meta name="date" content="2026-12-25">/);
    assert.match(updated, /<span class="when">2026-12-25<\/span>/);
    assert.match(updated, /<meta name="category" content="实践">/);
    assert.match(updated, /<a class="chip cat" href="\/categories\/%E5%AE%9E%E8%B7%B5\/">实践<\/a>/);
    assert.match(updated, /<meta name="summary" content="新的摘要 &amp; 说明">/);
    assert.match(updated, /<meta name="description" content="新的摘要 &amp; 说明">/);
    assert.match(updated, /<meta name="mathjax" content="true">/);

    // Round-trip re-parse
    const reparsed = parseManuscript(updated);
    assert.equal(reparsed.meta.title, '新标题 <测试>');
    assert.equal(reparsed.meta.date, '2026-12-25');
    assert.equal(reparsed.meta.category, '实践');
    assert.equal(reparsed.meta.summary, '新的摘要 & 说明');
    assert.equal(reparsed.meta.mathjax, true);
    assert.equal(reparsed.meta.legacy, '/blog/2026/12/24/sample/');
  });

  it('removes category chip/meta when cleared and removes mathjax meta when toggled off', () => {
    const withMath = applyManuscriptUpdate(SAMPLE_HTML, {
      meta: { title: 'A', date: '2026-12-24', category: '思考', summary: 'S', mathjax: true },
      proseHtml: '<p>Hi</p>',
    });
    assert.match(withMath, /<meta name="mathjax" content="true">/);

    const cleared = applyManuscriptUpdate(withMath, {
      meta: { title: 'A', date: '2026-12-24', category: '', summary: 'S', mathjax: false },
      proseHtml: '<p>Hi</p>',
    });
    assert.doesNotMatch(cleared, /<meta name="mathjax"/);
    assert.doesNotMatch(cleared, /<meta name="category"/);
    assert.doesNotMatch(cleared, /class="chip cat"/);

    // Re-adding category works cleanly
    const readded = applyManuscriptUpdate(cleared, {
      meta: { title: 'A', date: '2026-12-24', category: '思考', summary: 'S', mathjax: false },
      proseHtml: '<p>Hi</p>',
    });
    assert.match(readded, /<meta name="category" content="思考">/);
    assert.match(readded, /<a class="chip cat" href="\/categories\/%E6%80%9D%E8%80%83\/">思考<\/a>/);
  });

  it('formats prose with clean indentation and blank lines while preserving <pre> whitespace verbatim', () => {
    const raw = '<p>段落一</p><h2>标题</h2><pre><code class="language-go">func main() {\n\tfmt.Println("hello")\n\n    // indented\n}</code></pre><p>段落二</p>';
    const formatted = formatProseHtml(raw, '        ');
    assert.match(formatted, /^        <p>段落一<\/p>\n\n        <h2>标题<\/h2>\n\n        <pre><code class="language-go">func main\(\) \{\n\tfmt\.Println\("hello"\)\n\n    \/\/ indented\n\}<\/code><\/pre>\n\n        <p>段落二<\/p>$/);
  });

  it('scaffolds a new standalone manuscript that satisfies the site contract', () => {
    const html = createManuscript({
      title: '一篇新文章',
      date: '2026-12-24',
      category: '思考',
      summary: '文章摘要',
      mathjax: false,
      proseHtml: '<p>开始写作。</p>',
    });
    const parsed = parseManuscript(html);
    assert.equal(parsed.meta.title, '一篇新文章');
    assert.equal(parsed.meta.date, '2026-12-24');
    assert.equal(parsed.meta.category, '思考');
    assert.equal(parsed.meta.summary, '文章摘要');
    assert.equal(parsed.meta.mathjax, false);
    assert.match(html, /<site-nav active="writing"><\/site-nav>/);
    assert.match(html, /<site-footer><\/site-footer>/);
    assert.match(html, /<link rel="stylesheet" href="\/assets\/css\/site\.css">/);
  });

  it('preserves MathJax $$ and $& sequences verbatim during updates', () => {
    const mathProse = '<p>假设速度为 $v_1$ 和 $v_2$，费用 $100。</p><p>$$\nC(t(v_2 - v_1))\n$$</p><p>Literal $& and $1 stay intact.</p>';
    const updated = applyManuscriptUpdate(SAMPLE_HTML, {
      meta: {
        title: '公式 $& 测试',
        date: '2026-12-24',
        category: '思考',
        summary: '包含 $$ 和 $& 的摘要',
        mathjax: true,
      },
      proseHtml: mathProse,
    });
    const reparsed = parseManuscript(updated);
    assert.equal(reparsed.meta.title, '公式 $& 测试');
    assert.equal(reparsed.meta.summary, '包含 $$ 和 $& 的摘要');
    assert.match(reparsed.proseHtml, /\$\$\n\s*C\(t\(v_2 - v_1\)\)\n\s*\$\$/);
    assert.match(reparsed.proseHtml, /Literal \$& and \$1 stay intact\./);
  });

  it('losslessly parses and round-trips every existing writing/*/index.html post in this repo', () => {
    const writingDir = path.join(ROOT, 'writing');
    const entries = fs.readdirSync(writingDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    assert.ok(entries.length >= 50, `expected >= 50 posts, got ${entries.length}`);

    for (const entry of entries) {
      const file = path.join(writingDir, entry.name, 'index.html');
      if (!fs.existsSync(file)) continue;
      const original = fs.readFileSync(file, 'utf8');
      const parsed = parseManuscript(original);
      assert.ok(parsed.meta.title, `${entry.name}: missing title`);
      assert.ok(parsed.meta.date, `${entry.name}: missing date`);

      const updated = applyManuscriptUpdate(original, {
        meta: parsed.meta,
        proseHtml: parsed.proseHtml,
      });
      const reparsed = parseManuscript(updated);
      assert.equal(reparsed.meta.title, parsed.meta.title, `${entry.name}: title mismatch`);
      assert.equal(reparsed.meta.date, parsed.meta.date, `${entry.name}: date mismatch`);
      assert.equal(reparsed.meta.category, parsed.meta.category, `${entry.name}: category mismatch`);
      assert.equal(reparsed.meta.summary, parsed.meta.summary, `${entry.name}: summary mismatch`);
      assert.equal(reparsed.meta.mathjax, parsed.meta.mathjax, `${entry.name}: mathjax mismatch`);
      assert.equal(reparsed.meta.legacy, parsed.meta.legacy, `${entry.name}: legacy mismatch`);
      assert.deepEqual(reparsed.styles, parsed.styles, `${entry.name}: styles mismatch`);

      // Check critical elements weren't dropped
      for (const tag of ['figure', 'aside', 'iframe', 'audio', 'pre', 'table']) {
        const origCount = (parsed.proseHtml.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
        const newCount = (reparsed.proseHtml.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
        assert.equal(newCount, origCount, `${entry.name}: <${tag}> count changed (${origCount} -> ${newCount})`);
      }
    }
  });
});
