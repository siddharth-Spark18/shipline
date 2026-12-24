// The live view of a QA run (laptop only): the state of the run the QA runner (qa-run.mjs) writes into the store's
// <ui>/qa-live/<task folder name>/ folder, and its latest picture. Node 20+, no dependencies.
//   GET /api/chats/:id/qa-live/:task         -> { run, live }; also touches `watching` so the runner knows a viewer is there
//   GET /api/chats/:id/qa-live/:task/frame   -> the latest JPEG
// `:task` is matched against the project's real task folders; no path is ever built from the request.
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { qaLiveDir } from '../../templates/shipline/bin/lib.mjs';
import { tasksDir } from '../store.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { qaRunOfTask } from './tasks.mjs';

const STATE_MAX_BYTES = 256 * 1024;
const FRAME_MAX_BYTES = 4 * 1024 * 1024;
const OUTPUT_KEEP = 4000;
const MAX_STEPS = 50;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

// The task folder named `name`, or 404: only a real folder of the project's task store counts.
function taskFolder(root, name) {
  const base = tasksDir(root);
  let entries = [];
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch {
    // No task store yet.
  }
  const hit =
    typeof name === 'string' ? entries.find((e) => e.isDirectory() && e.name === name) : null;
  if (!hit) throw new HttpError(404, 'not-found', 'No such task');
  return path.join(base, hit.name);
}

// A regular file (not a link) of at most `max` bytes, read; null when it is missing or not one.
function readRegular(file, max) {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > max) return null;
    return readFileSync(file);
  } catch {
    return null;
  }
}

// Tells the runner a viewer is there, only when its folder exists (this never creates it).
function touchWatching(dir) {
  if (!existsSync(dir)) return;
  const file = path.join(dir, 'watching');
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      try {
        writeFileSync(file, '', { mode: 0o600 });
      } catch {
        // The run ended just now.
      }
    }
  }
}

// state.json as the screens read it: { phase, caseId, title, type, stepIndex, steps, command, output, frame }, or null.
function readLive(dir) {
  const buf = readRegular(path.join(dir, 'state.json'), STATE_MAX_BYTES);
  if (!buf) return null;
  let s;
  try {
    s = JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
  if (!isObj(s)) return null;
  const steps = (Array.isArray(s.steps) ? s.steps : [])
    .slice(0, MAX_STEPS)
    .filter(isObj)
    .map((x) => ({ text: text(x.text, 500) || '', ok: typeof x.ok === 'boolean' ? x.ok : null }));
  const caseId = text(s.caseId, 20);
  return {
    phase: s.phase === 'starting' ? 'starting' : 'case',
    caseId,
    title: text(s.title, 300),
    type: text(s.type, 20),
    stepIndex: Number.isInteger(s.stepIndex) && s.stepIndex >= 0 ? s.stepIndex : 0,
    steps,
    command: text(s.command, 2000),
    output: (text(s.output, 1_000_000) || '').slice(-OUTPUT_KEEP),
    frame: Number.isInteger(s.frame) && s.frame >= 0 ? s.frame : 0,
  };
}

// app: the repo context; requireChat(app, id) throws 404 for an unknown chat.
export function routes(app, requireChat) {
  const root = app.repo.root;
  return [
    {
      method: 'GET',
      path: '/api/chats/:id/qa-live/:task',
      handler: ({ params, who }) => {
        laptopOnly(who);
        requireChat(app, params.id);
        const taskDir = taskFolder(root, params.task);
        const dir = qaLiveDir(root, taskDir);
        const run = qaRunOfTask(taskDir);
        // A viewer only matters while a run goes: touch (the runner captures the page while it is fresh), and show its state.
        if (run && run.state === 'running') {
          touchWatching(dir);
          return { run, live: readLive(dir) };
        }
        return { run, live: null };
      },
    },
    {
      method: 'GET',
      path: '/api/chats/:id/qa-live/:task/frame',
      handler: ({ params, who, res }) => {
        laptopOnly(who);
        requireChat(app, params.id);
        const taskDir = taskFolder(root, params.task);
        const data = readRegular(path.join(qaLiveDir(root, taskDir), 'frame.jpg'), FRAME_MAX_BYTES);
        // A JPEG starts with FF D8.
        if (!data || data.length < 3 || data[0] !== 0xff || data[1] !== 0xd8)
          throw new HttpError(404, 'not-found', 'No picture yet');
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': data.length,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        res.end(data);
      },
    },
  ];
}
