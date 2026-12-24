import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import {
  preprocessProseForEditor,
  serializeProseFromEditor,
  buildFigureImageHtml,
} from './html-codec.js';
import { RawHtmlBlock } from './raw-html-node.js';

// Preserve optional width/height/style attributes on existing inline/block <img> tags
const CustomImage = Image.extend({
  inline: true,
  group: 'inline',
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null },
      height: { default: null },
      style: { default: null },
    };
  },
});

const DRAFT_PREFIX = 'zh-writing-editor-draft:';
const SIDEBAR_KEY = 'zh-writing-editor-sidebar';

const state = {
  posts: [],
  filterQuery: '',
  filterCategory: '*',
  sidebarOpen: true,
  slug: null,
  meta: { title: '', date: '', category: '', summary: '', mathjax: false, legacy: '' },
  styles: [],
  assets: [],
  mode: 'wysiwyg', // 'wysiwyg' | 'html' | 'preview'
  dirty: false,
  saving: false,
  savedSnapshot: '',
  draftBanner: null,
  editor: null,
  slash: { open: false, query: '', from: 0, index: 0, items: [] },
  linkPopoverOpen: false,
};

try {
  const savedSidebar = localStorage.getItem(SIDEBAR_KEY);
  if (savedSidebar === '0') state.sidebarOpen = false;
} catch {}

// ---------------------------------------------------------------- DOM refs

const root = document.getElementById('editor-root');

