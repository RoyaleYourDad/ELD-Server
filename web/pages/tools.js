import { ago, full, h, plural, stamp } from '../ui.js';
import { canWatch, watchFolder } from '../folder.js';
import { grid, heading, modal, tabs } from '../grid.js';
import { act, api, ask, draw, go, link, route, setGuard, toast } from '../store.js';

let data = null;
let test = null; // { code, seenAt, connected, tools }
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
  if (!on && !(await ask(`Turn off ${tool.meta.name} for everyone?`, 'It stops on every computer within a minute or two, once the Rtelogs page is reloaded. You can turn it on again here any time.', 'Turn off'))) return draw();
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
  ({ tools: data, test } = await api('GET', '/tools'));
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
  await act(() => api('POST', '/tools', { tool: { ...meta, files }, base: work.base, message }), 'Published. Everyone gets it within a minute or two.', async (reply) => {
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

// ---- All tools as a zip ----

let pending = null; // the picked zip and what it would change: { file, plan, note }
async function upload(event) {
  const [picked] = event.target.files;
  event.target.value = '';
  if (!picked) return;
  if (/\.json$/i.test(picked.name)) return uploadOne(picked);
  busy = true;
  draw();
  try {
    pending = { file: picked, plan: (await api('POST', '/tools-zip', picked)).plan, note: '' };
  } catch (err) {
    toast(err.message, { bad: true });
  }
  busy = false;
  draw();
}
// The single-file format of older downloads.
async function uploadOne(picked) {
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
async function publishZip() {
  busy = true;
  draw();
  const { file: zip, note } = pending;
  await act(() => api('POST', `/tools-zip?publish=1&message=${encodeURIComponent(note.trim())}`, zip), 'Published. Everyone gets it within a minute or two.', async () => {
    pending = null;
    work = null;
    await reload();
  });
  busy = false;
  draw();
}
const STATES = { new: 'New tool', changed: 'Changed', same: 'Not changed', problem: 'Problem' };
function zipCheck() {
  const { plan } = pending;
  const problems = plan.filter((row) => row.state === 'problem').length;
  const count = plan.filter((row) => ['new', 'changed'].includes(row.state)).length;
  const close = () => { pending = null; draw(); };
  return modal('zip', problems ? 'Fix this first' : count ? 'Publish these changes?' : 'Nothing to publish', close,
    h('p', {}, problems ? 'Nothing was published. Correct the files on your PC, make the zip again and upload it.' : count ? 'Nothing is published yet. Everyone gets it once you press Publish. You can restore the old version at any time.' : 'The tools in this zip are the same as the ones in use.'),
    h('ul', { class: 'plan' }, [...plan].sort((a, b) => (a.state === 'same') - (b.state === 'same')).map((row) => h('li', { key: row.id },
      h('div', {}, h('b', {}, row.name), h('span', { class: row.problem ? 'bad' : row.state === 'same' ? 'soft' : 'good' }, STATES[row.state])),
      row.problem && h('p', { class: 'bad' }, row.problem),
      !row.problem && row.files.length > 0 && h('p', { class: 'soft' }, row.state === 'new' ? plural(row.files.length, 'file') : row.files.map((f) => (f.kind === 'changed' ? f.file : `${f.file} (${f.kind})`)).join(', '))))),
    !problems && count > 0 && h('label', { class: 'plan-note' }, 'What did you change?', h('input', { type: 'text', maxlength: 300, value: pending.note, oninput: (event) => { pending.note = event.target.value; draw(); } })),
    h('div', { class: 'actions' }, !problems && count > 0 && h('button', { type: 'button', class: 'main', disabled: busy, onclick: publishZip }, busy ? 'Publishing…' : 'Publish to everyone'), !problems && count > 0 && h('button', { type: 'button', disabled: busy, onclick: testZip }, 'Test in my Chrome first'), h('button', { type: 'button', onclick: close }, !problems && count ? 'Cancel' : 'Close')));
}
const zipLink = (label, id) => h('a', { class: 'button', href: `/api/admin/tools-zip${id ? `?tool=${encodeURIComponent(id)}` : ''}`, download: '' }, label);

// ---- Trying edits in your own Chrome ----

let folder = null; // { name, stop } while a folder on this PC is watched
let folderAt = 0; // when its files last arrived
let folderProblems = [];
let testNote = '';
async function sendFolder(files) {
  try {
    const reply = await api('POST', '/tools-test', { files });
    ({ test } = reply);
    folderProblems = reply.plan.filter((row) => row.problem).map((row) => `${row.name}: ${row.problem}`);
    folderAt = Date.now();
  } catch (err) {
    if (!err.status) throw err; // not reachable: the next look tries again
    folderProblems = [err.message];
  }
  draw();
}
async function pickFolder() {
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'eld-tools' });
  } catch (err) {
    return err.name === 'AbortError' ? undefined : toast('Chrome did not open that folder. Pick the folder you extracted.', { bad: true });
  }
  folder?.stop();
  folderAt = 0;
  folderProblems = [];
  const mine = { name: dir.name, stop() {} };
  folder = mine;
  draw();
  mine.stop = await watchFolder(dir, sendFolder, (err) => { folderProblems = [err.message]; draw(); });
}
const leaveFolder = () => { folder?.stop(); folder = null; folderProblems = []; draw(); };
async function testZip() {
  busy = true;
  draw();
  await act(() => api('POST', '/tools-test', pending.file), 'Ready to test. Press Sync now in the extension, then reload the log page.', (reply) => { ({ test } = reply); pending = null; });
  busy = false;
  draw();
}
async function publishTest() {
  busy = true;
  draw();
  await act(() => api('POST', '/tools-test/publish', { message: testNote.trim() }), 'Published. Everyone gets it within a minute or two.', async () => { testNote = ''; work = null; await reload(); });
  busy = false;
  draw();
}
async function stopTest() {
  leaveFolder();
  await act(() => api('DELETE', '/tools-test'), 'Test stopped. Your Chrome goes back to the normal tools within a minute.', reload);
}
const changeCode = () => act(() => api('POST', '/tools-test/code'), 'New test code. Paste it into Access key in the extension.', (reply) => { ({ test } = reply); draw(); });
const turnCode = (on) => act(() => api('PUT', '/tools-test/code', { on }), on ? 'The test code works again.' : 'The test code is off. Every Chrome goes back to the normal tools within a minute.', (reply) => { ({ test } = reply); draw(); });
const copyCode = () => navigator.clipboard.writeText(test.code).then(() => toast('Test code copied.'), () => toast('Select the code and copy it yourself.', { bad: true }));
const clock = (at) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });

