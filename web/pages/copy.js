// Copy messages: what the Copy button copies. Shown the way it looks when
// pasted; the codes behind it are named chips while editing.
import { h, icon } from '../ui.js';
import { act, api, ask, draw, go, route, setGuard, toast } from '../store.js';
import { GROUPS } from '../fields.js';
import { heading, modal } from '../grid.js';

let data = null;
let current = null; // the open message: { id, name, body, saved }
let editing = false;
let codes = false;
let preview = { text: null, error: '', values: new Map() };
let find = '';
let editorApi = null;
let formats = false;

// The team sees the name in the menu, so that is the name shown here.
const buttonOf = (id) => data.buttons.find((b) => b.templateId === id);
const titleOf = (t) => buttonOf(t.id)?.label || t.name;
const dirty = () => Boolean(current) && (current.body !== current.saved.body || current.name !== current.saved.name);

async function load([id]) {
  data = await api('GET', '/copy');
  const wanted = id || (current && data.templates.some((t) => t.id === current.id) ? current.id : data.main || data.templates[0]?.id);
  const t = data.templates.find((x) => x.id === wanted);
  if (id && !t) throw Object.assign(new Error('This message was removed.'), { status: 404 });
  if (!t) current = null;
  else if (!current || current.id !== t.id || !dirty()) {
    if (current?.id !== t.id) editing = false;
    const named = { ...t, name: titleOf(t) };
    current = { ...named, saved: named };
    editorApi?.set(t.body);
    render(true);
  }
  setGuard(dirty);
}
const reload = async () => { await load(route.parts); draw(); };

let timer;
let ticket = 0;
function render(now = false) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const mine = (ticket += 1);
    try {
      const reply = await api('POST', '/copy/preview', { body: current?.body || '', names: !preview.values.size });
      if (mine !== ticket) return;
      preview = { text: reply.text, error: '', values: reply.names.length ? new Map(reply.names) : preview.values };
    } catch (err) {
      if (mine !== ticket) return;
      preview = { ...preview, error: err.message };
    }
    draw();
  }, now ? 0 : 180);
}

async function save() {
  if (!current || !dirty()) return;
  const sent = { name: current.name, body: current.body };
  const renamed = sent.name !== current.saved.name;
  await act(() => api('PATCH', `/copy/templates/${encodeURIComponent(current.id)}`, { body: sent.body, ...(renamed ? { name: sent.name } : {}), baseBody: current.saved.body }), 'Saved. Everyone gets the new message within a minute or two.', async () => {
    current.saved = { ...current.saved, ...sent };
    editing = false;
    const b = buttonOf(current.id);
    if (b && renamed) await api('PATCH', `/copy/buttons/${encodeURIComponent(b.id)}`, { label: sent.name });
    await reload();
  });
}
function discard() {
  Object.assign(current, { name: current.saved.name, body: current.saved.body });
  editing = false;
  render(true);
  draw();
}

const changeButton = (b, change, done) => act(() => api('PATCH', `/copy/buttons/${encodeURIComponent(b.id)}`, change), done, reload);
function move(b, step) {
  const ids = data.buttons.map((x) => x.id);
  const i = ids.indexOf(b.id);
  ids.splice(i, 1);
  ids.splice(i + step, 0, b.id);
  act(() => api('PUT', '/copy/buttons', { ids }), null, reload);
}
async function remove() {
  const { id, saved } = current;
  if (!(await ask(`Delete "${saved.name}"?`, 'Your team can no longer copy this message.', 'Delete'))) return;
  for (const b of data.buttons.filter((x) => x.templateId === id)) if (!(await act(() => api('DELETE', `/copy/buttons/${encodeURIComponent(b.id)}`)))) return;
  if (await act(() => api('DELETE', `/copy/templates/${encodeURIComponent(id)}`), `"${saved.name}" was deleted.`)) { current = null; setGuard(null); go('/copy'); }
}

// ---- The list ------------------------------------------------------------------------