function mountShell() {
  root.innerHTML = `
    <header class="ed-topbar">
      <div class="ed-topbar-left">
        <button type="button" class="ed-icon-btn" id="btn-sidebar" title="切换文章列表">☰</button>
        <span class="ed-slug-pill mono" id="el-slug">—</span>
        <span class="ed-status" id="el-status"></span>
      </div>

      <div class="ed-mode-tabs" role="tablist">
        <button type="button" class="ed-tab active" data-mode="wysiwyg">编辑</button>
        <button type="button" class="ed-tab" data-mode="html">HTML</button>
        <button type="button" class="ed-tab" data-mode="preview" title="Cmd+Shift+P">预览</button>
      </div>

      <div class="ed-topbar-right">
        <span class="ed-stats mono" id="el-stats"></span>
        <button type="button" class="ed-icon-btn" id="btn-theme" title="切换暗色/亮色主题">☾</button>
        <button type="button" class="ed-btn ed-btn-primary" id="btn-save" title="Cmd+S 保存并重建">
          保存 <kbd>⌘S</kbd>
        </button>
      </div>
    </header>

    <div class="ed-workspace">
      <aside class="ed-sidebar" id="el-sidebar">
        <div class="ed-sidebar-head">
          <div class="ed-sidebar-title">
            <span class="serif">写作</span>
            <span class="mono ed-count" id="el-post-count">0</span>
          </div>
          <button type="button" class="ed-btn ed-btn-accent-soft" id="btn-new-post">+ 新建</button>
        </div>

        <div class="ed-sidebar-filters">
          <input type="search" class="ed-input" id="inp-search" placeholder="搜索标题或 slug...">
          <div class="ed-cat-filters" id="el-cat-filters">
            <button type="button" class="ed-pill active" data-cat="*">全部</button>
            <button type="button" class="ed-pill" data-cat="思考">思考</button>
            <button type="button" class="ed-pill" data-cat="实践">实践</button>
          </div>
        </div>

        <div class="ed-post-list" id="el-post-list"></div>
      </aside>

      <main class="ed-stage" id="el-stage">
        <div class="ed-banner" id="el-draft-banner" hidden>
          <span id="el-draft-msg">检测到未保存的本地草稿</span>
          <div class="ed-banner-actions">
            <button type="button" class="ed-btn ed-btn-primary" id="btn-restore-draft">恢复草稿</button>
            <button type="button" class="ed-btn ed-btn-ghost" id="btn-discard-draft">丢弃</button>
          </div>
        </div>

        <div class="ed-canvas-wrap" id="el-wysiwyg-wrap">
          <article class="post ed-article">
            <div class="ed-meta-row">
              <div class="ed-meta-cats" id="el-meta-cats">
                <button type="button" class="ed-cat-btn" data-cat="思考">思考</button>
                <button type="button" class="ed-cat-btn" data-cat="实践">实践</button>
                <button type="button" class="ed-cat-btn" data-cat="">无分类</button>
              </div>
              <input type="date" class="ed-date-input mono" id="inp-date" aria-label="发布日期">
              <label class="ed-math-toggle mono" title="启用 MathJax 公式渲染">
                <input type="checkbox" id="chk-mathjax">
                <span>$x$ MathJax</span>
              </label>
              <button type="button" class="ed-insert-trigger" id="btn-quick-insert" title="插入块或图片（也可输入 /）">+ 插入块</button>
            </div>

            <textarea
              class="ed-title-input"
              id="inp-title"
              rows="1"
              placeholder="输入文章标题..."
              spellcheck="false"
            ></textarea>

            <div class="ed-summary-box">
              <div class="ed-summary-head">
                <span class="mono">SUMMARY / DESCRIPTION</span>
                <div class="ed-summary-actions">
                  <span class="mono ed-summary-len" id="el-summary-len">0 字</span>
                  <button type="button" class="ed-link-btn" id="btn-auto-summary">从首段生成</button>
                </div>
              </div>
              <textarea
                class="ed-summary-input"
                id="inp-summary"
                rows="2"
                placeholder="一句话概括这篇文章的核心观点（用于列表页、RSS 和 meta description）..."
              ></textarea>
            </div>

            <div class="ed-context-bar" id="el-context-bar" hidden></div>

            <div class="prose ed-prose-host" id="el-editor-host"></div>
          </article>
        </div>

        <div class="ed-html-wrap" id="el-html-wrap" hidden>
          <div class="ed-html-bar">
            <span class="mono">编辑 &lt;div class="prose"&gt; 原始 HTML（切回「编辑」或按 ⌘S 即同步）</span>
            <button type="button" class="ed-btn ed-btn-ghost" id="btn-back-wysiwyg">应用并返回编辑</button>
          </div>
          <textarea class="ed-html-source mono" id="inp-html-source" spellcheck="false"></textarea>
        </div>

        <div class="ed-preview-wrap" id="el-preview-wrap" hidden>
          <iframe class="ed-preview-frame" id="el-preview-frame" title="文章预览"></iframe>
        </div>
      </main>
    </div>

    <!-- Floating text selection bubble toolbar -->
    <div class="ed-bubble" id="el-bubble" hidden>
      <div class="ed-bubble-row" id="el-bubble-buttons">
        <button type="button" data-cmd="bold" title="粗体 (⌘B)"><strong>B</strong></button>
        <button type="button" data-cmd="italic" title="斜体 (⌘I)"><em>I</em></button>
        <button type="button" data-cmd="code" title="行内代码 (⌘E)"><code>&lt;/&gt;</code></button>
        <button type="button" data-cmd="link" title="链接 (⌘K)">🔗</button>
        <span class="ed-bubble-sep"></span>
        <button type="button" data-cmd="h2" title="二级标题">H2</button>
        <button type="button" data-cmd="h3" title="三级标题">H3</button>
        <button type="button" data-cmd="blockquote" title="引用">“</button>
        <button type="button" data-cmd="clear" title="清除行内格式">✕</button>
      </div>
      <div class="ed-bubble-link" id="el-bubble-link" hidden>
        <input type="url" class="ed-input mono" id="inp-link-url" placeholder="https://...">
        <button type="button" class="ed-btn ed-btn-primary" id="btn-link-apply">确定</button>
        <button type="button" class="ed-btn ed-btn-ghost" id="btn-link-remove">移除</button>
      </div>
    </div>

    <!-- Slash command menu -->
    <div class="ed-slash-menu" id="el-slash-menu" hidden></div>

    <!-- Hidden file input for image upload -->
    <input type="file" id="inp-file-upload" accept="image/*" hidden>

    <!-- New Post Modal -->
    <div class="ed-modal-backdrop" id="el-new-modal" hidden>
      <div class="ed-modal" role="dialog" aria-modal="true" aria-labelledby="new-post-title">
        <h2 class="serif" id="new-post-title">新建写作文章</h2>
        <form id="form-new-post" class="ed-modal-form">
          <label>
            <span>标题</span>
            <input type="text" class="ed-input" name="title" required placeholder="例如：为什么我重新开始写长文">
          </label>
          <label>
            <span>目录名 Slug <span class="mono">(writing/&lt;slug&gt;/index.html)</span></span>
            <input type="text" class="ed-input mono" name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="my-new-essay">
          </label>
          <div class="ed-modal-row">
            <label>
              <span>分类</span>
              <select class="ed-input" name="category">
                <option value="思考">思考</option>
                <option value="实践">实践</option>
                <option value="">无分类</option>
              </select>
            </label>
            <label>
              <span>日期</span>
              <input type="date" class="ed-input mono" name="date" required>
            </label>
          </div>
          <label class="ed-check-inline">
            <input type="checkbox" name="mathjax">
            <span>启用 MathJax 数学公式</span>
          </label>
          <div class="ed-modal-error" id="el-new-error" hidden></div>
          <div class="ed-modal-foot">
            <button type="button" class="ed-btn ed-btn-ghost" id="btn-cancel-new">取消</button>
            <button type="submit" class="ed-btn ed-btn-primary">创建并打开</button>
          </div>
        </form>
      </div>
    </div>

    <div class="ed-toast" id="el-toast" hidden></div>
  `;
}

mountShell();

const els = {
  sidebar: document.getElementById('el-sidebar'),
  btnSidebar: document.getElementById('btn-sidebar'),
  slug: document.getElementById('el-slug'),
  status: document.getElementById('el-status'),
  stats: document.getElementById('el-stats'),
  btnTheme: document.getElementById('btn-theme'),
  btnSave: document.getElementById('btn-save'),
  postCount: document.getElementById('el-post-count'),
  postList: document.getElementById('el-post-list'),
  search: document.getElementById('inp-search'),
  catFilters: document.getElementById('el-cat-filters'),
  btnNewPost: document.getElementById('btn-new-post'),
  draftBanner: document.getElementById('el-draft-banner'),
  draftMsg: document.getElementById('el-draft-msg'),
  btnRestoreDraft: document.getElementById('btn-restore-draft'),
  btnDiscardDraft: document.getElementById('btn-discard-draft'),
  wysiwygWrap: document.getElementById('el-wysiwyg-wrap'),
  htmlWrap: document.getElementById('el-html-wrap'),
  previewWrap: document.getElementById('el-preview-wrap'),
  previewFrame: document.getElementById('el-preview-frame'),
  htmlSource: document.getElementById('inp-html-source'),
  btnBackWysiwyg: document.getElementById('btn-back-wysiwyg'),
  metaCats: document.getElementById('el-meta-cats'),
  date: document.getElementById('inp-date'),
  mathjax: document.getElementById('chk-mathjax'),
  title: document.getElementById('inp-title'),
  summary: document.getElementById('inp-summary'),
  summaryLen: document.getElementById('el-summary-len'),
  btnAutoSummary: document.getElementById('btn-auto-summary'),
  contextBar: document.getElementById('el-context-bar'),
  editorHost: document.getElementById('el-editor-host'),
  bubble: document.getElementById('el-bubble'),
  bubbleButtons: document.getElementById('el-bubble-buttons'),
  bubbleLink: document.getElementById('el-bubble-link'),
  linkUrl: document.getElementById('inp-link-url'),
  btnLinkApply: document.getElementById('btn-link-apply'),
  btnLinkRemove: document.getElementById('btn-link-remove'),
  slashMenu: document.getElementById('el-slash-menu'),
  btnQuickInsert: document.getElementById('btn-quick-insert'),
  fileUpload: document.getElementById('inp-file-upload'),
  newModal: document.getElementById('el-new-modal'),
  newForm: document.getElementById('form-new-post'),
  newError: document.getElementById('el-new-error'),
  btnCancelNew: document.getElementById('btn-cancel-new'),
  toast: document.getElementById('el-toast'),
  postBase: document.getElementById('post-base'),
  postStyles: document.getElementById('post-local-styles'),
};

