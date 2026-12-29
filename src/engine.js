// Runs the tools' own engines on the server, so a check or a preview made here
// always gives the same answer as the tool does in the browser.
import vm from 'node:vm';
import { bundle } from './bundle.js';
import { Oops } from './errors.js';
import { versionOf } from './tools.js';
import { get } from './db.js';
import { sampleLog } from './sample-log.js';

const engines = new Map();
export const forgetEngines = () => engines.clear();
async function engine(toolId, entry) {
  const row = get('SELECT version FROM tools WHERE id = ?', toolId);
  if (!row) throw new Oops(409, 'The tool this needs is not on the server.');
  const key = `${toolId}:${row.version}`;
  if (engines.get(toolId)?.key !== key) {
    const { files } = versionOf(toolId, row.version);
    const code = await bundle(files, entry, { globalName: 'engine' });
    const context = vm.createContext({ console: { log() {}, warn() {}, error() {}, info() {} } });
    vm.runInContext(`${code}\nglobalThis.engine = engine;`, context, { timeout: 5000 });
    engines.set(toolId, { key, context });
  }
  const { context } = engines.get(toolId);
  return (input) => {
    context.input = JSON.stringify(input);
    try {
      return JSON.parse(vm.runInContext('JSON.stringify(engine.run(JSON.parse(input)))', context, { timeout: 8000 }));
    } catch (err) {
      throw new Oops(422, `The log could not be read: ${err.message}`);
    }
  };
}

const CHECK = `
import { buildLogModel } from './tools/review/engine/log-model.js';
import { buildFindings, RULES } from './tools/review/engine/rules.js';
export function run({ payload, certification }) {
  const model = buildLogModel(payload);
  return {
    findings: buildFindings(model, { certification }).map((f) => ({ ...f, title: RULES[f.code]?.title || f.code })),
    tz: model.window.timezone,
    truck: model.source.vehicle.truckNumber,
    driver: model.source.driver,
    duty: model.events.filter((e) => e.isDuty).map((e) => [e.startMs, e.endMs, e.status]),
  };
}`;
export async function checkLog(payload, certification) {
  return (await engine('review', CHECK))({ payload, certification });
}

const RENDER = `
import { buildFacts } from './tools/copy-info/engine/eld-engine.js';
import { renderTemplate } from './tools/copy-info/lib/template-renderer.js';
function names(value, path, out) {
  if (/Ms$/.test(path)) return out; // raw times, only for the engine
  if (path && (value === null || typeof value !== 'object')) out.push([path, String(value ?? '')]);
  else if (Array.isArray(value)) out.push([path, value.length + ' items']);
  else if (value) for (const key of Object.keys(value)) names(value[key], path ? path + '.' + key : key, out);
  return out;
}
export function run({ body, payload, settings, withNames }) {
  const { facts } = buildFacts(payload, settings);
  const { text } = renderTemplate(body, facts, { fallbackText: settings.engine.fallbackText });
  return { text, names: withNames ? names(facts, '', []) : [] };
}`;
export async function renderPreview(body, settings, withNames) {
  return (await engine('copy-info', RENDER))({ body, payload: sampleLog(), settings, withNames });
}