function messages() {
  const { buttons, templates, main } = data;
  const inOrder = [...buttons.filter((b) => b.templateId).map((b) => templates.find((t) => t.id === b.templateId)), ...templates.filter((t) => !buttonOf(t.id))];
  return h('nav', { class: 'panel messages', 'aria-label': 'Copy messages' },
    h('ul', {}, inOrder.map((t) => { const b = buttonOf(t.id); return h('li', { key: t.id }, h('button', { type: 'button', 'aria-current': current?.id === t.id ? 'true' : null, onclick: () => go(`/copy/${encodeURIComponent(t.id)}`) },
      h('b', {}, titleOf(t)), h('span', { class: 'soft' }, [t.id === main && 'Main button', b?.enabled ? 'In the menu' : 'Not in the menu'].filter(Boolean).join(' · ')))); })),
    buttons.filter((b) => !b.templateId).map((b) => h('p', { class: 'soft', key: b.id }, `${b.label} copies a part of the page.`)));
}
const add = async () => {
  const reply = await act(() => api('POST', '/copy/templates', { name: 'New message', body: 'Driver: {{operator.fullName}}\nTruck: {{vehicle.truckNumber}}\n' }), 'Message added. Give it a name and write the text.');
  if (reply) { await go(`/copy/${reply.id}`); editing = true; draw(); }
};

// ---- Reading a message ------------------------------------------------------------------

// **words** are bold after pasting into Telegram and similar chats.
const pretty = (text) => text.split(/(\*\*[^*\n]+\*\*)/).map((part) => (/^\*\*[^*\n]+\*\*$/.test(part) ? h('b', {}, part.slice(2, -2)) : part));
const bubble = () => h('div', { class: `bubble ${preview.error ? 'broken' : ''}`, 'aria-live': 'polite' }, preview.error || (preview.text === null ? 'Loading…' : preview.text.trim() ? pretty(preview.text.trim()) : 'This message is empty.'));

function reading() {
  const b = buttonOf(current.id);
  const i = data.buttons.indexOf(b);
  const isMain = data.main === current.id;
  return h('section', { class: 'panel message', key: `${current.id}read` },
    h('div', { class: 'panelhead' }, h('h2', {}, current.name), h('button', { type: 'button', class: 'main', onclick: () => { editing = true; draw(); } }, 'Edit')),
    h('p', { class: 'soft' }, 'Preview with an example driver. The real details come from the open log.'),
    bubble(),
    h('ul', { class: 'options' },
      h('li', {}, h('div', {}, h('b', {}, 'Main Copy button'), h('p', { class: 'soft' }, isMain ? 'One click on Copy copies this message.' : 'Use this message when someone clicks Copy without opening the menu.')),
        isMain ? h('span', { class: 'good' }, 'In use') : h('button', { type: 'button', onclick: () => act(() => api('PUT', '/copy/formats', { main: current.id }), `The Copy button now copies "${current.name}".`, reload) }, 'Use this message')),
      h('li', {}, h('div', {}, h('b', {}, 'Show in the menu'), h('p', { class: 'soft' }, 'The menu opens with the small arrow next to the Copy button.')),
        h('input', { type: 'checkbox', role: 'switch', checked: Boolean(b?.enabled), 'aria-label': 'Show in the menu', onchange: () => (b ? changeButton(b, { enabled: !b.enabled }) : act(() => api('POST', '/copy/buttons', { label: current.name, templateId: current.id }), null, reload)) })),
      b && data.buttons.length > 1 && h('li', {}, h('div', {}, h('b', {}, 'Place in the menu'), h('p', { class: 'soft' }, `Number ${i + 1} of ${data.buttons.length}`)), h('div', { class: 'actions' }, h('button', { type: 'button', disabled: i === 0, onclick: () => move(b, -1) }, icon('up', 16), 'Up'), h('button', { type: 'button', disabled: i === data.buttons.length - 1, onclick: () => move(b, 1) }, icon('down', 16), 'Down')))),
    h('button', { type: 'button', class: 'plain danger', onclick: remove }, 'Delete message'));
}

// ---- Writing a message --------------------------------------------------------------------

function fieldList() {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (group, name) => words.every((w) => `${group} ${name}`.toLowerCase().includes(w));
  const groups = GROUPS.map(([group, fields]) => [group, fields.filter(([, name]) => hit(group, name))]).filter(([, fields]) => fields.length);
  return h('div', { class: 'fieldlist' }, h('h3', {}, 'Add a detail from the log'), h('p', { class: 'soft' }, 'Click where it should go in the text, then click a detail.'),
    h('input', { type: 'search', placeholder: 'Search, for example pickup', 'aria-label': 'Search details', value: find, oninput: (event) => { find = event.target.value; draw(); } }),
    h('div', { class: 'groups' }, groups.map(([group, fields]) => h('section', { key: group }, h('h4', {}, group), fields.map(([code, name]) => h('button', { type: 'button', key: code, onclick: () => editorApi?.insert(`{{${code} | default:"N/A"}}`) }, h('span', { class: 'chip field' }, name), h('span', { class: 'soft' }, preview.values.get(code) || 'empty for this driver'))))), !groups.length && h('p', { class: 'soft' }, 'Nothing matches.')));
}

