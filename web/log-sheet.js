// The driver's log, drawn like the paper form: a row per day, 24 hours across,
// four duty lines. Problems sit on the line at the minute they happened.
import { clock, h, sign } from './ui.js';

const ROW = { off: 0, sleep: 1, driving: 2, on: 3 };
const NAMES = ['OFF', 'SB', 'D', 'ON'];
const HOUR = 36e5;
const LANE = 11;
const y = (status) => LANE * ROW[status] + LANE / 2;

const formats = new Map();
const keyOf = (ms, tz) => {
  if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return formats.get(tz).format(ms);
};
// The moment a local day starts. Days with a clock change are 23 or 25 hours.
function dayStart(key, tz) {
  let low = Date.parse(`${key}T00:00:00Z`) - 15 * HOUR;
  let high = low + 30 * HOUR;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (keyOf(middle, tz) < key) low = middle;
    else high = middle;
  }
  return Math.round(high / 60000) * 60000;
}
const addDay = (key, n) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export function hoursHeader(label = '') {
  return h('div', { class: 'hours', 'aria-hidden': 'true' }, h('span', {}, label),
    h('ol', {}, Array.from({ length: 25 }, (_, i) => h('li', { style: `left:${(i / 24) * 100}%` }, i % 24 === 0 ? 'M' : i === 12 ? 'N' : i % 12))));
}
export const grid = (height, lanes = 1) => [
  h('path', { class: 'quarter', d: Array.from({ length: 96 }, (_, i) => (i % 4 ? `M${i * 15} 0V${height}` : '')).join('') }),
  h('path', { class: 'hour', d: Array.from({ length: 25 }, (_, i) => `M${i * 60} 0V${height}`).join('') }),
  h('path', { class: 'lane', d: Array.from({ length: lanes + 1 }, (_, i) => `M0 ${(i * height) / lanes}H1440`).join('') }),
];

export function logSheet({ duty, tz, from, to, problems, picked, onpick }) {
  let zone = tz || 'America/New_York';
  try {
    keyOf(0, zone);
  } catch {
    zone = 'America/New_York';
  }
  const days = [];
  for (let key = keyOf(from, zone); key <= keyOf(to, zone) && days.length < 40; key = addDay(key, 1)) days.push(key);
  const sheet = days.map((key) => {
    const start = dayStart(key, zone);
    const end = dayStart(addDay(key, 1), zone);
    const x = (ms) => ((Math.min(Math.max(ms, start), end) - start) / (end - start)) * 1440;
    const parts = duty.filter(([a, b, status]) => status in ROW && b > start && a < end);
    let line = '';
    let last = null;
    let drove = 0;
    let driving = '';
    for (const [a, b, status] of parts) {
      const at = x(a).toFixed(1);
      line += last !== null && Math.abs(last - at) < 1 ? `V${y(status)}` : `M${at} ${y(status)}`;
      line += `H${x(b).toFixed(1)}`;
      last = x(b);
      if (status === 'driving') {
        drove += Math.min(b, end) - Math.max(a, start);
        driving += `M${at} ${y(status)}H${x(b).toFixed(1)}`;
      }
    }
    const mine = problems.filter((p) => (p.day ? p.day === key : p.at >= start && p.at < end));
    const minutes = Math.round(drove / 60000);
    const label = new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
    const wholeDay = mine.filter((p) => p.day);
    return h('div', { class: 'day', key },
      h('div', { class: 'daylabel' }, h('b', {}, label), wholeDay.map((p) => mark(p, picked, onpick, null))),
      h('div', { class: 'lines' },
        h('svg', { viewBox: `0 0 1440 ${LANE * 4}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, grid(LANE * 4, 4), h('path', { class: 'duty', d: line }), h('path', { class: 'drive', d: driving })),
        mine.filter((p) => !p.day).map((p) => mark(p, picked, onpick, (x(p.at) / 1440) * 100, y(duty.find(([a, b]) => p.at >= a && p.at < b)?.[2] || 'on') / (LANE * 4)))),
      h('div', { class: 'total', title: 'Driving time that day' }, parts.length ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` : '-'));
  });
  return h('div', { class: 'logsheet' }, h('div', { class: 'day head' }, hoursHeader(), h('span', { class: 'total' }, 'Driving')), sheet,
    h('p', { class: 'legend' }, `Lines top to bottom: ${NAMES.join(', ')}. Times are ${zone.split('/').pop().replace(/_/g, ' ')} time.`));
}

const mark = (p, picked, onpick, left, top) => h('button', {
  type: 'button', key: p.id, class: `mark ${picked === p.id ? 'picked' : ''}`, 'aria-label': `${p.title}${p.at && !p.day ? `, ${clock(p.at)}` : ''}`, title: p.title,
  style: left === null ? null : `left:${left}%;top:${top * 100}%`, onclick: () => onpick(p.id),
}, sign(p.severity, 15));
