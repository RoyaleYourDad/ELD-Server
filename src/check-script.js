import vm from 'node:vm';
import { Oops } from './errors.js';

// Page scripts are sent as they are, so a syntax error would only show up on
// people's pages. Parse them here first (this does not run them).
export function checkScript(name, code) {
  try {
    new vm.Script(code, { filename: name });
  } catch (err) {
    const line = /:(\d+)\n/.exec(err.stack)?.[1];
    throw new Oops(422, `${name}${line ? ` line ${line}` : ''}: ${err.message}`);
  }
}