function writing() {
  return h('section', { class: 'panel message', key: `${current.id}write` },
    h('div', { class: 'panelhead' }, h('label', { class: 'namefield' }, 'Name', h('input', { type: 'text', maxlength: 200, value: current.name, oninput: (event) => { current.name = event.target.value; draw(); } })),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', disabled: !dirty(), onclick: save }, 'Save'), h('button', { type: 'button', onclick: async () => { if (!dirty() || await ask('Throw away your changes?', 'The message goes back to how it was.', 'Throw away')) discard(); } }, 'Cancel'))),
    h('div', { class: 'writegrid' },
      h('div', {}, h('h3', {}, 'Text'), h('p', { class: 'soft' }, 'Labels with a solid border are filled in from the log. Labels with a dashed border decide when a part is shown. Put ** around words to make them bold.'),
        h('div', { class: 'editor template', key: String(codes), mount: (node) => {
          let gone = false;
          import('../editor.js').then(({ editor }) => { if (!gone) editorApi = editor(node, { text: current.body, name: 'Message text', template: true, codes, onsave: save, onchange: (body) => { current.body = body; render(); draw(); } }); }, () => toast('The editor did not load. Reload the page.', { bad: true }));
          return () => { gone = true; editorApi?.destroy(); editorApi = null; };
        } }),
        h('label', { class: 'check soft' }, h('input', { type: 'checkbox', checked: codes, onchange: (event) => { codes = event.target.checked; draw(); } }), 'Show the codes behind the labels'),
        h('h3', {}, 'How it looks'), bubble()),
      fieldList()));
}

// ---- Times and places ----------------------------------------------------------------------

const OPTIONS = { durationFormat: ['How to write a length of time', [['h+m', '4h 30m'], ['hm', '4:30'], ['hours', '4.5h']]] };
function formatForm() {
  const { engine, timezone } = data;
  const put = (patch) => act(() => api('PUT', '/copy/formats', { engine: { ...engine, ...patch.engine }, timezone: { ...timezone, ...patch.timezone } }), 'Saved.', async () => { await reload(); render(true); });
  return h('div', { class: 'form wide' },
    Object.entries(OPTIONS).map(([key, [name, options]]) => h('label', { key }, name, h('select', { value: engine[key], onchange: (event) => put({ engine: { [key]: event.target.value } }) }, !options.some(([value]) => value === engine[key]) && h('option', { value: engine[key] }, engine[key]), options.map(([value, text]) => h('option', { value, key: value }, text))))),
    h('label', { key: 'fallback' }, 'What to write when a detail is missing', h('input', { type: 'text', init: engine.fallbackText, onchange: (event) => put({ engine: { fallbackText: event.target.value } }) })),
    h('label', { key: 'tz' }, 'Time zone when the place is unknown', h('select', { value: timezone.defaultTimeZone, onchange: (event) => put({ timezone: { defaultTimeZone: event.target.value } }) }, [...new Set([timezone.defaultTimeZone, 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles'])].map((zone) => h('option', { value: zone, key: zone }, zone.split('/')[1]?.replace(/_/g, ' ') || zone)))),
    h('label', { key: 'z', class: 'check' }, h('input', { type: 'checkbox', checked: engine.includeTimezone, onchange: (event) => put({ engine: { includeTimezone: event.target.checked } }) }), 'Write the time zone after times'));
}

const view = () => [
  heading('Copy messages', 'The texts the Copy button puts on the clipboard from a driver\'s log.', h('button', { type: 'button', onclick: () => { formats = true; draw(); } }, 'Time and place format'), h('button', { type: 'button', class: 'main', onclick: add }, 'Add message')),
  h('div', { class: 'copygrid' }, messages(), current ? (editing ? writing() : reading()) : h('p', { class: 'panel none' }, 'There are no messages yet.')),
  formats && modal('formats', 'Time and place format', () => { formats = false; draw(); }, h('p', { class: 'soft' }, 'Applies to all messages. Saved at once.'), formatForm(), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { formats = false; draw(); } }, 'Close'))),
];

export const copy = { id: 'copy', nav: '/copy', topics: ['copy'], title: () => 'Copy messages', load, view, fresh: () => !data };