// ---------------------------------------------------------------- Helpers

let toastTimer = null;
function showToast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle('is-error', isError);
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, isError ? 4000 : 2400);
}

function autoResizeTextarea(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight}px`;
}

function getTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(next) {
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('theme', next); } catch {}
  els.btnTheme.textContent = next === 'dark' ? '☀' : '☾';
  // Sync preview iframe theme live if open
  if (state.mode === 'preview' && els.previewFrame.contentDocument) {
    els.previewFrame.contentDocument.documentElement.setAttribute('data-theme', next);
  }
}

function countStats(proseHtml) {
  const text = (proseHtml || '').replace(/<[^>]+>/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.match(/[A-Za-z0-9]+/g) || []).length;
  const total = cjk + words;
  const minutes = Math.max(1, Math.round(total / 400));
  return { total, minutes };
}

function getCurrentProseHtml() {
  if (state.mode === 'html') {
    return els.htmlSource.value;
  }
  if (!state.editor) return '';
  return serializeProseFromEditor(state.editor.getHTML());
}

function makeSnapshot(meta, proseHtml) {
  return JSON.stringify({
    title: meta.title,
    date: meta.date,
    category: meta.category,
    summary: meta.summary,
    mathjax: Boolean(meta.mathjax),
    proseHtml: (proseHtml || '').trim(),
  });
}

let draftTimer = null;
function scheduleLocalDraftSave() {
  if (!state.slug) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (!state.slug || !state.dirty) return;
    try {
      const payload = {
        savedAt: Date.now(),
        meta: { ...state.meta },
        proseHtml: getCurrentProseHtml(),
      };
      localStorage.setItem(`${DRAFT_PREFIX}${state.slug}`, JSON.stringify(payload));
    } catch {}
  }, 500);
}

function clearLocalDraft(slug) {
  try { localStorage.removeItem(`${DRAFT_PREFIX}${slug}`); } catch {}
}

function updateDirtyAndStats() {
  const proseHtml = getCurrentProseHtml();
  const snap = makeSnapshot(state.meta, proseHtml);
  state.dirty = snap !== state.savedSnapshot;

  els.status.textContent = state.saving
    ? '保存中...'
    : state.dirty
      ? '● 未保存'
      : '已保存';
  els.status.className = `ed-status${state.dirty ? ' is-dirty' : ''}`;
  els.btnSave.disabled = state.saving;

  const { total, minutes } = countStats(proseHtml);
  els.stats.textContent = `${total.toLocaleString()} 字 · ${minutes} min`;
  els.summaryLen.textContent = `${(state.meta.summary || '').length} 字`;

  if (state.dirty) {
    scheduleLocalDraftSave();
  }
}

function updateSidebarLayout() {
  els.sidebar.classList.toggle('is-collapsed', !state.sidebarOpen);
  try { localStorage.setItem(SIDEBAR_KEY, state.sidebarOpen ? '1' : '0'); } catch {}
}

// ---------------------------------------------------------------- Sidebar

function renderSidebar() {
  const q = state.filterQuery.trim().toLowerCase();
  const cat = state.filterCategory;
  const filtered = state.posts.filter((p) => {
    if (cat !== '*' && p.category !== cat) return false;
    if (q && !p.title.toLowerCase().includes(q) && !p.slug.toLowerCase().includes(q)) return false;
    return true;
  });

  els.postCount.textContent = String(state.posts.length);
  els.postList.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ed-post-empty';
    empty.textContent = '没有匹配的文章';
    els.postList.appendChild(empty);
    return;
  }

  for (const post of filtered) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `ed-post-item${post.slug === state.slug ? ' active' : ''}`;
    item.dataset.slug = post.slug;
    const catHtml = post.category ? `<span class="chip cat">${escapeText(post.category)}</span>` : '';
    const badges = [
      post.mathjax ? '<span class="ed-mini-tag mono">TeX</span>' : '',
      post.hasStyle ? '<span class="ed-mini-tag mono">CSS</span>' : '',
    ].filter(Boolean).join('');
    item.innerHTML = `
      <div class="ed-post-item-meta">
        <span class="mono">${escapeText(post.date)}</span>
        ${catHtml}
        ${badges}
      </div>
      <div class="ed-post-item-title">${escapeText(post.title)}</div>
    `;
    item.addEventListener('click', () => {
      if (post.slug === state.slug) return;
      if (state.dirty && !window.confirm('当前文章有未保存的修改，确定切换文章吗？')) {
        return;
      }
      loadPost(post.slug);
    });
    els.postList.appendChild(item);
  }
}

function escapeText(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function fetchPosts() {
  const res = await fetch('/__api/posts');
  if (!res.ok) throw new Error('无法加载文章列表');
  const data = await res.json();
  state.posts = data.posts || [];
  renderSidebar();
}

// ---------------------------------------------------------------- Editor init

function initTiptap(initialProseHtml) {
  if (state.editor) {
    state.editor.destroy();
    state.editor = null;
  }
  els.editorHost.innerHTML = '';

  const prepared = preprocessProseForEditor(initialProseHtml);

  const editor = new Editor({
    element: els.editorHost,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4, 5, 6] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {},
        },
      }),
      CustomImage,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({
        placeholder: '开始写作，或输入 / 插入标题、引用、图片、代码块、自定义 HTML...',
      }),
      RawHtmlBlock,
    ],
    content: prepared,
    editorProps: {
      attributes: {
        class: 'ed-tiptap-surface',
        spellcheck: 'false',
      },
      handlePaste(view, event) {
        const files = Array.from(event.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return false;
        event.preventDefault();
        handleImageFiles(files);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (coords) {
          editor.commands.setTextSelection(coords.pos);
        }
        handleImageFiles(files);
        return true;
      },
      handleKeyDown(_view, event) {
        if (state.slash.open) {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            moveSlashSelection(1);
            return true;
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            moveSlashSelection(-1);
            return true;
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            executeSlashItem(state.slash.index);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            closeSlashMenu();
            return true;
          }
        }
        return false;
      },
    },
    onUpdate() {
      updateDirtyAndStats();
      checkSlashTrigger();
      updateContextBar();
    },
    onSelectionUpdate() {
      updateBubbleToolbar();
      updateContextBar();
      checkSlashTrigger();
    },
    onBlur() {
      // Delay hiding bubble slightly so toolbar button clicks register cleanly
      setTimeout(() => {
        if (!els.bubble.contains(document.activeElement)) {
          hideBubble();
        }
      }, 160);
    },
  });

  state.editor = editor;
}

// ---------------------------------------------------------------- Load & Save post

function syncMetaControls() {
  els.title.value = state.meta.title || '';
  autoResizeTextarea(els.title);
  els.date.value = state.meta.date || '';
  els.summary.value = state.meta.summary || '';
  autoResizeTextarea(els.summary);
  els.mathjax.checked = Boolean(state.meta.mathjax);

  els.metaCats.querySelectorAll('.ed-cat-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cat === (state.meta.category || ''));
  });
}

async function loadPost(slug, { pushUrl = true } = {}) {
  const res = await fetch(`/__api/posts/${encodeURIComponent(slug)}`);
  if (!res.ok) {
    showToast(`无法加载文章：${slug}`, true);
    return;
  }
  const data = await res.json();
  state.slug = data.slug;
  state.meta = { ...data.meta };
  state.styles = data.styles || [];
  state.assets = data.assets || [];

  // Point <base> to /writing/<slug>/ so ./image.gif resolves natively without src rewriting
  els.postBase.setAttribute('href', `/writing/${encodeURIComponent(slug)}/`);
  // Inject page-local <style> blocks (e.g. dark-mode sketch filter)
  els.postStyles.textContent = state.styles.join('\n');

  els.slug.textContent = `writing/${slug}/index.html`;
  document.title = `${state.meta.title || slug} · Writing Editor`;

  if (pushUrl) {
    const nextUrl = `/?slug=${encodeURIComponent(slug)}`;
    window.history.replaceState({ slug }, '', nextUrl);
  }

  syncMetaControls();
  state.mode = 'wysiwyg';
  setModeUI('wysiwyg');

  initTiptap(data.proseHtml || '');
  state.savedSnapshot = makeSnapshot(state.meta, getCurrentProseHtml());
  state.dirty = false;
  updateDirtyAndStats();
  renderSidebar();

  // Check for unsaved local recovery draft
  checkLocalDraftBanner(slug);
}

function checkLocalDraftBanner(slug) {
  els.draftBanner.hidden = true;
  state.draftBanner = null;
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${slug}`);
    if (!raw) return;
    const draft = JSON.parse(raw);
    const snap = makeSnapshot(draft.meta || {}, draft.proseHtml || '');
    if (snap === state.savedSnapshot) {
      clearLocalDraft(slug);
      return;
    }
    state.draftBanner = draft;
    const timeStr = new Date(draft.savedAt || Date.now()).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    els.draftMsg.textContent = `检测到 ${timeStr} 的未保存本地草稿，是否恢复？`;
    els.draftBanner.hidden = false;
  } catch {}
}

