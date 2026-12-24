// Atomic Tiptap Node for custom HTML islands (<figure>, <aside>, <iframe>,
// <audio>, <div class="video-embed">, or any custom interactive widget).
//
// Renders live in-place inside .prose so page-local <style> (such as dark-mode
// GIF filters) and site.css rules apply verbatim, while guaranteeing ProseMirror
// never alters the inner markup unless the author explicitly edits it.

import { Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  describeRawHtml,
  extractFigureImageInfo,
  buildFigureImageHtml,
} from './html-codec.js';

export const RawHtmlBlock = Node.create({
  name: 'rawHtmlBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  isolating: true,

  addAttributes() {
    return {
      rawHtml: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-raw-html') || '',
        renderHTML: (attrs) => ({
          'data-raw-html-block': 'true',
          'data-raw-html': attrs.rawHtml || '',
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-raw-html-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', HTMLAttributes];
  },

  addKeyboardShortcuts() {
    return {
      // Pressing Enter when a RawHtmlBlock is selected inserts a paragraph after it
      // so the author never gets trapped at the top or bottom of a figure.
      Enter: () => {
        const { selection } = this.editor.state;
        if (selection.node && selection.node.type.name === this.name) {
          const afterPos = selection.to;
          return this.editor
            .chain()
            .insertContentAt(afterPos, { type: 'paragraph' })
            .setTextSelection(afterPos + 1)
            .focus()
            .run();
        }
        return false;
      },
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let editingMode = null; // null | 'html' | 'figure'

      const dom = document.createElement('div');
      dom.className = 'raw-island';
      dom.contentEditable = 'false';

      const toolbar = document.createElement('div');
      toolbar.className = 'raw-island-bar';

      const badge = document.createElement('span');
      badge.className = 'raw-island-badge mono';

      const actions = document.createElement('div');
      actions.className = 'raw-island-actions';

      const figBtn = document.createElement('button');
      figBtn.type = 'button';
      figBtn.className = 'raw-island-btn';
      figBtn.textContent = '图片设置';

      const htmlBtn = document.createElement('button');
      htmlBtn.type = 'button';
      htmlBtn.className = 'raw-island-btn';
      htmlBtn.textContent = 'HTML';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'raw-island-btn';
      upBtn.title = '上移';
      upBtn.textContent = '↑';

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'raw-island-btn';
      downBtn.title = '下移';
      downBtn.textContent = '↓';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'raw-island-btn danger';
      delBtn.title = '删除块';
      delBtn.textContent = '×';

      actions.append(figBtn, htmlBtn, upBtn, downBtn, delBtn);
      toolbar.append(badge, actions);

      const preview = document.createElement('div');
      preview.className = 'raw-island-preview';

      const drawer = document.createElement('div');
      drawer.className = 'raw-island-drawer';
      drawer.hidden = true;

      dom.append(toolbar, preview, drawer);

      function updateRawHtml(nextHtml) {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos == null) return;
        const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
          ...currentNode.attrs,
          rawHtml: nextHtml,
        });
        editor.view.dispatch(tr);
      }

      function moveBlock(delta) {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos == null) return;
        const { doc } = editor.state;
        const $pos = doc.resolve(pos);
        const index = $pos.index(0);
        const targetIndex = index + delta;
        if (targetIndex < 0 || targetIndex >= doc.childCount) return;

        const movingNode = doc.child(index);
        const tr = editor.state.tr;
        tr.delete(pos, pos + movingNode.nodeSize);

        // Compute new insertion offset in the updated doc
        let insertPos = 0;
        for (let i = 0; i < targetIndex; i++) {
          insertPos += tr.doc.child(i).nodeSize;
        }
        tr.insert(insertPos, movingNode);
        editor.view.dispatch(tr.scrollIntoView());
        editor.commands.setNodeSelection(insertPos);
      }

      function deleteBlock() {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos == null) return;
        const tr = editor.state.tr.delete(pos, pos + currentNode.nodeSize);
        const safePos = Math.min(pos, tr.doc.content.size);
        tr.setSelection(TextSelection.near(tr.doc.resolve(safePos)));
        editor.view.dispatch(tr);
        editor.commands.focus();
      }

      function closeDrawer() {
        editingMode = null;
        drawer.hidden = true;
        drawer.innerHTML = '';
        htmlBtn.classList.remove('active');
        figBtn.classList.remove('active');
      }

      function openHtmlEditor() {
        if (editingMode === 'html') {
          closeDrawer();
          return;
        }
        editingMode = 'html';
        htmlBtn.classList.add('active');
        figBtn.classList.remove('active');
        drawer.hidden = false;
        drawer.innerHTML = `
          <div class="raw-drawer-head">
            <span class="mono">编辑块 HTML（Cmd+Enter 应用，Esc 取消）</span>
          </div>
          <textarea class="raw-html-textarea mono" rows="6" spellcheck="false"></textarea>
          <div class="raw-drawer-foot">
            <button type="button" class="ed-btn ed-btn-ghost" data-act="cancel">取消</button>
            <button type="button" class="ed-btn ed-btn-primary" data-act="apply">应用</button>
          </div>
        `;
        const ta = drawer.querySelector('textarea');
        ta.value = currentNode.attrs.rawHtml || '';
        const apply = () => {
          updateRawHtml(ta.value.trim());
          closeDrawer();
        };
        drawer.querySelector('[data-act="cancel"]').addEventListener('click', closeDrawer);
        drawer.querySelector('[data-act="apply"]').addEventListener('click', apply);
        ta.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            apply();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            closeDrawer();
          }
        });
        setTimeout(() => ta.focus(), 0);
      }

      function openFigureEditor() {
        const info = extractFigureImageInfo(currentNode.attrs.rawHtml);
        if (!info) return;
        if (editingMode === 'figure') {
          closeDrawer();
          return;
        }
        editingMode = 'figure';
        figBtn.classList.add('active');
        htmlBtn.classList.remove('active');
        drawer.hidden = false;
        drawer.innerHTML = `
          <div class="raw-fig-grid">
            <label>
              <span>图片路径 (src)</span>
              <input type="text" class="ed-input mono" data-f="src">
            </label>
            <label>
              <span>替代文本 (alt)</span>
              <input type="text" class="ed-input" data-f="alt" placeholder="描述图片内容...">
            </label>
            <label>
              <span>图注 (figcaption，可选)</span>
              <input type="text" class="ed-input" data-f="caption" placeholder="显示在图片下方的小字...">
            </label>
            <label class="raw-check-row">
              <input type="checkbox" data-f="sketch">
              <span>手绘反相样式 (<code>figure.sketch</code>，适配暗色主题)</span>
            </label>
          </div>
          <div class="raw-drawer-foot">
            <button type="button" class="ed-btn ed-btn-ghost" data-act="cancel">取消</button>
            <button type="button" class="ed-btn ed-btn-primary" data-act="apply">应用</button>
          </div>
        `;
        const srcEl = drawer.querySelector('[data-f="src"]');
        const altEl = drawer.querySelector('[data-f="alt"]');
        const capEl = drawer.querySelector('[data-f="caption"]');
        const sketchEl = drawer.querySelector('[data-f="sketch"]');
        srcEl.value = info.src;
        altEl.value = info.alt;
        capEl.value = info.caption;
        sketchEl.checked = info.isSketch;

        const apply = () => {
          const next = buildFigureImageHtml({
            src: srcEl.value.trim() || info.src,
            alt: altEl.value,
            caption: capEl.value,
            isSketch: sketchEl.checked,
          });
          updateRawHtml(next);
          closeDrawer();
        };

        drawer.querySelector('[data-act="cancel"]').addEventListener('click', closeDrawer);
        drawer.querySelector('[data-act="apply"]').addEventListener('click', apply);
        drawer.querySelectorAll('input').forEach((inp) => {
          inp.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              apply();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              closeDrawer();
            }
          });
        });
        setTimeout(() => altEl.focus(), 0);
      }

      function render() {
        const html = currentNode.attrs.rawHtml || '';
        badge.textContent = describeRawHtml(html);
        preview.innerHTML = html;
        figBtn.hidden = !extractFigureImageInfo(html);
      }

      // Prevent ProseMirror from swallowing clicks inside our controls/drawer
      toolbar.addEventListener('mousedown', (e) => e.stopPropagation());
      drawer.addEventListener('mousedown', (e) => e.stopPropagation());
      figBtn.addEventListener('click', (e) => { e.stopPropagation(); openFigureEditor(); });
      htmlBtn.addEventListener('click', (e) => { e.stopPropagation(); openHtmlEditor(); });
      upBtn.addEventListener('click', (e) => { e.stopPropagation(); moveBlock(-1); });
      downBtn.addEventListener('click', (e) => { e.stopPropagation(); moveBlock(1); });
      delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteBlock(); });

      render();

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== currentNode.type.name) return false;
          currentNode = updatedNode;
          render();
          return true;
        },
        selectNode() {
          dom.classList.add('is-selected');
        },
        deselectNode() {
          dom.classList.remove('is-selected');
          closeDrawer();
        },
        stopEvent(event) {
          return drawer.contains(event.target) || toolbar.contains(event.target);
        },
        ignoreMutation() {
          return true;
        },
      };
    };
  },
});
