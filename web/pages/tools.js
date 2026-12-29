import { ago, full, h, plural, stamp } from '../ui.js';
import { grid, heading, tabs } from '../grid.js';
import { act, api, ask, draw, go, link, route, setGuard, toast } from '../store.js';

let data = null;
let versions = [];
let work = null; // the files being edited: { id, base, meta, files, saved }
let file = null;
let mode = 'versions';
let compare = null; // { version, file, before, after }
let message = '';
let busy = false;
let search = '';
let naming = false;
const SETTINGS = 'tool.json';

// What each tool is, in one sentence. Other tools show their own description.
const EXPLAIN = {
  'copy-info': 'Adds a Copy button to driver logs. One click copies a ready message with the driver\'s details.',
  'fx-console': 'Finds any driver or company from any Rtelogs page: press Ctrl+Space and type a name.',
  review: 'Adds a Review button to drivers. It lists the stops to verify on a map, and finds mistakes in the log.',
  'check-locations': 'Shows a map wherever you work with a location. On Rtelogs, press M.',
};
const about = (t) => EXPLAIN[t.id] || t.meta.tagline || t.meta.description;
async function turn(tool, on) {
  if (!on && !(await ask(`Turn off ${tool.meta.name} for everyone?`, 'It stops on every computer within about 5 minutes, once the Rtelogs page is reloaded. You can turn it on again here any time.', 'Turn off'))) return draw();
  await act(() => api('POST', `/tools/${tool.id}/pause`, { paused: !on }), `${tool.meta.name} is ${on ? 'on' : 'off'} for everyone.`, reload);
}
const onOff = (tool) => h('label', { class: 'onoff' }, h('span', { class: tool.paused ? 'bad' : null }, tool.paused ? 'Off' : 'On'), h('input', { type: 'checkbox', role: 'switch', checked: !tool.paused, 'aria-label': `${tool.meta.name} for everyone`, onchange: (event) => turn(tool, event.target.checked) }));

const changedFiles = () => (work ? [...new Set([...Object.keys(work.files), ...Object.keys(work.saved)])].filter((name) => work.files[name] !== work.saved[name]) : []);
const dirty = () => changedFiles().length > 0;

const asFiles = ({ meta, files }) => {
  const { files: _, updatedAt, maintenance, runtime, ...rest } = meta;
  return { ...files, [SETTINGS]: `${JSON.stringify(rest, null, 2)}\n` };
};

async function load([id]) {
  data = (await api('GET', '/tools')).tools;
  if (!id) return setGuard(null);
  const tool = data.find((t) => t.id === id);
  if (!tool) throw Object.assign(new Error('This tool was removed.'), { status: 404 });
  ({ versions } = await api('GET', `/tools/${id}/versions`));
  if (!work || work.id !== id || (!dirty() && work.base !== tool.version)) await openFiles(id, tool.version);
  setGuard(dirty);
}
async function openFiles(id, version) {
  const files = asFiles(await api('GET', `/tools/${id}/versions/${version}`));
  work = { id, base: version, files: { ...files }, saved: files };
  if (!(file in files)) file = JSON.parse(files[SETTINGS]).contentScripts.at(-1)?.js.at(-1) || Object.keys(files).find((name) => name.endsWith('.js')) || SETTINGS;
  compare = null;
}
const reload = async () => { await load(route.parts); draw(); };

async function publish() {
  let meta;
  try {
    meta = JSON.parse(work.files[SETTINGS]);
  } catch (err) {
    file = SETTINGS;
    return toast(`${SETTINGS} is not valid JSON: ${err.message}`, { bad: true });
  }
  if (meta.id !== work.id) return toast('The id in tool.json has to stay the same.', { bad: true });
  const { [SETTINGS]: _, ...files } = work.files;
  busy = true;
  draw();
  await act(() => api('POST', '/tools', { tool: { ...meta, files }, base: work.base, message }), 'Published. Everyone gets it within 5 minutes.', async (reply) => {
    message = '';
    work = null;
    mode = 'versions';
    await openFiles(meta.id, reply.version);
    await reload();
  });
  busy = false;
  draw();
}

