// The Copy button: its menu, the texts it copies, and a preview made by the
// same code the extension runs.
import { h, icon } from '../ui.js';
import { act, api, ask, draw, go, route, setGuard, toast } from '../store.js';

let data = null;
let current = null; // the open template: { id, name, body, saved, enabled }
let preview = { text: '', error: '', names: [] };
let find = '';
let editorApi = null;
let formats = false;

const dirty = () => Boolean(current) && (current.body !== current.saved.body || current.name !== current.saved.name);

async function load([id]) {
  data = await api('GET', '/copy');
  const wanted = id || (current && data.templates.some((t) => t.id === current.id) ? current.id : data.main || data.templates[0]?.id);
  const t = data.templates.find((x) => x.id === wanted);
  if (id && !t) throw Object.assign(new Error('This template was removed.'), { status: 404 });
  if (!t) current = null;
  else if (!current || current.id !== t.id || !dirty()) {
    current = { ...t, saved: t };
    editorApi?.set(t.body);
    render(!preview.names.length);
  }
  setGuard(dirty);
}
const reload = async () => { await load(route.parts); draw(); };

let timer;
let ticket = 0;
function render(names = false) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const mine = (ticket += 1);
    try {
      const reply = await api('POST', '/copy/preview', { body: current?.body || '', names });
      if (mine !== ticket) return;
      preview = { text: reply.text, error: '', names: reply.names.length ? reply.names : preview.names };
    } catch (err) {
      if (mine !== ticket) return;
      preview = { ...preview, error: err.message };
    }
    draw();
  }, names ? 0 : 180);
}

async function save() {
  if (!current || !dirty()) return;
  const sent = { name: current.name, body: current.body };
  await act(() => api('PATCH', `/copy/templates/${encodeURIComponent(current.id)}`, { ...sent, baseBody: current.saved.body }), 'Saved. Everyone gets it within 5 minutes.', async () => {
    current.saved = { ...current.saved, ...sent };
    await reload();
  });
}

const changeButton = (b, change, done) => act(() => api('PATCH', `/copy/buttons/${encodeURIComponent(b.id)}`, change), done, reload);
function move(b, step) {
  const ids = data.buttons.map((x) => x.id);
  const i = ids.indexOf(b.id);
  ids.splice(i, 1);
  ids.splice(i + step, 0, b.id);
  act(() => api('PUT', '/copy/buttons', { ids }), null, reload);
}

function menu() {
  const { buttons, templates } = data;
  const open = (id) => id && go(`/copy/${encodeURIComponent(id)}`);
  return h('section', { class: 'menu' }, h('h2', {}, 'The menu'), h('p', { class: 'soft' }, 'What your team sees next to the Copy button.'),
    h('div', { class: 'mainpick' }, h('label', {}, 'Copy button', h('select', { value: data.main || '', onchange: (event) => act(() => api('PUT', '/copy/formats', { main: event.target.value || null }), 'Changed what Copy does.', reload) }, h('option', { value: '' }, 'Built-in text'), templates.map((t) => h('option', { key: t.id, value: t.id }, t.name))))),
    h('ol', {}, buttons.map((b, i) => h('li', { key: b.id, class: `${b.enabled ? '' : 'off'} ${current && b.templateId === current.id ? 'current' : ''}` },
      h('button', { type: 'button', class: 'label', disabled: !b.templateId, onclick: () => open(b.templateId) }, b.label, !b.enabled && h('span', { class: 'soft' }, ' hidden')),
      h('span', { class: 'tools' }, h('button', { type: 'button', class: 'icon', disabled: i === 0, 'aria-label': `Move ${b.label} up`, onclick: () => move(b, -1) }, icon('up', 15)), h('button', { type: 'button', class: 'icon', disabled: i === buttons.length - 1, 'aria-label': `Move ${b.label} down`, onclick: () => move(b, 1) }, icon('down', 15)),
        h('input', { type: 'checkbox', role: 'switch', checked: b.enabled, 'aria-label': `${b.label} in the menu`, onchange: (event) => changeButton(b, { enabled: event.target.checked }) }),
        h('button', { type: 'button', class: 'icon', 'aria-label': `Remove ${b.label} from the menu`, title: 'Remove from the menu', onclick: () => act(() => api('DELETE', `/copy/buttons/${encodeURIComponent(b.id)}`), `${b.label} was removed from the menu.`, reload) }, icon('close', 14)))))),
    templates.filter((t) => !buttons.some((b) => b.templateId === t.id)).map((t) => h('p', { class: 'loose', key: t.id }, h('button', { type: 'button', class: 'text', onclick: () => open(t.id) }, t.name), ' is not in the menu. ', h('button', { type: 'button', class: 'text', onclick: () => act(() => api('POST', '/copy/buttons', { label: t.name, templateId: t.id }), 'Added to the menu.', reload) }, 'Add it'))),
    h('button', { type: 'button', onclick: async () => {
      const reply = await act(() => api('POST', '/copy/templates', { name: 'New text', body: 'Driver: {{operator.fullName}}\nTruck: {{vehicle.truckNumber}}\n' }), 'Added. Give it a name and write the text.');
      if (reply) go(`/copy/${reply.id}`);
    } }, 'New text'),
    h('button', { type: 'button', class: 'quiet', 'aria-expanded': String(formats), onclick: () => { formats = !formats; draw(); } }, 'Formats and time zone'),
    formats && formatForm());
}