async function saveCurrentPost() {
  if (!state.slug || state.saving) return;
  state.saving = true;
  updateDirtyAndStats();

  try {
    const proseHtml = getCurrentProseHtml();
    const res = await fetch(`/__api/posts/${encodeURIComponent(state.slug)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        meta: state.meta,
        proseHtml,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败');

    state.savedSnapshot = makeSnapshot(state.meta, proseHtml);
    state.dirty = false;
    clearLocalDraft(state.slug);
    els.draftBanner.hidden = true;
    showToast('已保存并重建 _site');

    // Refresh sidebar list metadata quietly
    await fetchPosts();
  } catch (err) {
    showToast(err.message || '保存失败', true);
  } finally {
    state.saving = false;
    updateDirtyAndStats();
  }
}

// ---------------------------------------------------------------- Modes (WYSIWYG / HTML / Preview)

function setModeUI(mode) {
  document.querySelectorAll('.ed-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });
  els.wysiwygWrap.hidden = mode !== 'wysiwyg';
  els.htmlWrap.hidden = mode !== 'html';
  els.previewWrap.hidden = mode !== 'preview';
  hideBubble();
  closeSlashMenu();
}

async function switchMode(nextMode) {
  if (nextMode === state.mode) return;

  // Leaving HTML source → sync back into Tiptap before switching
  if (state.mode === 'html' && state.editor) {
    const prepared = preprocessProseForEditor(els.htmlSource.value);
    state.editor.commands.setContent(prepared, { emitUpdate: false });
  }

  state.mode = nextMode;
  setModeUI(nextMode);

  if (nextMode === 'html') {
    els.htmlSource.value = serializeProseFromEditor(state.editor?.getHTML() || '');
    els.htmlSource.focus();
  } else if (nextMode === 'preview') {
    await renderPreview();
  } else if (nextMode === 'wysiwyg') {
    state.editor?.commands.focus();
  }
  updateDirtyAndStats();
}

async function renderPreview() {
  if (!state.slug) return;
  const proseHtml = serializeProseFromEditor(state.editor?.getHTML() || '');
  const res = await fetch(`/__api/posts/${encodeURIComponent(state.slug)}/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ meta: state.meta, proseHtml }),
  });
  if (!res.ok) {
    showToast('预览渲染失败', true);
    return;
  }
  const html = await res.text();
  els.previewFrame.srcdoc = html;
}