async function showChange(version, name) {
  if (compare?.version === version && compare.file === name) { compare = null; return draw(); }
  const older = versions.find((v) => v.version < version);
  const { id } = work;
  const [after, before] = await Promise.all([version, older?.version].map((v) => (v ? api('GET', `/tools/${id}/versions/${v}`).then(asFiles).catch(() => ({})) : {})));
  const key = name === 'settings' ? SETTINGS : name;
  compare = { version, file: name, before: before[key] || '', after: after[key] || '', name: key };
  draw();
}

function download(tool) {
  const { [SETTINGS]: meta, ...files } = work.saved;
  const url = URL.createObjectURL(new Blob([JSON.stringify({ ...JSON.parse(meta), files }, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${tool.id}-v${tool.version}.json` });
  a.click();
  URL.revokeObjectURL(url);
}
async function upload(event) {
  const [picked] = event.target.files;
  event.target.value = '';
  if (!picked) return;
  let tool;
  try {
    tool = JSON.parse(await picked.text());
  } catch {
    return toast('This is not a tool file.', { bad: true });
  }
  const known = data.find((t) => t.id === tool.id);
  if (known && !(await ask(`Replace ${known.meta.name}?`, 'The file is published as a new version for everyone. You can roll it back.', 'Publish', false))) return;
  const reply = await act(() => api('POST', '/tools', { tool, message: `From ${picked.name}` }), 'Published.');
  if (reply) { work = null; go(`/tools/${reply.id}`); reload(); }
}

const mounted = (options) => (node) => {
  let made = null;
  let gone = false;
  import('../editor.js').then(({ editor }) => { if (!gone) made = editor(node, options()); }, () => toast('The editor did not load. Reload the page.', { bad: true }));
  return () => { gone = true; made?.destroy(); };
};

function toolPage(tool) {
  const changed = changedFiles();
  const words = search.toLowerCase();
  const names = Object.keys(work.files).filter((name) => !words || name.toLowerCase().includes(words) || work.files[name].toLowerCase().includes(words)).sort();
  const live = versions.find((v) => v.version === tool.version);
  return [
    h('p', { class: 'crumb' }, link('/tools', {}, 'Extension tools'), ' / '),
    heading(tool.meta.name, about(tool), onOff(tool), h('button', { type: 'button', onclick: () => download(tool) }, 'Download')),
    h('div', { class: 'toolbar' }, tabs('View', [['versions', `Versions (${versions.length})`], ['files', `Code (${Object.keys(work.files).length} files)`]], mode, (id) => { mode = id; draw(); })),
    mode === 'versions' ? h('ol', { class: 'versions', key: 'versions' }, versions.map((v) => h('li', { key: v.version, class: v.version === tool.version ? 'live' : null },
      h('div', { class: 'vline' }, h('b', {}, `Version ${v.version}`), h('div', {}, h('p', {}, v.note || 'No description'), h('p', { class: 'soft', title: full(v.at) }, `${ago(v.at)} by ${v.by}`)),
        v.version === tool.version ? h('span', { class: 'good' }, 'In use') : h('button', { type: 'button', onclick: async () => {
          const back = v.version < tool.version;
          if (await ask(`${back ? 'Go back to' : 'Switch to'} version ${v.version}?`, `Everyone gets it within 5 minutes. Version ${tool.version} stays here, so you can switch again.`, back ? 'Go back' : 'Switch', false)) act(() => api('POST', `/tools/${tool.id}/live`, { version: v.version }), `Everyone gets version ${v.version} now.`, reload);
        } }, v.version < tool.version ? 'Restore' : 'Use')),
      v.changed.length > 0 && h('ul', { class: 'changed' }, v.changed.map((c) => h('li', { key: c.file }, h('button', { type: 'button', class: 'text', 'aria-expanded': String(compare?.version === v.version && compare.file === c.file), onclick: () => showChange(v.version, c.file) }, c.file), c.kind !== 'changed' && h('span', { class: 'soft' }, ` ${c.kind}`)))),
      compare?.version === v.version && h('div', { class: 'editor diff', key: compare.file, mount: mounted(() => ({ text: compare.after, before: compare.before, name: compare.name, readOnly: true })) }))))
      : h('div', { class: 'files', key: 'files' },
        h('div', { class: 'tree' }, h('input', { type: 'search', placeholder: 'Search in all files', 'aria-label': 'Search in all files', value: search, oninput: (event) => { search = event.target.value; draw(); } }),
          h('ul', {}, names.map((name) => h('li', { key: name }, h('button', { type: 'button', 'aria-pressed': String(file === name), class: changed.includes(name) ? 'edited' : null, title: name, onclick: () => { file = name; draw(); } }, h('span', {}, name.split('/').pop()), h('span', { class: 'soft' }, name.split('/').slice(0, -1).join('/')))))),
          h('div', { class: 'actions' }, naming ? h('form', { onsubmit: (event) => {
            event.preventDefault();
            const name = event.target.elements.path.value.trim();
            if (name in work.files) return toast('There already is a file with this name.', { bad: true });
            work.files[name] = '';
            file = name;
            naming = false;
            draw();
          } }, h('input', { name: 'path', required: true, init: file.includes('/') ? file.replace(/[^/]+$/, 'new.js') : 'new.js', 'aria-label': 'Path of the new file', mount: (node) => node.select() }), h('button', {}, 'Add'), h('button', { type: 'button', class: 'plain', onclick: () => { naming = false; draw(); } }, 'Cancel')) : h('button', { type: 'button', onclick: () => { naming = true; draw(); } }, 'New file'), file !== SETTINGS && file in work.files && h('button', { type: 'button', class: 'plain danger', onclick: () => { delete work.files[file]; file = SETTINGS; draw(); } }, 'Delete file'))),
        h('div', { class: 'code' }, h('div', { class: 'publish' }, dirty()
          ? [h('span', {}, `${plural(changed.length, 'file')} changed`), h('input', { type: 'text', placeholder: 'What did you change?', 'aria-label': 'What did you change?', value: message, maxlength: 300, oninput: (event) => { message = event.target.value; draw(); } }), h('button', { type: 'button', class: 'main', disabled: busy, onclick: publish }, busy ? 'Publishing…' : 'Publish'), h('button', { type: 'button', onclick: async () => { if (await ask('Throw away your changes?', `${plural(changed.length, 'file')} go back to the live version.`, 'Throw away')) { await openFiles(work.id, tool.version); draw(); } } }, 'Discard')]
          : h('span', { class: 'soft' }, file)),
        h('div', { class: 'editor', key: `${work.id}${work.base}${file}`, mount: mounted(() => { const name = file; return { text: work.files[name], name, onsave: () => dirty() && toast('Not published yet. Use the Publish button.'), onchange: (text) => { work.files[name] = text; draw(); } }; }) }))),
    live && mode === 'versions' && h('button', { type: 'button', class: 'plain danger', onclick: async () => {
      if (!(await ask(`Delete ${tool.meta.name}?`, 'It disappears from every computer, and all its versions are deleted. This cannot be undone. Download it first if you may need it.', 'Delete'))) return;
      setGuard(null);
      if (await act(() => api('DELETE', `/tools/${tool.id}`), `${tool.meta.name} was deleted.`)) { work = null; go('/tools'); }
    } }, 'Delete this tool'),
  ];
}

function view() {
  const tool = data.find((t) => t.id === route.parts[0]);
  if (tool) return toolPage(tool);
  return [
    heading('Extension tools', 'What the Chrome extension runs for the team. A change reaches every computer within about 5 minutes, after Rtelogs is reloaded.', h('label', { class: 'button' }, 'Upload tool', h('input', { type: 'file', accept: '.json', class: 'away', onchange: upload }))),
    grid({ id: 'tools', rows: data, what: null, columns: [
      { id: 'name', name: 'Tool', class: 'wide text', cell: (t) => [link(`/tools/${t.id}`, { class: 'name' }, t.meta.name), h('p', { class: 'sub' }, about(t))] }, { id: 'version', name: 'Version', num: true, cell: (t) => String(t.version) },
      { id: 'at', name: 'Updated', cell: (t) => stamp(Date.parse(t.stamp)) }, { id: 'by', name: 'By', cell: (t) => t.by }, { id: 'on', name: 'Status', cell: onOff }] }),
  ];
}

export const tools = { id: 'tools', nav: '/tools', topics: ['tools'], title: () => data.find((t) => t.id === route.parts[0])?.meta.name || 'Extension tools', load, view, fresh: ([id]) => !data || (Boolean(id) && work?.id !== id) };
