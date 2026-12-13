/**
 * Content page — Templates (master/detail) and Buttons (drag-reorderable table).
 *
 * All network I/O goes through the store (never `fetch`). Writes use
 * `store.mutate` (optimistic where the IA allows it) or store actions.
 */
import {
  createTable,
  createModal,
  createConfirm,
  createFilterBar,
  toast,
  badge,
  field,
  input,
  select,
  emptyState,
  errorState,
  skeleton,
  button,
  toggle,
  preserveView,
} from '../primitives.js';
import { store } from '../data/store.js';
import { buildReferencePanel, ARRAY_VARS } from './content-reference.js';

const PAGE_CSS = `
.content-segments {
  display: flex;
  gap: var(--sp-4);
  height: var(--h-segment);
  border-bottom: var(--bw) solid var(--c-border);
}
.content-segment {
  height: 100%;
  padding: 0;
  border: 0;
  border-bottom: var(--bw) solid transparent;
  background: transparent;
  color: var(--c-text-2);
  font-size: var(--fs-2);
  line-height: var(--lh);
  cursor: pointer;
}
.content-segment:hover { color: var(--c-text-1); }
.content-segment:focus-visible {
  outline: none;
  box-shadow: var(--ring);
  border-radius: var(--r-control);
}
.content-segment.is-active {
  color: var(--c-text-1);
  font-weight: var(--fw-medium);
  border-bottom-color: var(--c-text-1);
}
.content-split {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-6);
  margin-top: var(--sp-3);
}
.content-list {
  flex: none;
  width: var(--w-list);
  border: var(--bw) solid var(--c-border);
  border-radius: var(--r-panel);
  background: var(--c-surface);
  overflow: hidden;
}
.content-list-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: var(--sp-12);
  padding: 0 var(--sp-2) 0 var(--sp-3);
  border-bottom: var(--bw) solid var(--c-border);
}
.content-list-item:last-child { border-bottom: 0; }
.content-list-item.is-selected { background: var(--c-selected); }
.content-list-select {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: var(--sp-0);
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.content-list-select:focus-visible {
  outline: none;
  box-shadow: var(--ring);
  border-radius: var(--r-control);
}
.content-list-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-2);
  font-weight: var(--fw-medium);
  color: var(--c-text-1);
}
.content-list-id {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: var(--fs-1);
  color: var(--c-text-2);
}
.content-editor {
  flex: 1 1 auto;
  min-width: 0;
  max-width: calc(var(--w-modal) * 1.5);
  border: var(--bw) solid var(--c-border);
  border-radius: var(--r-panel);
  background: var(--c-surface);
}
.content-editor-body {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-4);
}
.content-editor-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--sp-2);
}
.content-editor-title {
  font-size: var(--fs-3);
  font-weight: var(--fw-medium);
  color: var(--c-text-1);
}
.content-mono {
  font-family: var(--font-mono);
  font-size: var(--fs-1);
  color: var(--c-text-2);
}
.content-editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  border-top: var(--bw) solid var(--c-border);
}
.content-preview {
  margin: 0;
  padding: var(--sp-3);
  border: var(--bw) solid var(--c-border);
  border-radius: var(--r-control);
  background: var(--c-canvas);
  color: var(--c-text-1);
  font-family: var(--font-mono);
  font-size: var(--fs-2);
  line-height: var(--lh);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-height: var(--sp-12);
}
.content-caption {
  font-size: var(--fs-1);
  color: var(--c-text-2);
}
.content-usage {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--sp-2);
  font-size: var(--fs-2);
  color: var(--c-text-2);
}
.content-usage summary { cursor: pointer; color: var(--c-text-2); }
.content-usage summary:focus-visible {
  outline: none;
  box-shadow: var(--ring);
  border-radius: var(--r-control);
}
.content-usage-list {
  margin: var(--sp-1) 0 0;
  padding-left: var(--sp-4);
  font-size: var(--fs-1);
  color: var(--c-text-2);
}
.content-link {
  color: var(--c-link);
  text-decoration: none;
}
.content-link:hover { text-decoration: underline; }
.content-drag {
  cursor: grab;
  touch-action: none;
}
.content-drag:active { cursor: grabbing; }
.content-empty {
  padding: var(--sp-6);
  font-size: var(--fs-2);
  color: var(--c-text-2);
}
.content-main-select {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}
`;

const clone = (value) => {
  if (value == null) return value;
  try {
    return globalThis.structuredClone ? globalThis.structuredClone(value) : JSON.parse(JSON.stringify(value));
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
};

const emptyForm = () => ({ id: '', name: '', description: '', body: '', enabled: true });

const ARRAY_VAR_SET = new Set(ARRAY_VARS);
const DEFAULT_LITERAL = 'N/A';

/** Text inserted for a variable chip. Arrays expand to a ready-to-edit loop. */
function insertionFor(path, indent) {
  if (ARRAY_VAR_SET.has(path)) {
    return `{{#each ${path}}}\n${indent}  {{this.field}}\n${indent}{{/each}}`;
  }
  return `{{${path} | default:"${DEFAULT_LITERAL}"}}`;
}

/** Leading whitespace of the line the caret sits on, for aligned inserts. */
function lineIndentBefore(text, position) {
  const lineStart = text.lastIndexOf('\n', Math.max(0, position - 1)) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart, position));
  return match ? match[0] : '';
}


function wireButton(b) {
  // The canonical runtime name is 'dom-copy'; older configs may say
  // 'dom-selector'. Normalize on read so both round-trip through this UI.
  const isDom = b.actionType === 'dom-copy' || b.actionType === 'dom-selector';
  return {
    id: b.id,
    label: b.label,
    enabled: b.enabled !== false,
    order: Number.isFinite(b.order) ? b.order : 0,
    actionType: isDom ? 'dom-copy' : 'template-export',
    domSelector: isDom ? (b.domSelector || null) : null,
    templateId: b.templateId == null ? null : b.templateId,
  };
}

