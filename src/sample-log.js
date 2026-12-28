// An invented driver with 8 days of logs, for template previews and the demo.
const HOUR = 36e5;
const DAY = [ // hour, status, city, note
  [0, 'sleep', 'Joliet, IL', ''], [6, 'on', 'Joliet, IL', 'Pre-Trip Inspection'], [6.5, 'driving', 'Joliet, IL', ''], [10.5, 'on', 'Davenport, IA', 'Pick up'],
  [11.25, 'driving', 'Davenport, IA', ''], [14.75, 'off', 'Des Moines, IA', '30 min break'], [15.25, 'driving', 'Des Moines, IA', ''], [18.5, 'on', 'Omaha, NE', 'Delivery'], [19.25, 'sleep', 'Omaha, NE', ''],
];
const PLACES = { 'Joliet, IL': [41.525, -88.0817], 'Davenport, IA': [41.5236, -90.5776], 'Des Moines, IA': [41.5868, -93.625], 'Omaha, NE': [41.2565, -95.9345] };

export function sampleLog(now = Date.now()) {
  const midnight = Math.floor(now / (24 * HOUR)) * 24 * HOUR + 6 * HOUR; // Chicago
  const logs = [];
  let odometer = 412300;
  let engine = 9120;
  for (let day = -7; day <= 0; day += 1) {
    DAY.forEach(([hour, status, city, note], i) => {
      const start = midnight + (day * 24 + hour) * HOUR;
      const end = midnight + (day * 24 + (DAY[i + 1]?.[0] ?? 24)) * HOUR;
      if (start > now) return;
      const [lat, lng] = PLACES[city];
      logs.push({
        id: logs.length + 1, status, start_date: new Date(start).toISOString(), end_date: new Date(Math.min(end, now)).toISOString(), address: `2 mi NE of ${city}`,
        note, coordinates: { lat, lng }, odometr: Math.round(odometer), engine_hours: Math.round(engine * 10) / 10,
        document: i >= 3 && i < 7 ? '4471820' : 'empty', trailer: '53118', certify_date: null, companyId: 1,
        driver: { first_name: 'Sam', second_name: 'Carter', uid: 'sample', publicId: '100' }, vehicle: { truck_number: '207', uid: 'sample-truck' },
      });
      if (status === 'driving') {
        odometer += ((end - start) / HOUR) * 58;
        engine += (end - start) / HOUR;
      }
    });
  }
  const shifts = logs.filter((log) => log.note === 'Pre-Trip Inspection').map((log) => log.start_date);
  return { companyId: 1, shifts, cycles: shifts.slice(0, 1), logs };
}