// ---------------------------------------------------------------- Bubble toolbar

function hideBubble() {
  els.bubble.hidden = true;
  state.linkPopoverOpen = false;
  els.bubbleLink.hidden = true;
  els.bubbleButtons.hidden = false;
}

function updateBubbleToolbar() {
  const editor = state.editor;
  if (!editor || state.mode !== 'wysiwyg') return hideBubble();

  const { selection } = editor.state;
  if (selection.empty || selection.node) {
    return hideBubble();
  }

  // Don't show formatting bubble inside code blocks
  if (editor.isActive('codeBlock')) {
    return hideBubble();
  }

  const { from, to } = selection;
  const start = editor.view.coordsAtPos(from);
  const end = editor.view.coordsAtPos(to);
  const centerX = (start.left + end.right) / 2;
  const topY = Math.min(start.top, end.top);

  // Sync active button highlights
  els.bubbleButtons.querySelectorAll('button[data-cmd]').forEach((btn) => {
    const cmd = btn.dataset.cmd;
    let active = false;
    if (cmd === 'bold') active = editor.isActive('bold');
    else if (cmd === 'italic') active = editor.isActive('italic');
    else if (cmd === 'code') active = editor.isActive('code');
    else if (cmd === 'link') active = editor.isActive('link');
    else if (cmd === 'h2') active = editor.isActive('heading', { level: 2 });
    else if (cmd === 'h3') active = editor.isActive('heading', { level: 3 });
    else if (cmd === 'blockquote') active = editor.isActive('blockquote');
    btn.classList.toggle('active', active);
  });

  els.bubble.hidden = false;
  const rect = els.bubble.getBoundingClientRect();
  const left = Math.max(12, Math.min(window.innerWidth - rect.width - 12, centerX - rect.width / 2));
  const top = Math.max(60, topY - rect.height - 10);
  els.bubble.style.left = `${left}px`;
  els.bubble.style.top = `${top}px`;
}

function openLinkEditor() {
  if (!state.editor) return;
  const prevUrl = state.editor.getAttributes('link').href || '';
  state.linkPopoverOpen = true;
  els.bubbleButtons.hidden = true;
  els.bubbleLink.hidden = false;
  els.linkUrl.value = prevUrl;
  els.btnLinkRemove.hidden = !prevUrl;
  setTimeout(() => {
    els.linkUrl.focus();
    els.linkUrl.select();
  }, 0);
}

function applyLink() {
  if (!state.editor) return;
  const url = els.linkUrl.value.trim();
  if (!url) {
    state.editor.chain().focus().extendMarkRange('link').unsetLink().run();
  } else {
    state.editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
  }
  hideBubble();
}

// ---------------------------------------------------------------- Contextual bar (Table / CodeBlock)

const COMMON_LANGS = ['', 'go', 'js', 'ts', 'python', 'bash', 'html', 'css', 'json', 'sql', 'yaml', 'rust', 'c', 'cpp'];