export default {
  mount({ route, segment, navigate }) {
    let alive = true;
    const saved = store.loadTableState('content') || {};
    const hasExplicitSegment = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).length > 1;
    const savedSegment = saved.segment === 'buttons' || saved.segment === 'templates' ? saved.segment : null;
    const initialSegment = hasExplicitSegment ? segment : (savedSegment || segment || 'templates');
    if (!hasExplicitSegment && savedSegment && savedSegment !== segment) {
      navigate('content', savedSegment);
    }

    const s = {
      segment: initialSegment === 'buttons' ? 'buttons' : 'templates',
      search: typeof saved.search === 'string' ? saved.search : '',
      selectedId: saved.filters && typeof saved.filters.selectedId === 'string' ? saved.filters.selectedId : null,
      sort: saved.sort ?? null,
      templates: [],
      buttons: [],
      mainCopy: null,
      loaded: false,
      loading: true,
      error: null,
      creating: false,
      form: null,
      dirty: false,
      saveBusy: false,
      inlineError: null,
      focusHandleId: null,
      retryTimer: null,
      dirtyHook: null,
    };

    let templateBar = null;
    let listHost = null;
    let editorHost = null;
    let referencePanel = null;
    let referenceOpen = false;
    let buttonsTable = null;
    let buttonsHost = null;
    let buttonsCount = null;
    let mainCopySelect = null;
    let segmentBar = null;

    /* -------------------------------------------------------------- helpers */

    function logError(err) {
      s.inlineError = err && err.message ? err.message : String(err);
    }

    function baseFormFor(template) {
      if (!template) return emptyForm();
      return {
        id: template.id,
        name: template.name || '',
        description: template.description || '',
        body: template.body || '',
        enabled: template.enabled !== false,
      };
    }

    function selectedTemplate() {
      if (s.creating) return null;
      return s.templates.find((t) => t.id === s.selectedId) || null;
    }

    function syncFromStore() {
      const bundle = store.state.config.templates || {};
      s.templates = Array.isArray(bundle.templates) ? bundle.templates.slice() : [];
      s.buttons = Array.isArray(bundle.dropdownButtons)
        ? bundle.dropdownButtons.map(wireButton)
        : (Array.isArray(store.state.config.buttons) ? store.state.config.buttons.map(wireButton) : []);
      s.mainCopy = bundle.mainCopyTemplateId || null;
      s.loaded = store.state.ui.loaded.templates === true;
      if (s.selectedId && !s.templates.some((t) => t.id === s.selectedId)) {
        s.selectedId = null;
        s.form = null;
        s.dirty = false;
      }
      if (!s.creating && s.selectedId && !s.dirty) {
        s.form = baseFormFor(s.templates.find((t) => t.id === s.selectedId));
      }
    }

    function markDirty() {
      const base = s.creating ? emptyForm() : baseFormFor(selectedTemplate());
      s.dirty = JSON.stringify(s.form) !== JSON.stringify(base);
      const hook = s.dirtyHook;
      if (hook) hook(s.dirty);
    }

    function persist() {
      store.saveTableState('content', {
        segment: s.segment,
        search: s.search,
        filters: { selectedId: s.selectedId },
        sort: s.sort,
      });
    }

    function setSegment(next) {
      if (next !== 'templates' && next !== 'buttons') return;
      if (next === s.segment) return;
      if (s.dirty) {
        createConfirm({
          title: `Discard unsaved changes to ${s.form && s.form.name ? s.form.name : 'this template'}?`,
          message: 'Switching segments discards the edits currently in the editor.',
          confirmLabel: 'Discard',
          destructive: true,
        }).then((ok) => {
          if (!alive || !ok) return;
          s.dirty = false;
          s.inlineError = null;
          s.segment = next;
          persist();
          navigate('content', next);
        });
        return;
      }
      s.segment = next;
      s.inlineError = null;
      persist();
      navigate('content', next);
    }

    function buildSegments() {
      const bar = document.createElement('div');
      bar.className = 'content-segments';
      bar.setAttribute('role', 'tablist');
      bar.setAttribute('aria-label', 'Content segments');
      const tabs = [
        { id: 'templates', label: 'Templates' },
        { id: 'buttons', label: 'Buttons' },
      ];
      for (const tab of tabs) {
        const active = tab.id === s.segment;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `content-segment${active ? ' is-active' : ''}`;
        btn.textContent = tab.label;
        btn.dataset.contentSegment = tab.id;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active ? 0 : -1;
        btn.addEventListener('click', () => setSegment(tab.id));
        btn.addEventListener('keydown', (event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const index = tabs.findIndex((item) => item.id === tab.id);
          const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
          setSegment(next.id);
        });
        bar.appendChild(btn);
      }
      return bar;
    }

    function renderSegments() {
      if (!segmentBar) return;
      const active = segmentBar.querySelector('.content-segment.is-active');
      for (const node of segmentBar.querySelectorAll('[data-content-segment]')) {
        const on = node.dataset.contentSegment === s.segment;
        node.classList.toggle('is-active', on);
        node.setAttribute('aria-selected', on ? 'true' : 'false');
        node.tabIndex = on ? 0 : -1;
      }
      if (active && active.dataset.contentSegment !== s.segment) {
        const next = segmentBar.querySelector(`[data-content-segment="${s.segment}"]`);
        if (next) next.focus();
      }
    }

    /* ------------------------------------------------------------- loading */

    async function loadData(force) {
      if (s.loading && !force && s.error) return;
      const already = store.state.ui.loaded.templates === true;
      s.loading = !already;
      s.error = null;
      render();
      try {
        await store.load('templates');
        if (!alive) return;
        syncFromStore();
        s.loading = false;
        s.error = null;
      } catch (err) {
        if (!alive) return;
        s.loading = false;
        s.error = err && err.message ? err.message : 'Request failed.';
      }
      render();
    }

    function refreshQuietly() {
      if (!alive || s.loading || s.dirty) return;
      store.load('templates')
        .then(() => {
          if (!alive) return;
          const before = bundleSignature();
          syncFromStore();
          /* Identical payload (the common case for a periodic config.changed
             echo) must not tear down the editor or its caret. */
          if (bundleSignature() === before) return;
          render();
        })
        .catch(() => { /* the error banner stays owned by the explicit load */ });
    }

    function bundleSignature() {
      try {
        return JSON.stringify([s.templates, s.buttons, s.mainCopy]);
      } catch {
        return String(Date.now());
      }
    }

    /* --------------------------------------------------------- templates UI */

    function filteredTemplates() {
      const q = s.search.trim().toLowerCase();
      if (!q) return s.templates;
      return s.templates.filter((t) => `${t.name || ''} ${t.id || ''}`.toLowerCase().includes(q));
    }

    function renderTemplates() {
      host.replaceChildren();
      host.appendChild(templateBar ? templateBar.el : createTemplatesBar());
      if (templateBar) {
        templateBar.setCount({
          shown: filteredTemplates().length,
          total: s.templates.length,
          label: `${filteredTemplates().length} of ${s.templates.length} templates`,
        });
      }
      if (s.loading) {
        const wrap = document.createElement('div');
        wrap.className = 'content-split';
        const list = document.createElement('div');
        list.className = 'content-list';
        list.appendChild(skeleton({ rows: 8 }));
        wrap.appendChild(list);
        host.appendChild(wrap);
        return;
      }
      if (s.error) {
        host.appendChild(errorState({ message: `Couldn't load templates.\n${s.error}`, retry: () => loadData(true) }));
        return;
      }
      const split = document.createElement('div');
      split.className = 'content-split';
      listHost = document.createElement('div');
      listHost.className = 'content-list';
      editorHost = document.createElement('div');
      editorHost.className = 'content-editor';
      split.append(listHost, editorHost);
      host.appendChild(split);
      renderTemplateList();
      renderEditor();
    }

    function createTemplatesBar() {
      templateBar = createFilterBar({
        search: {
          value: s.search,
          placeholder: 'Search templates',
          onChange: (value) => {
            s.search = value;
            persist();
            renderTemplateList();
            if (templateBar) {
              templateBar.setCount({
                shown: filteredTemplates().length,
                total: s.templates.length,
                label: `${filteredTemplates().length} of ${s.templates.length} templates`,
              });
            }
          },
        },
        actions: [{
          label: 'New template',
          variant: 'primary',
          disabled: !!s.error,
          title: s.error ? 'Templates could not be loaded' : undefined,
          onClick: startCreate,
        }],
        count: {
          shown: filteredTemplates().length,
          total: s.templates.length,
          label: `${filteredTemplates().length} of ${s.templates.length} templates`,
        },
      });
      return templateBar.el;
    }

    function renderTemplateList() {
      if (!listHost) return;
      listHost.replaceChildren();
      const list = filteredTemplates();
      if (!s.templates.length) {
        listHost.appendChild(emptyState({
          title: 'No templates yet.',
          hint: 'Create a template to use in dropdown buttons.',
          action: { label: 'New template', onClick: startCreate },
        }));
        return;
      }
      if (!list.length) {
        listHost.appendChild(emptyState({
          title: 'No templates match this search.',
          hint: 'Clear the search to see all templates.',
        }));
        return;
      }
      for (const template of list) {
        const item = document.createElement('div');
        item.className = `content-list-item${template.id === s.selectedId ? ' is-selected' : ''}`;
        item.dataset.templateId = template.id;

        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.className = 'content-list-select';
        selectBtn.dataset.templateSelect = template.id;
        selectBtn.setAttribute('aria-pressed', template.id === s.selectedId ? 'true' : 'false');
        const name = document.createElement('span');
        name.className = 'content-list-name';
        name.textContent = template.name || template.id;
        const id = document.createElement('span');
        id.className = 'content-list-id';
        id.textContent = template.id;
        selectBtn.append(name, id);
        selectBtn.addEventListener('click', () => selectTemplate(template.id));
        item.appendChild(selectBtn);

        if (s.mainCopy === template.id) item.appendChild(badge('Main'));

        const enabled = toggle({
          checked: template.enabled !== false,
          label: `Enabled for ${template.name || template.id}`,
          onChange: (next) => setTemplateEnabled(template, next),
        });
        enabled.dataset.templateToggle = template.id;
        item.appendChild(enabled);

        listHost.appendChild(item);
      }
    }

    async function selectTemplate(id) {
      if (s.dirty) {
        const ok = await createConfirm({
          title: `Discard unsaved changes to ${s.form && s.form.name ? s.form.name : 'this template'}?`,
          message: 'Opening another template discards the edits currently in the editor.',
          confirmLabel: 'Discard',
          destructive: true,
        });
        if (!alive || !ok) return;
      }
      if (s.creating) s.creating = false;
      s.dirty = false;
      s.inlineError = null;
      s.selectedId = id;
      s.form = baseFormFor(s.templates.find((t) => t.id === id));
      persist();
      renderTemplates();
    }

    function startCreate() {
      if (s.dirty) {
        createConfirm({
          title: `Discard unsaved changes to ${s.form && s.form.name ? s.form.name : 'this template'}?`,
          message: 'Creating a new template discards the edits currently in the editor.',
          confirmLabel: 'Discard',
          destructive: true,
        }).then((ok) => {
          if (!alive || !ok) return;
          s.creating = true;
          s.selectedId = null;
          s.dirty = false;
          s.inlineError = null;
          s.form = emptyForm();
          persist();
          renderTemplates();
          const first = editorHost && editorHost.querySelector('input');
          if (first) first.focus();
        });
        return;
      }
      s.creating = true;
      s.selectedId = null;
      s.dirty = false;
      s.inlineError = null;
      s.form = emptyForm();
      persist();
      renderTemplates();
      const first = editorHost && editorHost.querySelector('input');
      if (first) first.focus();
    }

    function disposeReference() {
      if (referencePanel) {
        try { referencePanel.dispose(); } catch { /* already detached */ }
        referencePanel = null;
      }
    }

    function renderEditor() {
      if (!editorHost) return;
      disposeReference();
      editorHost.replaceChildren();

      if (!s.creating && !s.selectedId) {
        const muted = document.createElement('div');
        muted.className = 'content-empty';
        muted.textContent = 'Select a template or create one.';
        editorHost.appendChild(muted);
        return;
      }

      if (!s.form) s.form = s.creating ? emptyForm() : baseFormFor(selectedTemplate());

      const template = selectedTemplate();
      const body = document.createElement('div');
      body.className = 'content-editor-body';

      const head = document.createElement('div');
      head.className = 'content-editor-head';
      const title = document.createElement('div');
      title.className = 'content-editor-title';
      title.textContent = s.creating ? 'New template' : (template && template.name ? template.name : 'Template');
      const meta = document.createElement('div');
      meta.className = 'content-mono';
      const revision = store.state.config.revision;
      meta.textContent = s.creating
        ? 'unsaved'
        : `${s.form.id}${Number.isFinite(revision) ? ` · rev ${revision}` : ''}`;
      const headRight = document.createElement('div');
      headRight.className = 'content-editor-head-right';
      const referenceBtn = button('Reference', {
        variant: 'ghost',
        title: 'Show or hide the template syntax and variable reference',
      });
      referenceBtn.dataset.action = 'toggle-reference';
      referenceBtn.setAttribute('aria-pressed', referenceOpen ? 'true' : 'false');
      headRight.append(meta, referenceBtn);
      head.append(title, headRight);
      body.appendChild(head);

      const banner = document.createElement('div');
      banner.className = 'ui-banner ui-banner--danger';
      banner.setAttribute('role', 'alert');
      banner.hidden = !s.inlineError;
      if (s.inlineError) banner.textContent = s.inlineError;
      body.appendChild(banner);

      const idInput = input({
        value: s.form.id,
        mono: true,
        disabled: !s.creating,
        maxLength: 100,
        ariaLabel: 'Template id',
        onInput: (event) => {
          s.form.id = event.target.value;
          markDirty();
          syncSaveState();
        },
      });
      if (!s.creating) idInput.title = 'The template id cannot be changed.';
      body.appendChild(field({ label: 'ID', input: idInput, hint: s.creating ? 'Letters, digits, _ . : - · max 100' : undefined }));

      const nameInput = input({
        value: s.form.name,
        maxLength: 200,
        ariaLabel: 'Template name',
        onInput: (event) => {
          s.form.name = event.target.value;
          markDirty();
          syncSaveState();
        },
      });
      body.appendChild(field({ label: 'Name', input: nameInput }));

      const descriptionInput = input({
        type: 'textarea',
        value: s.form.description,
        maxLength: 1000,
        ariaLabel: 'Template description',
        onInput: (event) => {
          s.form.description = event.target.value;
          markDirty();
          syncSaveState();
        },
      });
      descriptionInput.rows = 2;
      body.appendChild(field({ label: 'Description', input: descriptionInput }));

      const preview = document.createElement('pre');
      preview.className = 'content-preview';
      preview.dataset.preview = 'true';
      preview.textContent = s.form.body || '';

      const bodyInput = input({
        type: 'textarea',
        value: s.form.body,
        mono: true,
        maxLength: 200000,
        ariaLabel: 'Template body',
        onInput: (event) => {
          s.form.body = event.target.value;
          preview.textContent = s.form.body;
          markDirty();
          syncSaveState();
        },
      });
      bodyInput.rows = 12;
      bodyInput.dataset.bodyInput = 'true';
      let bodyHasCaret = false;
      bodyInput.addEventListener('focus', () => { bodyHasCaret = true; });
      bodyInput.addEventListener('select', () => { bodyHasCaret = true; });
      bodyInput.addEventListener('click', () => { bodyHasCaret = true; });
      bodyInput.addEventListener('keyup', () => { bodyHasCaret = true; });

      function insertAtCursor(path) {
        const text = s.form.body || '';
        const hasCaret = bodyHasCaret && typeof bodyInput.selectionStart === 'number';
        const start = hasCaret ? bodyInput.selectionStart : text.length;
        const end = hasCaret ? bodyInput.selectionEnd : text.length;
        const indent = lineIndentBefore(text, start);
        const snippet = insertionFor(path, indent);
        const next = text.slice(0, start) + snippet + text.slice(end);
        s.form.body = next;
        bodyInput.value = next;
        preview.textContent = next;
        markDirty();
        syncSaveState();
        const caret = start + snippet.length;
        bodyHasCaret = true;
        bodyInput.focus({ preventScroll: false });
        try { bodyInput.setSelectionRange(caret, caret); } catch { /* no-op */ }
      }

      const bodyField = field({ label: 'Body', input: bodyInput });
      body.appendChild(bodyField);

      /* Reference panel: mounted between Body and the preview, collapsed by
         default, and never a drawer so the Save bar stays reachable. */
      const refSlot = document.createElement('div');
      refSlot.className = 'content-ref-slot';
      refSlot.hidden = !referenceOpen;
      body.appendChild(refSlot);

      const panel = buildReferencePanel({ onInsert: insertAtCursor });
      referencePanel = panel;
      refSlot.appendChild(panel.el);

      referenceBtn.addEventListener('click', () => {
        referenceOpen = !referenceOpen;
        refSlot.hidden = !referenceOpen;
        referenceBtn.setAttribute('aria-pressed', referenceOpen ? 'true' : 'false');
        if (referenceOpen) {
          const focusTarget = panel.el.querySelector('[data-ref-search]');
          if (focusTarget) focusTarget.focus({ preventScroll: true });
        } else if (refSlot.contains(document.activeElement)) {
          referenceBtn.focus({ preventScroll: true });
        }
      });

      const previewHead = document.createElement('div');
      previewHead.className = 'content-caption';
      previewHead.textContent = 'Substitution preview';
      const caption = document.createElement('div');
      caption.className = 'content-caption';
      caption.textContent = 'Preview shows the stored body verbatim.';
      body.append(previewHead, preview, caption);

      const usage = document.createElement('div');
      usage.className = 'content-usage';
      const usedBy = template ? s.buttons.filter((b) => b.templateId === template.id) : [];
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = `Used by ${usedBy.length} ${usedBy.length === 1 ? 'button' : 'buttons'}`;
      details.appendChild(summary);
      if (usedBy.length) {
        const list = document.createElement('ul');
        list.className = 'content-usage-list';
        for (const used of usedBy) {
          const li = document.createElement('li');
          li.textContent = `${used.label} (${used.id})`;
          list.appendChild(li);
        }
        details.appendChild(list);
      }
      usage.appendChild(details);
      if (template && s.mainCopy === template.id) {
        const main = document.createElement('span');
        main.className = 'ui-muted';
        main.textContent = 'Main copy template';
        usage.appendChild(main);
      }
      body.appendChild(usage);

      const enabledToggle = toggle({
        checked: s.form.enabled,
        label: 'Template enabled',
        onChange: (next) => {
          s.form.enabled = next;
          markDirty();
          syncSaveState();
        },
      });
      const enabledWrap = document.createElement('div');
      enabledWrap.className = 'ui-row';
      const enabledLabel = document.createElement('span');
      enabledLabel.style.setProperty('font-size', 'var(--fs-2)');
      enabledLabel.textContent = 'Enabled';
      enabledWrap.append(enabledToggle, enabledLabel);
      body.appendChild(enabledWrap);

      const actions = document.createElement('div');
      actions.className = 'content-editor-actions';

      const saveBtn = button('Save', {
        variant: 'primary',
        disabled: !s.dirty || s.saveBusy,
        title: !s.dirty ? 'No changes to save.' : (s.saveBusy ? 'Saving…' : undefined),
        onClick: saveTemplate,
      });
      saveBtn.dataset.action = 'save-template';

      const mainBtn = button('Set as main', {
        variant: 'secondary',
        hidden: false,
        disabled: s.creating || !template || s.mainCopy === template.id,
        title: s.creating ? 'Save the template first.' : (template && s.mainCopy === template.id ? 'This is already the main copy template.' : undefined),
        onClick: () => {
          if (template) setMainCopy(template.id);
        },
      });
      mainBtn.dataset.action = 'set-main';
      if (template && s.mainCopy === template.id) mainBtn.hidden = true;

      const deleteBtn = button('Delete', {
        variant: 'danger',
        disabled: s.creating || !template,
        title: s.creating ? 'Save the template first.' : undefined,
        onClick: () => {
          if (template) openDeleteTemplate(template);
        },
      });
      deleteBtn.dataset.action = 'delete-template';

      const revertBtn = button('Revert', {
        variant: 'ghost',
        disabled: !s.dirty,
        title: !s.dirty ? 'No changes to revert.' : undefined,
        onClick: () => {
          s.form = s.creating ? emptyForm() : baseFormFor(selectedTemplate());
          s.inlineError = null;
          s.dirty = false;
          renderEditor();
        },
      });
      revertBtn.dataset.action = 'revert-template';

      actions.append(saveBtn, mainBtn, deleteBtn, revertBtn);
      editorHost.append(body, actions);

      s.dirtyHook = () => syncSaveState();
      markDirty();
      syncSaveState();

      function syncSaveState() {
        if (!saveBtn.isConnected) return;
        saveBtn.disabled = !s.dirty || s.saveBusy;
        saveBtn.title = !s.dirty ? 'No changes to save.' : (s.saveBusy ? 'Saving…' : '');
        revertBtn.disabled = !s.dirty;
        revertBtn.title = !s.dirty ? 'No changes to revert.' : '';
      }
    }

    async function saveTemplate() {
      if (s.saveBusy || !s.form) return;
      if (s.retryTimer) {
        clearInterval(s.retryTimer);
        s.retryTimer = null;
      }
      s.inlineError = null;
      s.saveBusy = true;
      const btn = editorHost && editorHost.querySelector('[data-action="save-template"]');
      const idleLabel = btn ? btn.textContent : 'Save';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Saving…';
      }
      try {
        const wasCreating = s.creating;
        const payload = {
          id: s.form.id,
          name: s.form.name,
          description: s.form.description,
          body: s.form.body,
          enabled: s.form.enabled,
        };
        const result = await store.mutate({
          key: 'config.templates',
          request: () => (wasCreating
            ? store.actions.templates.create(payload)
            : store.actions.templates.update(payload.id, payload)),
          reconcile: (current, res) => {
            const templates = wasCreating
              ? current.templates.concat([res.template])
              : current.templates.map((t) => (t.id === res.template.id ? res.template : t));
            return { ...current, templates };
          },
        });
        if (!alive) return;
        s.saveBusy = false;
        s.creating = false;
        s.selectedId = result && result.template ? result.template.id : s.form.id;
        s.dirty = false;
        syncFromStore();
        s.form = baseFormFor(s.templates.find((t) => t.id === s.selectedId));
        renderTemplates();
        toast(`Template "${s.selectedId}" saved.`, { kind: 'success' });
      } catch (err) {
        if (!alive) return;
        s.saveBusy = false;
        s.inlineError = err && err.message ? err.message : 'Request failed.';
        if (btn && btn.isConnected) {
          btn.textContent = idleLabel;
          btn.disabled = false;
        }
        if (err && err.status === 429 && Number.isFinite(err.retryAfter) && btn) {
          let remaining = err.retryAfter;
          btn.textContent = `Retry in ${remaining}s`;
          btn.disabled = true;
          s.retryTimer = setInterval(() => {
            remaining -= 1;
            if (!alive || !btn.isConnected) {
              clearInterval(s.retryTimer);
              s.retryTimer = null;
              return;
            }
            if (remaining <= 0) {
              clearInterval(s.retryTimer);
              s.retryTimer = null;
              btn.textContent = idleLabel;
              btn.disabled = !s.dirty;
            } else {
              btn.textContent = `Retry in ${remaining}s`;
            }
          }, 1000);
        }
        renderEditor();
      }
    }

    async function setTemplateEnabled(template, next) {
      const updated = { ...template, enabled: next };
      s.templates = s.templates.map((t) => (t.id === template.id ? updated : t));
      try {
        await store.mutate({
          key: 'config.templates',
          optimistic: (current) => ({
            ...current,
            templates: current.templates.map((t) => (t.id === template.id ? updated : t)),
          }),
          request: () => store.actions.templates.update(template.id, {
            id: template.id,
            name: template.name,
            description: template.description || '',
            body: template.body,
            enabled: next,
          }),
          reconcile: (current, res) => ({
            ...current,
            templates: current.templates.map((t) => (t.id === res.template.id ? res.template : t)),
          }),
        });
        if (!alive) return;
        syncFromStore();
        if (!s.dirty && s.selectedId === template.id) {
          s.form = baseFormFor(s.templates.find((t) => t.id === template.id));
        }
        renderTemplateList();
      } catch (err) {
        if (!alive) return;
        syncFromStore();
        renderTemplates();
        toast(err && err.message ? err.message : 'Request failed.', { kind: 'danger' });
      }
    }

    async function setMainCopy(id) {
      if (!id || id === s.mainCopy) return;
      const previous = s.mainCopy;
      s.mainCopy = id;
      if (s.segment === 'buttons') {
        if (mainCopySelect) mainCopySelect.value = id;
      } else {
        renderTemplateList();
        renderEditor();
      }
      try {
        await store.mutate({
          key: 'config.templates',
          optimistic: (current) => ({ ...current, mainCopyTemplateId: id }),
          request: () => store.actions.templates.updateBundle({ mainCopyTemplateId: id }),
          reconcile: (current, res) => (res && res.templates ? res.templates : current),
        });
        if (!alive) return;
        syncFromStore();
        render();
      } catch (err) {
        if (!alive) return;
        s.mainCopy = previous;
        syncFromStore();
        render();
        toast(err && err.message ? err.message : 'Request failed.', { kind: 'danger' });
      }
    }

    function openDeleteTemplate(template) {
      const phraseInput = input({
        type: 'text',
        placeholder: template.id,
        ariaLabel: 'Confirmation phrase',
        autocomplete: 'off',
      });
      const phraseField = field({
        label: 'Type the exact phrase to confirm',
        input: phraseInput,
        hint: template.id,
        required: true,
      });
      const confirmBtn = button('Delete', { variant: 'danger', disabled: true, title: `Type ${template.id} to enable` });
      const cancelBtn = button('Cancel', { variant: 'secondary' });
      const goButtons = button('Go to Buttons', { variant: 'secondary' });
      goButtons.hidden = true;

      const body = document.createElement('div');
      body.className = 'ui-confirm-body';
      const msg = document.createElement('p');
      msg.className = 'ui-confirm-msg';
      msg.textContent = `Deleting "${template.name || template.id}" cannot be undone. Buttons that export it and the main copy selection must be repointed first.`;
      body.append(msg, phraseField);

      let modal = null;
      const close = () => { if (modal) modal.close(); };
      cancelBtn.addEventListener('click', close);
      goButtons.addEventListener('click', () => {
        close();
        if (s.dirty) {
          s.dirty = false;
        }
        setSegment('buttons');
      });

      modal = createModal({
        title: `Delete template ${template.name || template.id}?`,
        variant: 'confirm',
        body,
        actions: [goButtons, cancelBtn, confirmBtn],
        initialFocus: phraseInput,
        onCancel: close,
      });

      phraseInput.addEventListener('input', () => {
        const ok = phraseInput.value === template.id;
        confirmBtn.disabled = !ok;
        confirmBtn.title = ok ? '' : `Type ${template.id} to enable`;
      });

      confirmBtn.addEventListener('click', async () => {
        if (confirmBtn.disabled) return;
        modal.setBusy(true);
        modal.setError(null);
        try {
          await store.mutate({
            key: 'config.templates',
            request: () => store.actions.templates.remove(template.id),
            reconcile: (current) => ({
              ...current,
              templates: current.templates.filter((t) => t.id !== template.id),
            }),
          });
          if (!alive) return;
          modal.close();
          s.selectedId = null;
          s.form = null;
          s.dirty = false;
          syncFromStore();
          render();
          toast(`Template "${template.id}" deleted.`, { kind: 'success' });
        } catch (err) {
          if (!alive) return;
          modal.setBusy(false);
          modal.setError(err && err.message ? err.message : 'Request failed.');
          const message = err && err.message ? err.message : '';
          const repoint = message.startsWith(`Template "${template.id}" is still used by button`) || message.startsWith(`Template "${template.id}" is the main copy template`);
          goButtons.hidden = !repoint;
          if (message.startsWith(`Template "${template.id}" is the main copy template`)) {
            goButtons.textContent = 'Change main copy';
          } else {
            goButtons.textContent = 'Go to Buttons';
          }
          phraseInput.disabled = false;
          confirmBtn.disabled = phraseInput.value !== template.id;
        }
      });

      modal.open();
    }

    /* ----------------------------------------------------------- buttons UI */

    function templateName(templateId) {
      const found = s.templates.find((t) => t.id === templateId);
      return found ? (found.name || found.id) : null;
    }

    function shapedButtons() {
      return s.buttons.map((b) => ({
        ...b,
        templateName: b.templateId ? templateName(b.templateId) : null,
      }));
    }

    function renderButtons() {
      host.replaceChildren();
      if (s.loading) {
        const wrap = document.createElement('div');
        wrap.className = 'ui-stack';
        wrap.appendChild(createButtonsBar(true));
        wrap.appendChild(skeleton({ rows: 8 }));
        host.appendChild(wrap);
        return;
      }
      if (s.error) {
        host.appendChild(createButtonsBar(true));
        host.appendChild(errorState({ message: `Couldn't load buttons.\n${s.error}`, retry: () => loadData(true) }));
        return;
      }
      host.appendChild(createButtonsBar(false));
      buttonsHost = document.createElement('div');
      host.appendChild(buttonsHost);
      buildButtonsTable();
    }

    function createButtonsBar(disabled) {
      const options = s.templates.map((t) => ({ value: t.id, label: t.name || t.id }));
      if (!s.mainCopy) options.unshift({ value: '', label: 'None' });
      const bar = createFilterBar({
        filters: [{
          type: 'select',
          id: 'mainCopy',
          label: 'Main copy',
          options,
          value: s.mainCopy || '',
          onChange: (value) => {
            if (!value || value === s.mainCopy) return;
            setMainCopy(value);
          },
        }],
        actions: [{
          label: 'Add button',
          variant: 'primary',
          disabled: disabled || !!s.error,
          title: s.error ? 'Buttons could not be loaded' : undefined,
          onClick: openAddButton,
        }],
        count: { shown: s.buttons.length, total: s.buttons.length, label: `${s.buttons.length} ${s.buttons.length === 1 ? 'button' : 'buttons'}` },
      });
      mainCopySelect = bar.el.querySelector('select');
      buttonsCount = bar;
      return bar.el;
    }

    function dragHandle(row) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'ui-rowbtn content-drag';
      handle.textContent = '\u28ff';
      handle.dataset.dragId = row.id;
      handle.setAttribute('aria-label', `Reorder ${row.label}. Use Arrow Up or Arrow Down to move.`);
      handle.title = 'Drag, or press Arrow Up / Arrow Down to move.';
      handle.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        event.stopPropagation();
        moveButton(row.id, event.key === 'ArrowUp' ? -1 : 1);
      });
      handle.addEventListener('pointerdown', (event) => startDrag(event, row.id));
      return handle;
    }

    function templateCell(row) {
      if (!row.templateId) {
        const muted = document.createElement('span');
        muted.className = 'ui-muted';
        muted.textContent = 'None';
        return muted;
      }
      const resolved = templateName(row.templateId);
      if (!resolved) {
        const missing = document.createElement('span');
        missing.className = 'ui-muted';
        missing.textContent = 'None';
        missing.title = `Template "${row.templateId}" is not in the bundle.`;
        return missing;
      }
      const link = document.createElement('a');
      link.className = 'content-link';
      link.href = '#/content/templates';
      link.textContent = resolved;
      link.addEventListener('click', (event) => {
        event.preventDefault();
        setSegment('templates');
        if (!s.dirty) selectTemplate(row.templateId);
      });
      return link;
    }

    function buildButtonsTable() {
      if (!buttonsHost) return;
      buttonsHost.replaceChildren();
      const columns = [
        { key: '__drag', label: '', width: 28, render: (value, row) => dragHandle(row) },
        { key: 'label', label: 'Label', width: 220 },
        { key: 'id', label: 'ID', width: 160, kind: 'mono' },
        { key: 'templateName', label: 'Template', width: 180, render: (value, row) => templateCell(row) },
        { key: 'actionType', label: 'Action', width: 140, kind: 'badge', tone: () => 'neutral' },
        { key: 'enabled', label: 'Enabled', width: 64, kind: 'toggle', onToggle: (next, row) => setButtonEnabled(row, next) },
        { key: 'order', label: 'Order', width: 64, kind: 'mono', format: 'count', align: 'right' },
      ];
      buttonsTable = createTable({
        columns,
        rows: shapedButtons(),
        rowKey: 'id',
        caption: 'Buttons',
        loading: false,
        error: s.error ? { message: s.error, retry: () => loadData(true) } : null,
        emptyState: {
          title: 'No buttons yet.',
          hint: 'Add a button and choose the template it exports.',
          action: { label: 'Add button', onClick: openAddButton },
        },
        rowActions: [
          { label: 'Edit', onClick: (row) => openEditButton(row) },
          { label: 'Remove', danger: true, onClick: (row) => removeButton(row) },
        ],
      });
      buttonsHost.appendChild(buttonsTable.el);
      if (s.focusHandleId) {
        const handle = buttonsTable.el.querySelector(`[data-drag-id="${s.focusHandleId}"]`);
        s.focusHandleId = null;
        if (handle) handle.focus();
      }
    }

    function moveButton(id, delta) {
      const index = s.buttons.findIndex((b) => b.id === id);
      if (index === -1) return;
      const target = index + delta;
      if (target < 0 || target >= s.buttons.length) return;
      const next = s.buttons.slice();
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      s.focusHandleId = id;
      commitOrder(next);
    }

    function startDrag(event, id) {
      if (event.button != null && event.button !== 0) return;
      event.preventDefault();
      let active = false;
      let moved = false;
      const timer = setTimeout(() => {
        active = true;
        document.body.style.setProperty('user-select', 'none');
      }, 150);

      const onMove = (moveEvent) => {
        if (!active || !buttonsTable) return;
        const rows = Array.from(buttonsTable.el.querySelectorAll('tbody tr.ui-tr[data-row-key]'));
        if (!rows.length) return;
        const currentIndex = s.buttons.findIndex((b) => b.id === id);
        if (currentIndex === -1) return;
        let target = currentIndex;
        let best = Infinity;
        rows.forEach((tr, index) => {
          const rect = tr.getBoundingClientRect();
          const distance = Math.abs(moveEvent.clientY - (rect.top + rect.height / 2));
          if (distance < best) {
            best = distance;
            target = index;
          }
        });
        if (target !== currentIndex) {
          const next = s.buttons.slice();
          const [item] = next.splice(currentIndex, 1);
          next.splice(target, 0, item);
          s.buttons = next;
          moved = true;
          buildButtonsTable();
        }
      };

      const onUp = () => {
        clearTimeout(timer);
        document.body.style.removeProperty('user-select');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        if (moved) commitOrder(s.buttons);
      };

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    }

    async function commitOrder(next) {
      const normalized = next.map((b, index) => ({ ...b, order: index + 1 }));
      s.buttons = normalized;
      buildButtonsTable();
      const optimistic = normalized.map(wireButton);
      try {
        const result = await store.mutate({
          key: 'config.buttons',
          optimistic,
          request: () => store.actions.buttons.replace(normalized.map(wireButton)),
          reconcile: (current, res) => (Array.isArray(res.dropdownButtons) ? res.dropdownButtons.map(wireButton) : current),
          onError: (err) => toast(err && err.message ? err.message : 'Request failed.', { kind: 'danger' }),
        });
        if (!alive) return;
        if (result && Array.isArray(result.dropdownButtons)) {
          s.buttons = result.dropdownButtons.map(wireButton);
        }
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
      } catch (err) {
        if (!alive) return;
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
      }
    }

    async function setButtonEnabled(row, next) {
      const updated = s.buttons.map((b) => (b.id === row.id ? { ...b, enabled: next } : b));
      s.buttons = updated;
      try {
        const result = await store.mutate({
          key: 'config.buttons',
          optimistic: updated.map(wireButton),
          request: () => store.actions.buttons.replace(updated.map(wireButton)),
          reconcile: (current, res) => (Array.isArray(res.dropdownButtons) ? res.dropdownButtons.map(wireButton) : current),
        });
        if (!alive) return;
        if (result && Array.isArray(result.dropdownButtons)) {
          s.buttons = result.dropdownButtons.map(wireButton);
        }
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
      } catch (err) {
        if (!alive) return;
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
        toast(err && err.message ? err.message : 'Request failed.', { kind: 'danger' });
      }
    }

    function buttonTemplateOptions(includeEmpty) {
      const options = s.templates.map((t) => ({ value: t.id, label: t.name || t.id }));
      if (includeEmpty) options.unshift({ value: '', label: 'Choose a template' });
      return options;
    }

    function buildButtonForm(existing) {
      const form = {
        id: existing ? existing.id : '',
        label: existing ? existing.label : '',
        actionType: existing ? existing.actionType : 'template-export',
        domSelector: existing ? (existing.domSelector || '') : '',
        templateId: existing ? (existing.templateId || '') : '',
      };
      const idInput = input({
        value: form.id,
        mono: true,
        disabled: !!existing,
        maxLength: 100,
        ariaLabel: 'Button id',
        onInput: (event) => { form.id = event.target.value; },
      });
      if (existing) idInput.title = 'The button id cannot be changed.';
      const idField = field({ label: 'ID', input: idInput });

      const labelInput = input({
        value: form.label,
        maxLength: 200,
        ariaLabel: 'Button label',
        onInput: (event) => { form.label = event.target.value; },
      });

      const actionSelect = select({
        options: [
          { value: 'template-export', label: 'template-export' },
          { value: 'dom-copy', label: 'dom-copy (copy page text)' },
        ],
        value: form.actionType,
        ariaLabel: 'Action type',
        onChange: (event) => {
          form.actionType = event.target.value;
          syncVisibility();
        },
      });
      actionSelect.addEventListener('change', () => {
        form.actionType = actionSelect.value;
        syncVisibility();
      });

      const domInput = input({
        value: form.domSelector,
        mono: true,
        maxLength: 500,
        ariaLabel: 'DOM selector',
        onInput: (event) => { form.domSelector = event.target.value; },
      });
      const domField = field({ label: 'DOM selector', input: domInput });

      const templateSelect = select({
        options: buttonTemplateOptions(true),
        value: form.templateId,
        ariaLabel: 'Template',
        onChange: () => { form.templateId = templateSelect.value; },
      });
      const templateField = field({ label: 'Template', input: templateSelect });

      function syncVisibility() {
        domField.hidden = form.actionType !== 'dom-copy';
        templateField.hidden = form.actionType !== 'template-export';
      }
      syncVisibility();

      return {
        form,
        nodes: [idField, field({ label: 'Label', input: labelInput }), field({ label: 'Action type', input: actionSelect }), domField, templateField],
      };
    }

    function openAddButton() {
      const { form, nodes } = buildButtonForm(null);
      const saveBtn = button('Save', { variant: 'primary' });
      const cancelBtn = button('Cancel', { variant: 'secondary' });
      let modal = null;
      cancelBtn.addEventListener('click', () => modal.close());
      modal = createModal({
        title: 'Add button',
        variant: 'form',
        body: nodes,
        actions: [cancelBtn, saveBtn],
        onCancel: () => modal.close(),
        initialFocus: nodes[0].querySelector('input'),
      });
      saveBtn.addEventListener('click', async () => {
        const maxOrder = s.buttons.reduce((acc, b) => Math.max(acc, Number.isFinite(b.order) ? b.order : 0), 0);
        const next = s.buttons.concat([{
          id: form.id,
          label: form.label,
          enabled: true,
          order: maxOrder + 1,
          actionType: form.actionType,
          domSelector: form.domSelector,
          templateId: form.templateId || null,
        }]).map(wireButton);
        modal.setBusy(true);
        modal.setError(null);
        try {
          const result = await store.mutate({
            key: 'config.buttons',
            request: () => store.actions.buttons.replace(next),
            reconcile: (current, res) => (Array.isArray(res.dropdownButtons) ? res.dropdownButtons.map(wireButton) : current),
          });
          if (!alive) return;
          modal.close();
          if (result && Array.isArray(result.dropdownButtons)) {
            s.buttons = result.dropdownButtons.map(wireButton);
          }
          syncFromStore();
          if (s.segment === 'buttons') buildButtonsTable();
          toast('Button added.', { kind: 'success' });
        } catch (err) {
          if (!alive) return;
          modal.setBusy(false);
          modal.setError(err && err.message ? err.message : 'Request failed.');
        }
      });
      modal.open();
    }

    function openEditButton(existing) {
      const { form, nodes } = buildButtonForm(existing);
      const saveBtn = button('Save', { variant: 'primary' });
      const cancelBtn = button('Cancel', { variant: 'secondary' });
      let modal = null;
      cancelBtn.addEventListener('click', () => modal.close());
      modal = createModal({
        title: `Edit button ${existing.label}`,
        variant: 'form',
        body: nodes,
        actions: [cancelBtn, saveBtn],
        onCancel: () => modal.close(),
        initialFocus: nodes[0],
      });
      saveBtn.addEventListener('click', async () => {
        const next = s.buttons.map((b) => (b.id === existing.id ? wireButton({
          id: existing.id,
          label: form.label,
          enabled: b.enabled,
          order: b.order,
          actionType: form.actionType,
          domSelector: form.domSelector,
          templateId: form.templateId || null,
        }) : wireButton(b)));
        modal.setBusy(true);
        modal.setError(null);
        try {
          const result = await store.mutate({
            key: 'config.buttons',
            request: () => store.actions.buttons.replace(next),
            reconcile: (current, res) => (Array.isArray(res.dropdownButtons) ? res.dropdownButtons.map(wireButton) : current),
          });
          if (!alive) return;
          modal.close();
          if (result && Array.isArray(result.dropdownButtons)) {
            s.buttons = result.dropdownButtons.map(wireButton);
          }
          syncFromStore();
          if (s.segment === 'buttons') buildButtonsTable();
          toast(`Button "${existing.id}" saved.`, { kind: 'success' });
        } catch (err) {
          if (!alive) return;
          modal.setBusy(false);
          modal.setError(err && err.message ? err.message : 'Request failed.');
        }
      });
      modal.open();
    }

    async function removeButton(row) {
      const ok = await createConfirm({
        title: `Remove button ${row.label}?`,
        message: 'Saving removes it from the button list. This cannot be undone.',
        confirmLabel: 'Remove',
        destructive: true,
      });
      if (!alive || !ok) return;
      const next = s.buttons.filter((b) => b.id !== row.id).map(wireButton);
      try {
        const result = await store.mutate({
          key: 'config.buttons',
          request: () => store.actions.buttons.replace(next),
          reconcile: (current, res) => (Array.isArray(res.dropdownButtons) ? res.dropdownButtons.map(wireButton) : current),
        });
        if (!alive) return;
        if (result && Array.isArray(result.dropdownButtons)) {
          s.buttons = result.dropdownButtons.map(wireButton);
        }
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
        toast(`Button "${row.id}" removed.`, { kind: 'success' });
      } catch (err) {
        if (!alive) return;
        syncFromStore();
        if (s.segment === 'buttons') buildButtonsTable();
        toast(err && err.message ? err.message : 'Request failed.', { kind: 'danger' });
      }
    }

    /* --------------------------------------------------------------- shell */

    const root = document.createElement('div');
    root.className = 'ui-page content-page';
    root.dataset.page = 'content';
    const style = document.createElement('style');
    style.textContent = PAGE_CSS;
    const host = document.createElement('div');
    host.dataset.contentHost = 'true';
    segmentBar = buildSegments();
    root.append(style, segmentBar, host);

    function render() {
      if (!alive) return;
      renderSegments();
      preserveView(host, () => {
        if (s.segment === 'templates') renderTemplates();
        else renderButtons();
      });
    }

    const beforeUnload = (event) => {
      if (!s.dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);

    render();
    loadData();

    return {
      el: root,
      onEvent(event) {
        if (!alive || !event) return;
        if (event.type === 'config.changed') refreshQuietly();
      },
      unmount() {
        alive = false;
        disposeReference();
        if (s.retryTimer) {
          clearInterval(s.retryTimer);
          s.retryTimer = null;
        }
        window.removeEventListener('beforeunload', beforeUnload);
        if (buttonsTable) {
          try { buttonsTable.destroy(); } catch { /* contained */ }
          buttonsTable = null;
        }
      },
    };
  },
};
