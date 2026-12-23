// The entry of the utility process that runs the Shipline UI server (the same `startServer` the CLI's `shipline ui` uses), so a
// server crash or process.exit does not take the app down. It tells the app its URL, or why it could not start, and closes
// the server when the app asks (which stops every chat it started).
import { startServer } from '@forgeyard/shipline/src/ui/server.mjs';

const parent = process.parentPort;
const port = Number(process.env.SHIPLINE_DESKTOP_PORT) || 0;

// The Trash lives in the main process (Electron's shell.trashItem): the server asks for one file over this private port and waits
// for the answer. The page never sends a path; library.mjs builds it from the names. main.mjs checks it again.
const TRASH_WAIT_MS = 30_000;
const trashRequests = new Map();
let trashId = 0;
function trash(file) {
  return new Promise((resolve, reject) => {
    const id = ++trashId;
    const timer = setTimeout(() => {
      trashRequests.delete(id);
      reject(new Error('The Trash did not answer'));
    }, TRASH_WAIT_MS);
    trashRequests.set(id, { resolve, reject, timer });
    parent.postMessage({ type: 'trash', id, file });
  });
}

try {
  // desktop: true adds the accounts routes (sign-ins, installs) and the git-init route. dir: false is "no start folder": the app opens folders itself, so nothing is resolved from this process's cwd (a
  // Finder-launched app runs in /).
  const server = await startServer({ dir: false, open: false, port, desktop: true, trash });
  parent.on('message', (e) => {
    const m = e && e.data;
    if (!m) return;
    if (m.type === 'close') void server.close();
    else if (m.type === 'trash-result') {
      const r = trashRequests.get(m.id);
      if (!r) return;
      trashRequests.delete(m.id);
      clearTimeout(r.timer);
      if (m.ok === true) r.resolve();
      else r.reject(new Error('Could not move it to the Trash'));
    }
  });
  parent.postMessage({ type: 'ready', url: server.url, port: server.port });
} catch (e) {
  parent.postMessage({ type: 'error', error: (e && e.message) || String(e) });
  process.exit(1);
}