const tryOut = () => h('section', { class: 'howto', key: 'try' }, h('h2', {}, 'Edit and test on your PC'),
  h('p', {}, 'Only the Chrome with your test code gets your edits. The team keeps the normal tools until you publish.'),
  h('ol', {},
    h('li', {}, h('b', {}, 'Connect your Chrome.'), ' Open the extension, go to Settings, paste this into Access key and press Connect.',
      h('div', { class: 'actions' }, h('label', { class: 'onoff' }, h('span', { class: test.on ? null : 'bad' }, test.on ? 'On' : 'Off'), h('input', { type: 'checkbox', role: 'switch', checked: test.on, 'aria-label': 'Test code works', onchange: (event) => turnCode(event.target.checked) })), h('code', {}, test.code), h('button', { type: 'button', onclick: copyCode }, 'Copy'), h('button', { type: 'button', onclick: changeCode }, 'Rotate code'), h('span', { class: test.connected ? 'good' : 'soft' }, !test.on ? 'Turned off, nobody can test' : test.connected ? `Connected, last checked ${clock(test.seenAt)}` : 'Not connected yet')),
      h('p', { class: 'soft' }, Date.now() < test.codeUntil ? `The code changes by itself on ${full(test.codeUntil)}, or when your test ends if you are testing then. Paste the new one after that.` : 'The code changes by itself when this test ends. Paste the new one after that.')),
    h('li', {}, h('b', {}, 'Get the files.'), ' Press Download all, right-click the zip and choose Extract All. HOW TO EDIT.txt says what each file does.'),
    h('li', {}, h('b', {}, 'Choose that folder here.'), ' Keep this page open while you work.',
      h('div', { class: 'actions' }, canWatch()
        ? folder ? [h('span', { class: folderProblems.length ? 'bad' : 'good' }, folderAt ? `Watching ${folder.name}, last read ${clock(folderAt)}` : `Reading ${folder.name}…`), h('button', { type: 'button', onclick: leaveFolder }, 'Stop watching')]
          : h('button', { type: 'button', class: 'main', onclick: pickFolder }, 'Choose folder')
        : h('span', { class: 'soft' }, 'This works in Chrome, on localhost or an https address. Here, zip the folder, press Upload zip and choose Test in my Chrome first.'))),
    h('li', {}, h('b', {}, 'Change a file and save it.'), ' Then press Sync now in the extension and reload the log page.')),
  folderProblems.length > 0 && h('div', { class: 'testing', role: 'status' }, h('b', { class: 'bad' }, 'Fix this, then save the file again'), folderProblems.map((text) => h('p', { key: text }, text)), test.tools.length > 0 && h('p', { class: 'soft' }, 'Your Chrome keeps the last good copy until then.')),
  test.tools.length > 0 ? h('div', { class: 'testing' }, h('b', {}, 'In your Chrome only'),
    h('ul', { class: 'plan' }, test.tools.map((t) => h('li', { key: t.id }, h('div', {}, h('b', {}, t.name), h('span', { class: t.arrived ? 'good' : 'soft' }, t.arrived ? 'Your Chrome has it. Reload the log page.' : test.on ? 'Waiting for your Chrome. Press Sync now in the extension.' : 'The test code is off. Turn it on to test this.')),
      h('p', { class: 'soft' }, `Saved ${clock(t.at)}: ${t.files.slice(0, 8).map((f) => (f.kind === 'changed' ? f.file : `${f.file} (${f.kind})`)).join(', ')}${t.files.length > 8 ? ` and ${t.files.length - 8} more` : ''}`)))),
    h('p', { class: 'soft' }, 'Marks and notes you save while testing are real.'),
    h('div', { class: 'actions' }, h('input', { type: 'text', maxlength: 300, placeholder: 'What did you change?', 'aria-label': 'What did you change?', value: testNote, oninput: (event) => { testNote = event.target.value; draw(); } }),
      h('button', { type: 'button', class: 'main', disabled: busy || folderProblems.length > 0, onclick: publishTest }, 'Publish to everyone'), h('button', { type: 'button', onclick: stopTest }, 'Stop test')))
    : folder && folderAt > 0 && !folderProblems.length && h('p', { class: 'soft' }, 'The folder is the same as the tools in use. Change a file and save it.'),
  h('p', { class: 'soft' }, 'If a published change goes wrong, open the tool above and press Restore on an older version.'));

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
    heading(tool.meta.name, about(tool), onOff(tool), zipLink('Download', tool.id)),
    h('div', { class: 'toolbar' }, tabs('View', [['versions', `Versions (${versions.length})`], ['files', `Code (${Object.keys(work.files).length} files)`]], mode, (id) => { mode = id; draw(); })),
    mode === 'versions' ? h('ol', { class: 'versions', key: 'versions' }, versions.map((v) => h('li', { key: v.version, class: v.version === tool.version ? 'live' : null },
      h('div', { class: 'vline' }, h('b', {}, `Version ${v.version}`), h('div', {}, h('p', {}, v.note || 'No description'), h('p', { class: 'soft', title: full(v.at) }, `${ago(v.at)} by ${v.by}`)),
        v.version === tool.version ? h('span', { class: 'good' }, 'In use') : h('button', { type: 'button', onclick: async () => {
          const back = v.version < tool.version;
          if (await ask(`${back ? 'Go back to' : 'Switch to'} version ${v.version}?`, `Everyone gets it within a minute or two. Version ${tool.version} stays here, so you can switch again.`, back ? 'Go back' : 'Switch', false)) act(() => api('POST', `/tools/${tool.id}/live`, { version: v.version }), `Everyone gets version ${v.version} now.`, reload);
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
    heading('Extension tools', 'What the Chrome extension runs for the team. A change reaches every computer within a minute or two, after Rtelogs is reloaded.', zipLink('Download all'), h('label', { class: 'button' }, busy && !pending ? 'Checking…' : 'Upload zip', h('input', { type: 'file', accept: '.zip,.json', class: 'away', disabled: busy, onchange: upload }))),
    grid({ id: 'tools', rows: data, what: null, columns: [
      { id: 'name', name: 'Tool', class: 'wide text', cell: (t) => [link(`/tools/${t.id}`, { class: 'name' }, t.meta.name), h('p', { class: 'sub' }, about(t))] }, { id: 'version', name: 'Version', num: true, cell: (t) => String(t.version) },
      { id: 'at', name: 'Updated', cell: (t) => stamp(Date.parse(t.stamp)) }, { id: 'by', name: 'By', cell: (t) => t.by }, { id: 'on', name: 'Status', cell: onOff }] }),
    tryOut(),
    pending && zipCheck(),
  ];
}

export const tools = { id: 'tools', nav: '/tools', topics: ['tools', 'tooltest'], title: () => data.find((t) => t.id === route.parts[0])?.meta.name || 'Extension tools', load, view, fresh: ([id]) => !data || (Boolean(id) && work?.id !== id) };
