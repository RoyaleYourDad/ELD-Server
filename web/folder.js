// Watches a folder on this PC and hands over its files each time one is saved.
const SKIP = new Set(['node_modules', '__MACOSX']);
const MAX_FILES = 3000;
const MAX_SIZE = 12e6;
export const canWatch = () => 'showDirectoryPicker' in window;

async function listFiles(dir, path = '', out = []) {
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith('.') || SKIP.has(name)) continue;
    if (handle.kind === 'directory') await listFiles(handle, `${path}${name}/`, out);
    else out.push([path + name, await handle.getFile()]);
    if (out.length > MAX_FILES) throw new Error('This folder has too many files. Pick the folder with the tools in it.');
  }
  return out;
}
const signOf = (list) => list.map(([name, file]) => `${name}:${file.size}:${file.lastModified}`).sort().join('|');
const asText = async (file) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null; // not a text file
  }
};

// onfiles gets { path: text, or null for a file that is not text }.
export async function watchFolder(dir, onfiles, onerror) {
  let sent = '';
  let seen = '';
  let busy = false;
  let stopped = false;
  const look = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const list = await listFiles(dir);
      const sign = signOf(list);
      // Two looks in a row have to agree, so a half-saved file is not sent.
      if (sign !== sent && (sign === seen || !sent)) {
        if (list.reduce((sum, [, file]) => sum + file.size, 0) > MAX_SIZE) throw new Error('This folder is too large. Pick the folder with the tools in it.');
        const files = Object.fromEntries(await Promise.all(list.map(async ([name, file]) => [name, await asText(file)])));
        if (!stopped) await onfiles(files);
        sent = sign;
      }
      seen = sign;
    } catch (err) {
      // An editor may replace a file while it is being read: the next look gets it.
      if (!['NotFoundError', 'NotReadableError'].includes(err.name) || !(await dir.queryPermission().then((p) => p === 'granted', () => false))) onerror(err);
    }
    busy = false;
  };
  const clock = new Worker('/ticker.js');
  clock.onmessage = look;
  look();
  return () => { stopped = true; clock.terminate(); };
}