function updateContextBar() {
  const editor = state.editor;
  if (!editor || state.mode !== 'wysiwyg') {
    els.contextBar.hidden = true;
    return;
  }

  if (editor.isActive('table')) {
    els.contextBar.hidden = false;
    els.contextBar.innerHTML = `
      <span class="mono ed-ctx-label">表格</span>
      <button type="button" class="ed-ctx-btn" data-t="addRowAfter">+ 下方加行</button>
      <button type="button" class="ed-ctx-btn" data-t="addRowBefore">+ 上方加行</button>
      <button type="button" class="ed-ctx-btn" data-t="deleteRow">- 删行</button>
      <button type="button" class="ed-ctx-btn" data-t="addColumnAfter">+ 右侧加列</button>
      <button type="button" class="ed-ctx-btn" data-t="deleteColumn">- 删列</button>
      <button type="button" class="ed-ctx-btn danger" data-t="deleteTable">删除表格</button>
    `;
    els.contextBar.querySelectorAll('[data-t]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editor.chain().focus()[btn.dataset.t]().run();
      });
    });
    return;
  }

  if (editor.isActive('codeBlock')) {
    const lang = editor.getAttributes('codeBlock').language || '';
    els.contextBar.hidden = false;
    const options = COMMON_LANGS.map((l) =>
      `<option value="${l}"${l === lang ? ' selected' : ''}>${l || 'plain text'}</option>`
    ).join('');
    els.contextBar.innerHTML = `
      <span class="mono ed-ctx-label">代码块语言</span>
      <select class="ed-ctx-select mono" id="sel-code-lang">${options}</select>
    `;
    const sel = els.contextBar.querySelector('#sel-code-lang');
    sel.addEventListener('change', () => {
      editor.chain().focus().updateAttributes('codeBlock', { language: sel.value || null }).run();
    });
    return;
  }

  els.contextBar.hidden = true;
}

// ---------------------------------------------------------------- Slash menu & Block insert

function buildSlashItems() {
  const baseItems = [
    {
      id: 'h2', label: '二级标题', desc: 'H2 章节标题', keywords: 'h2 heading biaoti 标题',
      icon: 'H2',
      run: (ed) => ed.chain().focus().setHeading({ level: 2 }).run(),
    },
    {
      id: 'h3', label: '三级标题', desc: 'H3 小节标题', keywords: 'h3 heading biaoti 标题',
      icon: 'H3',
      run: (ed) => ed.chain().focus().setHeading({ level: 3 }).run(),
    },
    {
      id: 'quote', label: '引用块', desc: '左侧陶土色竖线引用', keywords: 'quote blockquote yinyong 引用',
      icon: '“',
      run: (ed) => ed.chain().focus().toggleBlockquote().run(),
    },
    {
      id: 'ul', label: '无序列表', desc: '圆点项目符号列表', keywords: 'ul list bullet liebiao 列表',
      icon: '•',
      run: (ed) => ed.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'ol', label: '有序列表', desc: '数字编号列表', keywords: 'ol ordered number liebiao 列表',
      icon: '1.',
      run: (ed) => ed.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'code', label: '代码块', desc: '等宽字体语法高亮代码', keywords: 'code pre daima 代码',
      icon: '{}',
      run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: 'table', label: '表格', desc: '插入 3×3 表格', keywords: 'table biaoge 表格',
      icon: '▦',
      run: (ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    {
      id: 'hr', label: '分隔线', desc: '水平分隔线 <hr>', keywords: 'hr divider line fengexian 分隔',
      icon: '—',
      run: (ed) => ed.chain().focus().setHorizontalRule().run(),
    },
    {
      id: 'upload-img', label: '上传图片…', desc: '保存到当前文章目录并插入 <figure>', keywords: 'image img photo upload tupian 图片',
      icon: '🖼',
      run: () => { els.fileUpload.click(); },
    },
    {
      id: 'note', label: '提示卡片', desc: '<aside class="note"> 侧注块', keywords: 'aside note callout card 卡片 提示',
      icon: '✎',
      run: (ed) => insertRawBlock(ed, '<aside class="note">\n  <p>在这里写补充说明。</p>\n</aside>'),
    },
    {
      id: 'raw-html', label: '自定义 HTML 块', desc: '嵌入原始 HTML / iframe / audio / 交互组件', keywords: 'html raw embed iframe audio 组件',
      icon: '<>',
      run: (ed) => insertRawBlock(ed, '<div>\n  <!-- 自定义 HTML -->\n</div>'),
    },
  ];

  // Add existing local images in writing/<slug>/ so the author can insert them quickly
  const imageAssets = state.assets.filter((name) => /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(name));
  for (const filename of imageAssets) {
    baseItems.push({
      id: `asset:${filename}`,
      label: `插入已有图片：${filename}`,
      desc: `./${filename}`,
      keywords: `image img asset gif png ${filename} 图片 已有`,
      thumb: `./${filename}`,
      run: (ed) => {
        const isSketch = state.styles.some((s) => s.includes('figure.sketch'));
        insertRawBlock(ed, buildFigureImageHtml({ src: `./${filename}`, alt: '', isSketch }));
      },
    });
  }

  return baseItems;
}

function insertRawBlock(editor, rawHtml) {
  editor
    .chain()
    .focus()
    .insertContent([
      { type: 'rawHtmlBlock', attrs: { rawHtml } },
      { type: 'paragraph' },
    ])
    .run();
}

function checkSlashTrigger() {
  const editor = state.editor;
  if (!editor || state.mode !== 'wysiwyg') return closeSlashMenu();
  const { selection } = editor.state;
  if (!selection.empty) return closeSlashMenu();

  const { $from } = selection;
  if ($from.parent.type.name !== 'paragraph') return closeSlashMenu();

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, null, '\ufffc');
  const match = textBefore.match(/^\/([^\s]*)$/);
  if (!match) return closeSlashMenu();

  const query = match[1].toLowerCase();
  const from = $from.pos - match[0].length;
  openSlashMenu({ from, query, coords: editor.view.coordsAtPos($from.pos) });
}

function openSlashMenu({ from, query, coords }) {
  const all = buildSlashItems();
  const items = query
    ? all.filter((it) =>
        it.label.toLowerCase().includes(query)
        || it.keywords.toLowerCase().includes(query)
      )
    : all;

  if (items.length === 0) {
    closeSlashMenu();
    return;
  }

  state.slash = { open: true, query, from, index: 0, items };
  renderSlashMenu(coords);
}

function renderSlashMenu(coords) {
  els.slashMenu.innerHTML = '';
  state.slash.items.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ed-slash-item${idx === state.slash.index ? ' active' : ''}`;
    const lead = item.thumb
      ? `<img class="ed-slash-thumb" src="${escapeText(item.thumb)}" alt="">`
      : `<span class="ed-slash-icon mono">${escapeText(item.icon)}</span>`;
    btn.innerHTML = `
      ${lead}
      <span class="ed-slash-text">
        <span class="ed-slash-label">${escapeText(item.label)}</span>
        <span class="ed-slash-desc">${escapeText(item.desc)}</span>
      </span>
    `;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      executeSlashItem(idx);
    });
    els.slashMenu.appendChild(btn);
  });

  els.slashMenu.hidden = false;
  if (coords) {
    const rect = els.slashMenu.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - rect.width - 12, coords.left));
    const spaceBelow = window.innerHeight - coords.bottom;
    const top = spaceBelow > rect.height + 16
      ? coords.bottom + 8
      : Math.max(60, coords.top - rect.height - 8);
    els.slashMenu.style.left = `${left}px`;
    els.slashMenu.style.top = `${top}px`;
  }
}

function moveSlashSelection(delta) {
  const len = state.slash.items.length;
  if (!len) return;
  state.slash.index = (state.slash.index + delta + len) % len;
  els.slashMenu.querySelectorAll('.ed-slash-item').forEach((el, idx) => {
    el.classList.toggle('active', idx === state.slash.index);
    if (idx === state.slash.index) el.scrollIntoView({ block: 'nearest' });
  });
}

function executeSlashItem(idx) {
  const item = state.slash.items[idx];
  const editor = state.editor;
  const slashFrom = state.slash.from;
  closeSlashMenu();
  if (!item || !editor) return;

  if (slashFrom != null) {
    const { to } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: slashFrom, to }).run();
  }
  item.run(editor);
}

function closeSlashMenu() {
  state.slash.open = false;
  els.slashMenu.hidden = true;
}

// ---------------------------------------------------------------- Image upload (paste / drop / picker)

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function handleImageFiles(files) {
  if (!state.slug || !state.editor) return;
  for (const file of files) {
    try {
      showToast(`正在上传图片 ${file.name || 'clipboard'}...`);
      const dataBase64 = await fileToBase64(file);
      const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const fallbackName = `img-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.${ext}`;
      const filename = file.name && file.name !== 'image.png' ? file.name : fallbackName;

      const res = await fetch(`/__api/posts/${encodeURIComponent(state.slug)}/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, dataBase64 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '图片上传失败');

      state.assets = data.assets || state.assets;
      const isSketch = state.styles.some((s) => s.includes('figure.sketch'));
      insertRawBlock(state.editor, buildFigureImageHtml({ src: data.src, alt: '', isSketch }));
      showToast(`已保存到 writing/${state.slug}/${data.filename}`);
    } catch (err) {
      showToast(err.message || '图片上传失败', true);
    }
  }
}

