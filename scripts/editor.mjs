#!/usr/bin/env node
// Local WYSIWYG Editor for Blogs posts (blogs/<slug>/index.html).
//
// Usage:
//   npm run edit
//   npm run edit -- big-sleep-law-for-enterprise-ai
//   node scripts/editor.mjs --port 13131 [slug]

import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { createEditorServer } from './editor/server.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_DIR = path.join(ROOT, 'scripts', 'editor', 'client');
const BUILD_SCRIPT = path.join(ROOT, 'scripts', 'build.mjs');

async function runSiteBuild() {
  try {
    await execFileAsync(process.execPath, [BUILD_SCRIPT], { cwd: ROOT });
  } catch (err) {
    const detail = (err.stderr || err.stdout || err.message || 'Site build failed').trim();
    throw new Error(detail.split('\n').pop() || 'Site build failed');
  }
}

function parseArgs(argv) {
  let port = 14141;
  let explicitPort = false;
  let slug = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = parseInt(argv[++i], 10);
      explicitPort = true;
    } else if (!arg.startsWith('-') && !slug) {
      slug = arg.replace(/^\/?(blogs|writing)\//, '').replace(/\/?(index\.html)?$/, '');
    }
  }
  return { port, explicitPort, slug };
}

async function bundleClient() {
  const result = await esbuild.build({
    entryPoints: [
      path.join(CLIENT_DIR, 'app.js'),
      path.join(CLIENT_DIR, 'app.css'),
    ],
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'esm',
    target: ['es2022'],
    sourcemap: 'inline',
  });

  let js = '';
  let css = '';
  for (const file of result.outputFiles) {
    if (file.path.endsWith('.js')) js = file.text;
    else if (file.path.endsWith('.css')) css = file.text;
  }
  return { js, css };
}

async function main() {
  const { port, explicitPort, slug } = parseArgs(process.argv.slice(2));
  const assets = await bundleClient();

  const server = createEditorServer({
    rootDir: ROOT,
    onBuild: runSiteBuild,
    clientAssets: () => assets,
  });

  let currentPort = port;
  const maxAttempts = explicitPort ? 1 : 10;
  let attempt = 0;

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < maxAttempts - 1) {
      attempt += 1;
      currentPort += 1;
      server.listen(currentPort, '127.0.0.1');
      return;
    }
    console.error(`[editor] Failed to listen on 127.0.0.1:${currentPort}: ${err.message}`);
    process.exit(1);
  });

  server.listen(currentPort, '127.0.0.1', () => {
    const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
    console.log(`\n✍️  Blogs WYSIWYG Editor running at: http://127.0.0.1:${currentPort}/${query}`);
    console.log(`   Editing source manuscripts in: ${path.join(ROOT, 'blogs')}`);
    console.log(`   Press Ctrl+C to stop.\n`);
  });
}

main().catch((err) => {
  console.error('[editor] Fatal startup error:', err);
  process.exit(1);
});