const OPTIONS = {
  durationFormat: ['Durations', [['h+m', '4h 30m'], ['hm', '4:30'], ['hours', '4.5h']]], coordinateFormat: ['Coordinates', [['d5', '5 decimals'], ['d6', '6 decimals']]],
};
function formatForm() {
  const { engine, timezone } = data;
  const put = (patch) => act(() => api('PUT', '/copy/formats', { engine: { ...engine, ...patch.engine }, timezone: { ...timezone, ...patch.timezone } }), 'Saved.', async () => { await reload(); render(); });
  return h('div', { class: 'formats' },
    Object.entries(OPTIONS).map(([key, [name, options]]) => h('label', { key }, name, h('select', { value: engine[key], onchange: (event) => put({ engine: { [key]: event.target.value } }) }, !options.some(([value]) => value === engine[key]) && h('option', { value: engine[key] }, engine[key]), options.map(([value, text]) => h('option', { value, key: value }, text))))),
    h('label', { key: 'fallback' }, 'When something is missing', h('input', { type: 'text', init: engine.fallbackText, onchange: (event) => put({ engine: { fallbackText: event.target.value } }) })),
    h('label', { key: 'tz' }, 'Usual time zone', h('select', { value: timezone.defaultTimeZone, onchange: (event) => put({ timezone: { defaultTimeZone: event.target.value } }) }, [...new Set([timezone.defaultTimeZone, 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles'])].map((zone) => h('option', { value: zone, key: zone }, zone.split('/')[1]?.replace(/_/g, ' ') || zone)))),
    h('label', { key: 'z', class: 'check' }, h('input', { type: 'checkbox', checked: engine.includeTimezone, onchange: (event) => put({ engine: { includeTimezone: event.target.checked } }) }), 'Show the time zone after times'));
}

function view() {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const names = preview.names.filter(([name, value]) => words.every((w) => `${name} ${value}`.toLowerCase().includes(w)));
  return [
    h('div', { class: 'top' }, h('div', {}, h('h1', {}, 'Copy buttons'))),
    h('div', { class: 'copygrid' }, menu(),
      current ? h('section', { class: 'write', key: current.id },
        h('div', { class: 'writehead' }, h('input', { type: 'text', class: 'title', 'aria-label': 'Name of the text', maxlength: 200, value: current.name, oninput: (event) => { current.name = event.target.value; draw(); } }),
          h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', disabled: !dirty(), onclick: save }, 'Save'), dirty() && h('button', { type: 'button', onclick: () => { Object.assign(current, { name: current.saved.name, body: current.saved.body }); editorApi?.set(current.body); render(); draw(); } }, 'Discard'),
            h('button', { type: 'button', class: 'quiet danger', onclick: async () => {
              const mine = data.buttons.filter((b) => b.templateId === current.id);
              if (!(await ask(`Delete "${current.saved.name}"?`, mine.length ? 'Its button leaves the menu too.' : 'Nobody can copy this text any more.', 'Delete'))) return;
              const { id, saved } = current;
              for (const b of mine) if (!(await act(() => api('DELETE', `/copy/buttons/${encodeURIComponent(b.id)}`)))) return;
              const reply = await act(() => api('DELETE', `/copy/templates/${encodeURIComponent(id)}`), `"${saved.name}" was deleted.`);
              if (reply) { current = null; setGuard(null); go('/copy'); }
            } }, 'Delete'))),
        h('div', { class: 'editor template', mount: (node) => {
          let gone = false;
          import('../editor.js').then(({ editor }) => { if (!gone) editorApi = editor(node, { text: current.body, name: 'Template text', template: true, onsave: save, onchange: (body) => { current.body = body; render(); draw(); } }); }, () => toast('The editor did not load. Reload the page.', { bad: true }));
          return () => { gone = true; editorApi?.destroy(); editorApi = null; };
        } }),
        h('h3', {}, 'What gets copied'), h('p', { class: 'soft' }, 'For Sam Carter, an example driver.'),
        h('pre', { class: `preview ${preview.error ? 'broken' : ''}`, 'aria-live': 'polite' }, preview.error || preview.text || '(empty)'))
        : h('section', { class: 'write' }, h('p', { class: 'empty' }, 'There are no texts yet. Make one with "New text".')),
      current && h('section', { class: 'fieldlist' }, h('h2', {}, 'Fields'), h('p', { class: 'soft' }, 'Click one to put it in the text.'), h('input', { type: 'search', placeholder: 'Search fields', 'aria-label': 'Search fields', value: find, oninput: (event) => { find = event.target.value; draw(); } }),
        h('ul', {}, names.slice(0, 150).map(([name, value]) => h('li', { key: name }, h('button', { type: 'button', onclick: () => editorApi?.insert(`{{${name}}}`) }, h('b', {}, name), h('span', {}, value || '(empty)')))), !names.length && h('li', { class: 'soft' }, preview.names.length ? 'No field matches.' : 'Loading…')))),
  ];
}

export const copy = { id: 'copy', nav: '/copy', topics: ['copy'], title: () => 'Copy buttons', load, view, fresh: () => !data };