// ---------------------------------------------------------------- Event wiring

els.btnSidebar.addEventListener('click', () => {
  state.sidebarOpen = !state.sidebarOpen;
  updateSidebarLayout();
});

els.btnTheme.addEventListener('click', () => {
  applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
});

els.btnSave.addEventListener('click', saveCurrentPost);

document.querySelectorAll('.ed-tab').forEach((tab) => {
  tab.addEventListener('click', () => switchMode(tab.dataset.mode));
});

els.btnBackWysiwyg.addEventListener('click', () => switchMode('wysiwyg'));

els.htmlSource.addEventListener('input', () => updateDirtyAndStats());

els.search.addEventListener('input', () => {
  state.filterQuery = els.search.value;
  renderSidebar();
});

els.catFilters.querySelectorAll('.ed-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    els.catFilters.querySelectorAll('.ed-pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.filterCategory = btn.dataset.cat;
    renderSidebar();
  });
});

// Metadata controls
els.metaCats.querySelectorAll('.ed-cat-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.meta.category = btn.dataset.cat;
    syncMetaControls();
    updateDirtyAndStats();
  });
});

els.date.addEventListener('input', () => {
  state.meta.date = els.date.value;
  updateDirtyAndStats();
});

els.mathjax.addEventListener('change', () => {
  state.meta.mathjax = els.mathjax.checked;
  updateDirtyAndStats();
});

els.title.addEventListener('input', () => {
  state.meta.title = els.title.value.replace(/\n/g, '');
  els.title.value = state.meta.title;
  autoResizeTextarea(els.title);
  document.title = `${state.meta.title || state.slug} · Writing Editor`;
  updateDirtyAndStats();
});

els.title.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    state.editor?.commands.focus('start');
  }
});

els.summary.addEventListener('input', () => {
  state.meta.summary = els.summary.value;
  autoResizeTextarea(els.summary);
  updateDirtyAndStats();
});

