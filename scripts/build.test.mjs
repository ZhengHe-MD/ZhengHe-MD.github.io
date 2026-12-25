#!/usr/bin/env node
// Tests for scripts/build.mjs and generated _site/llms.txt.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { build, htmlToText } from './build.mjs';

describe('htmlToText', () => {
  it('preserves preformatted code blocks, MathJax, tables, and links cleanly', () => {
    const html = `
      <h2>Section Title</h2>
      <p>Hello &amp; welcome to <a href="/blogs/ai-augmented-engineer/">this post</a> with <code>inline()</code> and $x^2$.</p>
      <pre><code class="language-go">func main() {
  fmt.Println("hi &amp; $$")
}</code></pre>
      <table>
        <thead><tr><th>A</th><th>B</th></tr></thead>
        <tbody><tr><td>1</td><td>2 &lt; 3</td></tr></tbody>
      </table>
      <blockquote><p>Quoted insight</p></blockquote>
      <figure><img src="./diagram.png" alt="Architecture"><figcaption>Fig 1</figcaption></figure>
    `;
    const text = htmlToText(html, '/blogs/sample/');
    assert.match(text, /#### Section Title/);
    assert.match(text, /Hello & welcome to \[this post\]\(https:\/\/zhenghe-md\.github\.io\/blogs\/ai-augmented-engineer\/\) with `inline\(\)` and \$x\^2\$\./);
    assert.match(text, /```go\nfunc main\(\) \{\n  fmt\.Println\("hi & \$\$"\)\n\}\n```/);
    assert.match(text, /\| A \| B \|\n\| 1 \| 2 < 3 \|/);
    assert.match(text, /> Quoted insight/);
    assert.match(text, /\[Image: Architecture\]\(https:\/\/zhenghe-md\.github\.io\/blogs\/sample\/diagram\.png\)/);
    assert.match(text, /Fig 1/);
  });
});

describe('build llms.txt', () => {
  const tmpDirs = [];

  after(() => {
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates llms.txt with resume text, about, talks, running, podcast, and all blogs', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-build-test-'));
    tmpDirs.push(outDir);

    await build({
      outDir,
      verbose: false,
      resumeText: '# Mock Bilingual Resume\n\nSenior Systems & AI Platform Engineer.',
    });

    const llmsPath = path.join(outDir, 'llms.txt');
    assert.ok(fs.existsSync(llmsPath), 'llms.txt should exist');
    assert.ok(fs.existsSync(path.join(outDir, 'robots.txt')), 'robots.txt should exist');

    const llms = fs.readFileSync(llmsPath, 'utf8');
    assert.match(llms, /^# 郑鹤 · ZhengHe \(He Zheng\)/);
    assert.match(llms, /## About/);
    assert.match(llms, /能工智人/);
    assert.match(llms, /## Resume/);
    assert.match(llms, /# Mock Bilingual Resume/);
    assert.match(llms, /## Talks/);
    assert.match(llms, /微服务时代的调用链追踪系统设计/);
    assert.match(llms, /## Running/);
    assert.match(llms, /40,075\.02 km/);
    assert.match(llms, /## Podcast — 白鹤札记/);
    assert.match(llms, /马路上全是模范司机，为什么还会堵车？/);
    assert.match(llms, /## Blogs \(/);
    assert.match(llms, /AI 究竟在缩小还是放大软件工程师之间的差距？/);
    assert.doesNotMatch(llms, /@@PRE_BLOCK_/);
  });

  it('falls back to about/career.json when remote resume fetch is disabled', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-build-fallback-'));
    tmpDirs.push(outDir);

    await build({
      outDir,
      verbose: false,
      fetchResume: false,
    });

    const llms = fs.readFileSync(path.join(outDir, 'llms.txt'), 'utf8');
    assert.match(llms, /## Resume & Career/);
    assert.match(llms, /理想汽车/);
    assert.match(llms, /中国人民大学/);
  });
});
