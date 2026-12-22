import {
  el,
  badge,
  button,
  createConfirm,
  emptyState,
  errorState,
  field,
  input,
  skeleton,
  toast,
} from '../primitives.js';
import { api } from '../data/client.js';

const lines = (value) =>
  String(value || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

function manifestOf(tool) {
  return {
    contentScripts: Array.isArray(tool.contentScripts) ? tool.contentScripts : [],
    backgroundScripts: Array.isArray(tool.backgroundScripts) ? tool.backgroundScripts : [],
    popup: tool.popup || null,
    declarativeNetRequestRules: tool.declarativeNetRequestRules || null,
  };
}

function emptyDraft() {
  const id = 'new-tool';
  return {
    id,
    name: '',
    shortName: '',
    tagline: '',
    description: '',
    sitesText: 'dash.rtelogs.com',
    icon: 'wrench',
    color: '#2e7d32',
    auto: true,
    optIn: false,
    hidden: false,
    builtIn: false,
    maintenance: '',
    version: '1.0.0',
    folder: 'tools/new-tool',
    files: { 'tools/new-tool/content.js': "console.log('New tool loaded');\n" },
    selectedFile: 'tools/new-tool/content.js',
    manifestText: JSON.stringify(
      {
        contentScripts: [
          {
            matches: ['https://dash.rtelogs.com/*'],
            js: ['tools/new-tool/content.js'],
            css: [],
            runAt: 'document_idle',
            world: 'USER_SCRIPT',
          },
        ],
        backgroundScripts: [],
        popup: null,
        declarativeNetRequestRules: null,
      },
      null,
      2
    ),
  };
}

function draftFromTool(tool) {
  const files = {};
  const sourceFiles = tool.files && typeof tool.files === 'object' ? tool.files : {};
  for (const key of Object.keys(sourceFiles).sort()) files[key] = String(sourceFiles[key]);
  const names = Object.keys(files);
  return {
    id: tool.id || '',
    name: tool.name || '',
    shortName: tool.shortName || '',
    tagline: tool.tagline || '',
    description: tool.description || '',
    sitesText: Array.isArray(tool.sites) ? tool.sites.join('\n') : '',
    icon: tool.icon || 'wrench',
    color: tool.color || '#2e7d32',
    auto: tool.auto !== false,
    optIn: tool.optIn === true,
    hidden: tool.hidden === true,
    builtIn: tool.builtIn === true,
    maintenance: tool.maintenance || '',
    version: tool.version || '',
    folder: tool.folder || '',
    files,
    selectedFile: tool.popup && files[tool.popup] ? tool.popup : (names[0] || null),
    manifestText: JSON.stringify(manifestOf(tool), null, 2),
  };
}

function payloadFromDraft(draft) {
  let manifest;
  try {
    manifest = JSON.parse(draft.manifestText || '{}');
  } catch (err) {
    throw new Error(`Runtime manifest is not valid JSON: ${(err && err.message) || err}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Runtime manifest must be a JSON object.');
  }
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    shortName: draft.shortName.trim(),
    tagline: draft.tagline.trim(),
    description: draft.description,
    sites: lines(draft.sitesText),
    icon: draft.icon.trim(),
    color: draft.color.trim(),
    auto: draft.auto,
    optIn: draft.optIn,
    hidden: draft.hidden,
    builtIn: draft.builtIn,
    maintenance: draft.maintenance.trim() || null,
    folder: draft.folder.trim() || null,
    version: draft.version.trim(),
    runtime: 'remote',
    contentScripts: Array.isArray(manifest.contentScripts) ? manifest.contentScripts : [],
    backgroundScripts: Array.isArray(manifest.backgroundScripts) ? manifest.backgroundScripts : [],
    popup: manifest.popup || null,
    declarativeNetRequestRules: manifest.declarativeNetRequestRules || null,
    files: { ...draft.files },
  };
}

function metaSig(draft) {
  return JSON.stringify([
    draft.id,
    draft.name,
    draft.shortName,
    draft.tagline,
    draft.description,
    draft.sitesText,
    draft.icon,
    draft.color,
    draft.auto,
    draft.optIn,
    draft.hidden,
    draft.builtIn,
    draft.maintenance,
    draft.version,
    draft.folder,
  ]);
}

function snapshotOf(draft) {
  return {
    files: { ...(draft.files || {}) },
    meta: metaSig(draft),
    manifest: draft.manifestText,
  };
}

function cleanPath(raw) {
  const p = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p) return { ok: false, error: 'Enter a file path.' };
  if (p.split('/').some((part) => !part || part === '.' || part === '..')) {
    return { ok: false, error: 'Use a relative path without "." or "..".' };
  }
  return { ok: true, path: p };
}

function checkboxRow(label, checked, onChange, hint) {
  const box = el('input', {
    type: 'checkbox',
    checked,
    on: {
      change: (event) => onChange(event.target.checked),
    },
  });
  return el(
    'label',
    { class: 'tools-check' },
    box,
    el('span', { class: 'tools-check-copy' },
      el('span', { class: 'tools-check-label', text: label }),
      hint ? el('span', { class: 'tools-check-hint', text: hint }) : null,
    ),
  );
}

export default {
  mount() {
    const page = el('div', { class: 'ui-page tools-page', dataset: { page: 'tools' } });
    const titleRow = el('div', { class: 'tools-title-row' });
    const listHost = el('div', { class: 'tools-list' });
    const editorHost = el('div', { class: 'tools-editor' });
    const listPanel = el('aside', { class: 'tools-list-panel' }, listHost);
    const editorPanel = el('section', { class: 'tools-editor-panel' }, editorHost);
    const split = el('div', { class: 'tools-split' }, listPanel, editorPanel);
    page.append(titleRow, split);

    const state = {
      tools: [],
      selectedId: null,
      draft: null,
      snapshot: null,
      isNew: false,
      loading: true,
      error: null,
      saving: false,
      loaded: false,
    };

    let dirtyPill = null;

    function isDirty() {
      if (!state.draft || !state.snapshot) return false;
      const d = state.draft;
      const snap = state.snapshot;
      if (metaSig(d) !== snap.meta) return true;
      if (d.manifestText !== snap.manifest) return true;
      const prev = snap.files || {};
      const next = d.files || {};
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length !== nextKeys.length) return true;
      for (const key of nextKeys) {
        if (!(key in prev) || prev[key] !== next[key]) return true;
      }
      return false;
    }

    function diffInfo() {
      const d = state.draft;
      const snap = state.snapshot || { files: {}, meta: '', manifest: '' };
      const prev = snap.files || {};
      const next = (d && d.files) || {};
      const added = Object.keys(next).filter((p) => !(p in prev));
      const removed = Object.keys(prev).filter((p) => !(p in next));
      const changed = Object.keys(next).filter((p) => p in prev && prev[p] !== next[p]);
      const metaChanged = !!d && (metaSig(d) !== snap.meta || d.manifestText !== snap.manifest);
      return { added, removed, changed, metaChanged };
    }

    function updateDirtyUi() {
      if (!dirtyPill) return;
      const dirty = isDirty();
      dirtyPill.textContent = dirty ? 'Unsaved changes' : 'Saved';
      dirtyPill.classList.toggle('is-dirty', dirty);
    }

    async function confirmDiscard(actionLabel) {
      if (!isDirty()) return true;
      return createConfirm({
        title: 'Discard unsaved changes?',
        message: `"${state.draft.name || state.draft.id}" has unsaved edits. If you ${actionLabel} now, those edits are lost. Save first to keep them.`,
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        destructive: true,
      });
    }

    function beforeUnload(event) {
      if (!isDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', beforeUnload);

    const fileInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      class: 'tools-file-input',
      attrs: { 'aria-hidden': 'true', tabindex: '-1' },
    });
    const uploadFilesInput = el('input', {
      type: 'file',
      multiple: true,
      class: 'tools-file-input',
      attrs: { 'aria-hidden': 'true', tabindex: '-1' },
    });

    const newButton = button('New tool', { variant: 'primary', onClick: () => startNew() });
    const uploadButton = button('Upload JSON', {
      variant: 'secondary',
      title: 'Upload one tool, a list of tools, or a { "tools": [...] } package with source files',
      onClick: () => fileInput.click(),
    });
    const reloadButton = button('Reload', {
      variant: 'secondary',
      title: 'Reload the tool list from the server',
      onClick: () => loadTools({ keepSelection: true }),
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      let parsed;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        toast('That file is not valid JSON.', { kind: 'danger' });
        return;
      }
      if (isDirty()) {
        const ok = await createConfirm({
          title: 'Replace tools with this file?',
          message: 'Uploading replaces matching tools on the server. Your unsaved edits in the editor are discarded.',
          confirmLabel: 'Upload and replace',
          destructive: true,
        });
        if (!ok) return;
      }
      try {
        const res = await api.tools.import(parsed);
        const ids = Array.isArray(res.imported) ? res.imported : [];
        toast(
          ids.length === 1 ? `Imported tool "${ids[0]}".` : `Imported ${ids.length} tools.`,
          { kind: 'success' },
        );
        await loadTools({ keepSelection: false, selectId: ids[0] || null, skipDirtyCheck: true });
      } catch (err) {
        toast(err && err.message ? err.message : 'Upload failed.', { kind: 'danger' });
      }
    });
    uploadFilesInput.addEventListener('change', async () => {
      const picked = Array.from(uploadFilesInput.files || []);
      uploadFilesInput.value = '';
      if (!picked.length || !state.draft) return;
      const base = `tools/${state.draft.id.trim() || 'tool'}`;
      for (const file of picked) {
        const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
        const safeRel = rel.split('/').filter((part) => part && part !== '.' && part !== '..').join('/');
        if (!safeRel) continue;
        const path = `${base}/${safeRel}`;
        try {
          state.draft.files[path] = await file.text();
        } catch {
          toast(`Could not read ${file.name}.`, { kind: 'danger' });
        }
      }
      const names = Object.keys(state.draft.files).sort();
      const added = names.find((p) => p.startsWith(base + '/'));
      if (added) state.draft.selectedFile = added;
      toast(`Added ${picked.length} file${picked.length === 1 ? '' : 's'} to the draft. Save changes to upload.`, { kind: 'success' });
      paintEditor();
    });

    titleRow.append(
      el('div', { class: 'tools-heading' },
        el('h1', { class: 'tools-title', text: 'Tools' }),
        el('p', {
          class: 'tools-subtitle',
          text:
            'Edit every source file of every tool here, or push a local folder from a terminal: ' +
            '"npm run tools -- pull <id> <folder>" and "npm run tools -- push <folder>". ' +
            'Saving asks for confirmation first. The extension downloads the new server revision on its next sync.',
        }),
      ),
      el('div', { class: 'tools-actions' }, newButton, uploadButton, reloadButton, fileInput),
    );

    function paintList() {
      listHost.replaceChildren();
      if (state.loading && !state.loaded) {
        listHost.append(skeleton({ rows: 5 }));
        return;
      }
      if (state.error) {
        listHost.append(errorState({ message: state.error, retry: () => loadTools({ keepSelection: true }) }));
        return;
      }
      if (!state.tools.length) {
        listHost.append(emptyState({
          title: 'No tools yet.',
          hint: 'Create a tool or upload a JSON source package.',
          action: { label: 'New tool', onClick: () => startNew() },
        }));
        return;
      }
      for (const tool of state.tools) {
        const selected = !state.isNew && state.selectedId === tool.id;
        const fileCount = tool.files ? Object.keys(tool.files).length : 0;
        const item = el(
          'button',
          {
            type: 'button',
            class: `tools-list-item${selected ? ' is-selected' : ''}`,
            onClick: () => selectTool(tool.id),
          },
          el('div', { class: 'tools-list-top' },
            el('span', { class: 'tools-list-name', text: tool.name || tool.id }),
            tool.hidden ? badge('Hidden', { tone: 'warning' }) : null,
            selected && isDirty() ? badge('Unsaved', { tone: 'warning' }) : null,
          ),
          el('div', { class: 'tools-list-bottom' },
            el('span', { class: 'tools-list-id', text: `${tool.id} · ${fileCount} file${fileCount === 1 ? '' : 's'}` }),
            badge('Server source', { tone: 'success' }),
          ),
        );
        listHost.append(item);
      }
    }

    function cleanTitleForPath(path) {
      const base = String(path || '').split('/').pop() || 'file';
      return base;
    }

    function paintEditor() {
      editorHost.replaceChildren();
      dirtyPill = null;
      if (!state.draft) {
        editorHost.append(emptyState({
          title: 'Select a tool.',
          hint: 'Choose a tool from the list, or create a new tool.',
          action: { label: 'New tool', onClick: () => startNew() },
        }));
        return;
      }
      const draft = state.draft;
      const bind = (key) => (event) => {
        draft[key] = event.target.value;
        updateDirtyUi();
      };
      const fileNames = Object.keys(draft.files).sort();
      if (!draft.selectedFile || !(draft.selectedFile in draft.files)) {
        draft.selectedFile = fileNames[0] || null;
      }

      const idInput = input({
        value: draft.id,
        disabled: !state.isNew,
        placeholder: 'my-tool',
        mono: true,
        onInput: bind('id'),
        title: state.isNew ? 'Lowercase letters, digits, _ and -' : 'Tool id cannot be changed after create.',
      });
      const nameInput = input({ value: draft.name, placeholder: 'My Tool', onInput: bind('name') });
      const shortInput = input({ value: draft.shortName, placeholder: 'My', onInput: bind('shortName') });
      const versionInput = input({ value: draft.version, placeholder: '1.0.0', mono: true, onInput: bind('version') });
      const taglineInput = input({ value: draft.tagline, placeholder: 'One-line summary', onInput: bind('tagline') });
      const descInput = input({ type: 'textarea', value: draft.description, placeholder: 'What the tool does', onInput: bind('description') });
      descInput.rows = 4;
      const sitesInput = input({
        type: 'textarea',
        value: draft.sitesText,
        placeholder: 'dash.rtelogs.com\ndash.eld-portal.com',
        mono: true,
        onInput: bind('sitesText'),
      });
      sitesInput.rows = 4;
      const iconInput = input({ value: draft.icon, placeholder: 'wrench', onInput: bind('icon') });
      const colorInput = input({ value: draft.color, placeholder: '#2e7d32', mono: true, onInput: bind('color') });
      const folderInput = input({ value: draft.folder, placeholder: 'tools/my-tool', mono: true, onInput: bind('folder') });
      const maintenanceInput = input({ value: draft.maintenance, placeholder: 'Optional key', onInput: bind('maintenance') });

      const selectedPath = draft.selectedFile;
      const fileArea = input({
        type: 'textarea',
        value: selectedPath ? draft.files[selectedPath] : '',
        placeholder: 'Select a file to edit its source',
        mono: true,
        disabled: !selectedPath,
      });
      fileArea.rows = 24;
      fileArea.spellcheck = false;
      fileArea.classList.add('tools-code-area');
      const gutter = el('pre', { class: 'tools-code-gutter', attrs: { 'aria-hidden': 'true' } });
      const paintGutter = () => {
        const count = String(fileArea.value || '').split('\n').length;
        const parts = new Array(count);
        for (let i = 0; i < count; i += 1) parts[i] = String(i + 1);
        gutter.textContent = parts.join('\n');
      };
      fileArea.addEventListener('scroll', () => {
        gutter.scrollTop = fileArea.scrollTop;
      });
      fileArea.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          saveTool();
          return;
        }
        if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          const start = fileArea.selectionStart;
          const end = fileArea.selectionEnd;
          fileArea.setRangeText('  ', start, end, 'end');
          if (selectedPath) draft.files[selectedPath] = fileArea.value;
          paintGutter();
          updateDirtyUi();
        }
      });
      fileArea.addEventListener('input', () => {
        if (selectedPath) draft.files[selectedPath] = fileArea.value;
        paintGutter();
        updateDirtyUi();
      });
      paintGutter();
      const codeBox = el('div', { class: 'tools-code-box' }, gutter, fileArea);

      const pathInput = input({
        value: selectedPath || '',
        placeholder: 'tools/<tool-id>/file.js',
        mono: true,
        disabled: !selectedPath,
      });
      const renameButton = selectedPath
        ? button('Rename', {
            variant: 'secondary',
            title: 'Rename the selected file in the draft',
            onClick: async () => {
              const clean = cleanPath(pathInput.value);
              if (!clean.ok) {
                toast(clean.error, { kind: 'danger' });
                return;
              }
              if (clean.path === selectedPath) return;
              if (clean.path in draft.files) {
                toast('A file with that path already exists.', { kind: 'danger' });
                return;
              }
              const ok = await createConfirm({
                title: 'Rename this file?',
                message: `Rename "${selectedPath}" to "${clean.path}"? Manifest paths that point to the old name are not changed automatically.`,
                confirmLabel: 'Rename file',
              });
              if (!ok) return;
              draft.files[clean.path] = draft.files[selectedPath];
              delete draft.files[selectedPath];
              draft.selectedFile = clean.path;
              paintEditor();
            },
          })
        : null;

      const newPathInput = input({ placeholder: 'tools/my-tool/new-file.js', mono: true });
      const addFileButton = button('Add file', {
        variant: 'secondary',
        onClick: () => {
          const clean = cleanPath(newPathInput.value);
          if (!clean.ok) {
            toast(clean.error, { kind: 'danger' });
            return;
          }
          if (clean.path in draft.files) {
            toast('That file already exists.', { kind: 'danger' });
            return;
          }
          draft.files[clean.path] = '';
          draft.selectedFile = clean.path;
          paintEditor();
        },
      });
      const deleteFileButton = selectedPath
        ? button('Delete file', {
            variant: 'danger',
            onClick: async () => {
              const ok = await createConfirm({
                title: `Delete "${selectedPath}"?`,
                message: 'The file is removed from this draft. Update the runtime manifest if it references this file. Save changes to apply it on the server.',
                confirmLabel: 'Delete file',
                destructive: true,
              });
              if (!ok) return;
              delete draft.files[selectedPath];
              draft.selectedFile = Object.keys(draft.files).sort()[0] || null;
              paintEditor();
            },
          })
        : null;
      const uploadFilesButton = button('Upload files', {
        variant: 'secondary',
        title: 'Add local source files to this draft under tools/<tool-id>/',
        onClick: () => uploadFilesInput.click(),
      });

      const fileList = el('div', { class: 'tools-file-list' });
      if (!fileNames.length) {
        fileList.append(el('p', { class: 'tools-section-hint', text: 'No files yet. Add a file or upload source files.' }));
      }
      for (const path of fileNames) {
        const active = path === selectedPath;
        const prev = state.snapshot && state.snapshot.files ? state.snapshot.files : {};
        const isChanged = !(path in prev) || prev[path] !== draft.files[path];
        fileList.append(el('button', {
          type: 'button',
          class: `tools-file-item${active ? ' is-selected' : ''}${isChanged ? ' is-dirty' : ''}`,
          text: path,
          title: path,
          onClick: () => {
            draft.selectedFile = path;
            paintEditor();
          },
        }));
      }

      const manifestArea = input({
        type: 'textarea',
        value: draft.manifestText,
        placeholder: '{ "contentScripts": [], "backgroundScripts": [], "popup": null }',
        mono: true,
      });
      manifestArea.rows = 12;
      manifestArea.spellcheck = false;
      manifestArea.classList.add('tools-code-area');
      manifestArea.addEventListener('input', () => {
        draft.manifestText = manifestArea.value;
        updateDirtyUi();
      });
      manifestArea.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          saveTool();
        }
      });

      const saveButton = button(state.isNew ? 'Create tool' : 'Save changes', {
        variant: 'primary',
        disabled: state.saving,
        title: 'Confirm and save the whole tool to the server (Ctrl+S)',
        onClick: () => saveTool(),
      });
      const deleteButton = state.isNew
        ? null
        : button('Delete', { variant: 'danger', disabled: state.saving, onClick: () => deleteTool() });
      const downloadButton = state.isNew
        ? null
        : button('Download JSON', {
            variant: 'secondary',
            title: 'Download this tool and all of its source files as JSON',
            onClick: () => downloadTool(),
          });

      dirtyPill = el('span', { class: 'tools-dirty-pill' });
      updateDirtyUi();

      const head = el('div', { class: 'tools-editor-head' },
        el('div', {},
          el('div', { class: 'tools-editor-title-row' },
            el('h2', { class: 'tools-editor-title', text: state.isNew ? 'New tool' : (draft.name || draft.id) }),
            badge('Server source', { tone: 'success' }),
            dirtyPill,
            !state.isNew && draft.hidden ? badge('Hidden', { tone: 'warning' }) : null,
          ),
          el('p', {
            class: 'tools-editor-sub',
            text: state.isNew ? 'Fill the catalog fields and upload or write source files. Save asks for confirmation.' : `Last updated: ${toolTimestamp(state.selectedId) || 'unknown'} · Ctrl+S saves`,
          }),
        ),
        el('div', { class: 'tools-actions' }, downloadButton, deleteButton, saveButton),
      );

      const editor = el('div', { class: 'tools-editor-body' },
        head,
        el('div', { class: 'tools-section' },
          el('h3', { class: 'tools-section-title', text: 'Catalog' }),
          el('div', { class: 'tools-grid tools-grid-2' },
            field({ label: 'Id', input: idInput, required: true, hint: state.isNew ? 'Lowercase letters, digits, _ and -' : 'Id is locked after create.' }),
            field({ label: 'Name', input: nameInput, required: true }),
            field({ label: 'Short name', input: shortInput }),
            field({ label: 'Version', input: versionInput }),
          ),
          field({ label: 'Tagline', input: taglineInput }),
          field({ label: 'Description', input: descInput }),
          field({ label: 'Where it runs', input: sitesInput, hint: 'One host per line, for example dash.rtelogs.com.' }),
          el('div', { class: 'tools-grid tools-grid-2' },
            field({ label: 'Icon key', input: iconInput, hint: 'Hub icon name: map, clipboard, search, check-badge, pin, wrench.' }),
            field({ label: 'Color', input: colorInput, hint: 'Hex color, for example #2e7d32.' }),
          ),
          el('div', { class: 'tools-checks' },
            checkboxRow('Auto-run', draft.auto, (v) => { draft.auto = v; updateDirtyUi(); }, 'Show the on/off switch in the hub.'),
            checkboxRow('Opt in', draft.optIn, (v) => { draft.optIn = v; updateDirtyUi(); }, 'Off by default until the user enables it.'),
            checkboxRow('Hidden', draft.hidden, (v) => { draft.hidden = v; updateDirtyUi(); }, 'Hide from the hub and stop content and background injection.'),
          ),
          el('div', { class: 'tools-grid tools-grid-2' },
            field({ label: 'Folder label', input: folderInput, hint: 'Optional folder name for the hub list.' }),
            field({ label: 'Maintenance key', input: maintenanceInput }),
          ),
        ),
        el('div', { class: 'tools-section' },
          el('h3', { class: 'tools-section-title', text: 'Source files' }),
          el('p', {
            class: 'tools-section-hint',
            text: 'Every file for this tool is stored on the server. JavaScript, CSS, HTML, JSON and TOML are all plain source text. Upload files adds files under tools/<tool-id>/. Upload JSON can replace a whole tool with a full file tree. Tab inserts two spaces; Ctrl+S saves after confirmation.',
          }),
          el('div', { class: 'tools-file-layout' },
            el('div', { class: 'tools-file-panel' },
              el('div', { class: 'tools-file-head' },
                el('span', { class: 'tools-section-title', text: `${fileNames.length} file${fileNames.length === 1 ? '' : 's'}` }),
                deleteFileButton,
              ),
              fileList,
              el('div', { class: 'tools-file-add' },
                newPathInput,
                el('div', { class: 'tools-actions' }, addFileButton, uploadFilesButton, uploadFilesInput),
              ),
            ),
            el('div', { class: 'tools-file-editor' },
              el('div', { class: 'tools-file-path-row' },
                el('span', { class: 'tools-file-path-label', text: 'File path' }),
                pathInput,
                renameButton,
              ),
              el('div', { class: 'tools-file-path', text: selectedPath ? `Editing ${cleanTitleForPath(selectedPath)}` : 'No file selected' }),
              codeBox,
            ),
          ),
        ),
        el('div', { class: 'tools-section' },
          el('h3', { class: 'tools-section-title', text: 'Runtime manifest' }),
          el('p', {
            class: 'tools-section-hint',
            text: 'contentScripts entries have matches, js file paths, css file paths, runAt (document_start, document_end, document_idle) and world (USER_SCRIPT or MAIN). backgroundScripts are imported into the remote background runner. popup is an HTML file path. declarativeNetRequestRules is a JSON rules file path.',
          }),
          field({ label: 'Manifest JSON', input: manifestArea }),
        ),
      );
      editorHost.append(editor);
    }

    function toolTimestamp(id) {
      const tool = state.tools.find((t) => t.id === id);
      if (!tool || !tool.updatedAt) return null;
      const ms = Date.parse(tool.updatedAt);
      if (!Number.isFinite(ms)) return tool.updatedAt;
      return new Date(ms).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
    }

    async function loadTools({ keepSelection = true, selectId = null, skipDirtyCheck = false } = {}) {
      if (!skipDirtyCheck && isDirty()) {
        const ok = await confirmDiscard('reload the tool list');
        if (!ok) return;
      }
      state.loading = true;
      state.error = null;
      paintList();
      try {
        const res = await api.tools.list();
        state.tools = Array.isArray(res.tools) ? res.tools : [];
        state.loaded = true;
        const wanted = selectId || (keepSelection ? state.selectedId : null);
        const match = state.tools.find((t) => t.id === wanted);
        if (match) {
          state.selectedId = match.id;
          state.isNew = false;
          state.draft = draftFromTool(match);
          state.snapshot = snapshotOf(state.draft);
        } else if (state.isNew) {
          // Keep an unsaved new-tool draft open.
        } else if (state.tools.length) {
          state.selectedId = state.tools[0].id;
          state.isNew = false;
          state.draft = draftFromTool(state.tools[0]);
          state.snapshot = snapshotOf(state.draft);
        } else {
          state.selectedId = null;
          state.draft = null;
          state.snapshot = null;
        }
      } catch (err) {
        state.error = err && err.message ? err.message : 'Could not load tools.';
      } finally {
        state.loading = false;
        paintList();
        paintEditor();
      }
    }

    async function selectTool(id) {
      if (!state.isNew && state.selectedId === id && state.draft) return;
      if (isDirty()) {
        const ok = await confirmDiscard('open another tool');
        if (!ok) return;
      }
      const tool = state.tools.find((t) => t.id === id);
      if (!tool) return;
      state.selectedId = id;
      state.isNew = false;
      state.draft = draftFromTool(tool);
      state.snapshot = snapshotOf(state.draft);
      paintList();
      paintEditor();
      editorPanel.scrollTop = 0;
    }

    async function startNew() {
      if (isDirty()) {
        const ok = await confirmDiscard('create a new tool');
        if (!ok) return;
      }
      state.selectedId = null;
      state.isNew = true;
      state.draft = emptyDraft();
      state.snapshot = snapshotOf(state.draft);
      paintList();
      paintEditor();
      editorPanel.scrollTop = 0;
    }

    async function saveTool() {
      if (state.saving || !state.draft) return;
      let payload;
      try {
        payload = payloadFromDraft(state.draft);
      } catch (err) {
        toast(err.message, { kind: 'danger', duration: 8000 });
        return;
      }
      if (!payload.id) {
        toast('Tool id is required.', { kind: 'danger' });
        return;
      }
      if (!payload.name) {
        toast('Tool name is required.', { kind: 'danger' });
        return;
      }
      const creating = state.isNew;
      if (!creating && !isDirty()) {
        toast('No changes to save.');
        return;
      }
      const diff = diffInfo();
      const summaryBits = [];
      if (diff.changed.length) summaryBits.push(`${diff.changed.length} file${diff.changed.length === 1 ? '' : 's'} changed`);
      if (diff.added.length) summaryBits.push(`${diff.added.length} added`);
      if (diff.removed.length) summaryBits.push(`${diff.removed.length} removed`);
      if (diff.metaChanged) summaryBits.push('catalog/manifest changed');
      const ok = await createConfirm({
        title: creating ? `Create tool "${payload.id}"?` : `Save changes to "${payload.id}"?`,
        message:
          `${creating ? `The new tool "${payload.id}" is created with ${Object.keys(payload.files).length} file(s).` : `This overwrites the tool on the server (${summaryBits.join(', ') || 'changes'}).`} ` +
          'A new tool revision is stored and the extension downloads it on its next sync.',
        confirmLabel: creating ? 'Create tool' : 'Save to server',
      });
      if (!ok) return;
      state.saving = true;
      paintEditor();
      try {
        const res = creating
          ? await api.tools.create(payload)
          : await api.tools.update(payload.id, payload);
        toast(creating ? `Tool "${payload.id}" created.` : `Tool "${payload.id}" saved.`, { kind: 'success' });
        state.isNew = false;
        state.selectedId = res.tool ? res.tool.id : payload.id;
        await loadTools({ keepSelection: true, selectId: state.selectedId, skipDirtyCheck: true });
      } catch (err) {
        toast(err && err.message ? err.message : 'Save failed.', { kind: 'danger', duration: 8000 });
      } finally {
        state.saving = false;
        paintEditor();
      }
    }

    async function deleteTool() {
      if (state.saving || state.isNew || !state.draft) return;
      const id = state.draft.id;
      const ok = await createConfirm({
        title: `Delete tool "${id}"?`,
        message: 'The tool and all of its source files are removed from the server. The extension stops syncing it after the next refresh.',
        confirmLabel: 'Delete tool',
        destructive: true,
      });
      if (!ok) return;
      state.saving = true;
      paintEditor();
      try {
        await api.tools.remove(id);
        toast(`Tool "${id}" deleted.`, { kind: 'success' });
        state.selectedId = null;
        state.draft = null;
        state.snapshot = null;
        state.isNew = false;
        await loadTools({ keepSelection: false, skipDirtyCheck: true });
      } catch (err) {
        toast(err && err.message ? err.message : 'Delete failed.', { kind: 'danger', duration: 8000 });
      } finally {
        state.saving = false;
        paintEditor();
      }
    }

    function downloadTool() {
      if (!state.draft) return;
      let payload;
      try {
        payload = payloadFromDraft(state.draft);
      } catch (err) {
        toast(err.message, { kind: 'danger', duration: 8000 });
        return;
      }
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: `${payload.id || 'tool'}.json` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    loadTools({ keepSelection: false, skipDirtyCheck: true });

    return {
      el: page,
      unmount() {
        window.removeEventListener('beforeunload', beforeUnload);
      },
    };
  },
};