els.btnAutoSummary.addEventListener('click', () => {
  const tpl = document.createElement('template');
  tpl.innerHTML = getCurrentProseHtml();
  const paragraphs = Array.from(tpl.content.querySelectorAll('p'))
    .map((p) => (p.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!paragraphs.length) {
    showToast('正文还没有段落文本', true);
    return;
  }
  let text = paragraphs[0];
  if (text.length < 60 && paragraphs[1]) {
    text = `${text} ${paragraphs[1]}`;
  }
  state.meta.summary = text.slice(0, 180);
  syncMetaControls();
  updateDirtyAndStats();
  showToast('已从正文首段生成摘要');
});

// Draft recovery banner
els.btnRestoreDraft.addEventListener('click', () => {
  if (!state.draftBanner) return;
  const draft = state.draftBanner;
  state.meta = { ...state.meta, ...(draft.meta || {}) };
  syncMetaControls();
  initTiptap(draft.proseHtml || '');
  els.draftBanner.hidden = true;
  state.draftBanner = null;
  updateDirtyAndStats();
  showToast('已恢复本地草稿（按 ⌘S 写入磁盘）');
});

els.btnDiscardDraft.addEventListener('click', () => {
  if (state.slug) clearLocalDraft(state.slug);
  els.draftBanner.hidden = true;
  state.draftBanner = null;
});

// Bubble toolbar actions
els.bubble.addEventListener('mousedown', (e) => {
  if (e.target.tagName !== 'INPUT') e.preventDefault();
});

els.bubbleButtons.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-cmd]');
  if (!btn || !state.editor) return;
  const cmd = btn.dataset.cmd;
  const chain = state.editor.chain().focus();
  if (cmd === 'bold') chain.toggleBold().run();
  else if (cmd === 'italic') chain.toggleItalic().run();
  else if (cmd === 'code') chain.toggleCode().run();
  else if (cmd === 'link') openLinkEditor();
  else if (cmd === 'h2') chain.toggleHeading({ level: 2 }).run();
  else if (cmd === 'h3') chain.toggleHeading({ level: 3 }).run();
  else if (cmd === 'blockquote') chain.toggleBlockquote().run();
  else if (cmd === 'clear') chain.unsetAllMarks().run();
});

els.btnLinkApply.addEventListener('click', applyLink);
els.btnLinkRemove.addEventListener('click', () => {
  state.editor?.chain().focus().extendMarkRange('link').unsetLink().run();
  hideBubble();
});
els.linkUrl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyLink();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    hideBubble();
    state.editor?.commands.focus();
  }
});

// Quick insert trigger button (opens the same slash menu without needing to type /)
els.btnQuickInsert.addEventListener('click', () => {
  if (state.mode !== 'wysiwyg') switchMode('wysiwyg');
  const rect = els.btnQuickInsert.getBoundingClientRect();
  openSlashMenu({
    from: null,
    query: '',
    coords: { left: rect.left, top: rect.top, bottom: rect.bottom },
  });
});

document.addEventListener('mousedown', (e) => {
  if (state.slash.open && !els.slashMenu.contains(e.target) && e.target !== els.btnQuickInsert) {
    closeSlashMenu();
  }
});

els.fileUpload.addEventListener('change', () => {
  const files = Array.from(els.fileUpload.files || []);
  els.fileUpload.value = '';
  if (files.length) handleImageFiles(files);
});

// New Post Modal
function openNewModal() {
  els.newForm.reset();
  els.newForm.elements.date.value = new Date().toISOString().slice(0, 10);
  els.newError.hidden = true;
  els.newModal.hidden = false;
  setTimeout(() => els.newForm.elements.title.focus(), 0);
}

function closeNewModal() {
  els.newModal.hidden = true;
}

els.btnNewPost.addEventListener('click', openNewModal);
els.btnCancelNew.addEventListener('click', closeNewModal);
els.newModal.addEventListener('click', (e) => {
  if (e.target === els.newModal) closeNewModal();
});

els.newForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.newError.hidden = true;
  const fd = new FormData(els.newForm);
  const payload = {
    title: String(fd.get('title') || '').trim(),
    slug: String(fd.get('slug') || '').trim().toLowerCase(),
    category: String(fd.get('category') || '').trim(),
    date: String(fd.get('date') || '').trim(),
    mathjax: Boolean(fd.get('mathjax')),
  };

  try {
    const res = await fetch('/__api/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '创建失败');

    closeNewModal();
    await fetchPosts();
    await loadPost(data.slug);
    showToast(`已创建 writing/${data.slug}/index.html`);
  } catch (err) {
    els.newError.textContent = err.message || '创建失败';
    els.newError.hidden = false;
  }
});

// Global keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveCurrentPost();
  } else if (mod && e.shiftKey && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    switchMode(state.mode === 'preview' ? 'wysiwyg' : 'preview');
  } else if (mod && e.key.toLowerCase() === 'k' && state.mode === 'wysiwyg') {
    if (state.editor && !state.editor.state.selection.empty) {
      e.preventDefault();
      updateBubbleToolbar();
      openLinkEditor();
    }
  } else if (e.key === 'Escape' && !els.newModal.hidden) {
    closeNewModal();
  }
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------------------------------------------------------------- Bootstrap

async function boot() {
  applyTheme(getTheme());
  updateSidebarLayout();
  await fetchPosts();

  const params = new URLSearchParams(window.location.search);
  const requestedSlug = params.get('slug');
  const initialSlug = (requestedSlug && state.posts.some((p) => p.slug === requestedSlug))
    ? requestedSlug
    : state.posts[0]?.slug;

  if (initialSlug) {
    await loadPost(initialSlug, { pushUrl: true });
  }
}

boot().catch((err) => {
  console.error(err);
  showToast(err.message || '编辑器初始化失败', true);
});
