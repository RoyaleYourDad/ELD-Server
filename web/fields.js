// Plain names for the codes in copy messages.
export const GROUPS = [
  ['Driver and truck', [['operator.fullName', 'Driver name'], ['operator.firstName', 'Driver first name'], ['vehicle.truckNumber', 'Truck number'], ['trailer.current', 'Trailer'], ['document.current', 'Shipping document']]],
  ['Right now', [['current.status', 'Status'], ['current.statusSinceDateTime', 'Status since'], ['current.location', 'Location'], ['current.coordinates', 'Coordinates'], ['current.dateTime', 'Date and time']]],
  ['Last pickup', [['pickup.latest.location', 'Pickup place'], ['pickup.latest.ordinalDateTime', 'Pickup day and time'], ['pickup.latest.dateTime', 'Pickup full date and time'], ['pickup.latest.trailer', 'Pickup trailer'], ['pickup.latest.document', 'Pickup document']]],
  ['Last delivery', [['delivery.latest.location', 'Delivery place'], ['delivery.latest.ordinalDateTime', 'Delivery day and time'], ['delivery.latest.dateTime', 'Delivery full date and time']]],
  ['Shift', [['shift.latest.start.location', 'Shift start place'], ['shift.latest.start.dateTime', 'Shift start time'], ['reset.latest.location', 'Last shift location'], ['reset.latest.start.dateTime', 'Last shift break start'], ['reset.latest.end.dateTime', 'Last shift break end'], ['reset.latest.duration', 'Last shift break length']]],
  ['Cycle', [['cycle.latest.reset.location', 'Last cycle location'], ['cycle.latest.reset.start.dateTime', 'Last cycle reset start'], ['cycle.latest.reset.end.dateTime', 'Last cycle reset end']]],
  ['Hours in the last 8 days', [['totals.window.driving', 'Driving time'], ['totals.window.onDutyInclusive', 'On duty time with driving'], ['totals.window.off', 'Off duty time'], ['totals.window.sleep', 'Sleeper time']]],
  ['Your team', [['operator.id', 'ID of the person who copies']]],
];
const KNOWN = new Map(GROUPS.flatMap(([, fields]) => fields));
const INSIDE = { label: 'Pickup number', location: 'Pickup place', ordinalDateTime: 'Pickup day and time', dateTime: 'Pickup full date and time' };
const CASES = {
  'current.hasLoad': 'Only if the driver has a load', 'pickup.single': 'Only if there is 1 pickup', 'pickup.multi': 'Only if there are 2 or more pickups', 'pickup.none': 'Only if there is no pickup',
  'pickup.list': 'Repeat for each pickup',
};

const words = (path) => {
  const text = path.replace(/\.latest\b/g, '').replace(/[._]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return text[0].toUpperCase() + text.slice(1);
};
const nameOf = (path) => (path.startsWith('this.') ? INSIDE[path.slice(5)] || words(path.slice(5)) : KNOWN.get(path) || words(path));

// "{{pickup.latest.location | default:"N/A"}}" -> { kind: 'field', name: 'Pickup place' }
export function explain(code) {
  const inside = code.slice(2, -2).trim();
  if (inside === '/if') return { kind: 'end', name: 'end' };
  if (inside === '/each') return { kind: 'end', name: 'end of repeat' };
  if (inside === 'else') return { kind: 'end', name: 'otherwise' };
  const [, block, path] = /^#(\w+)\s+(.+)$/.exec(inside) || [];
  if (block) return { kind: 'case', name: CASES[path] || (block === 'each' ? `Repeat for each: ${words(path)}` : `Only if: ${words(path)}`) };
  return { kind: 'field', name: nameOf(inside.split('|')[0].trim()) };
}
