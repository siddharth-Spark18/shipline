// File attachments (docs/plans/shipline-4-1-0-attachments-session-time.md): content-based classification, the safe name, the
// "Attached files" block, the pending clean-up, the upload route (limits, names, types), a send with `files` (the block in the
// text claude gets, the move into the chat's folder, --add-dir), the download route's path checks, the delete, a paired
// phone, and the desktop app's open/reveal decision. Runs the UI server in-process against test/fixtures/fake-claude.mjs.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, openEvents, rawRequest, repoPath, startUi } from './helpers.mjs';
import {
  isEventType,
  readSessions,
  startChat,
  stopChat,
  useFakeClaude,
  waitUntil,
} from './chat-helpers.mjs';
import {
  ATTACHED_HEADER,
  ATTACHED_INLINE_HEADER,
  attachedBlock,
  classify,
  cleanupPending,
  countPdfPages,
  decodeText,
  formatSize,
  safeName,
} from '../../src/ui/attachments.mjs';
import { attachmentAction, OPEN_EXTENSIONS } from '../../../desktop/src/open-attachment.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const ZIP = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(64)]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n');
const MB = 1024 * 1024;

// ---------- the module ----------

describe('classify', () => {
  const kind = (name, buf) => classify(name, Buffer.from(buf));
  const refused = (name, buf, status, code) => {
    try {
      classify(name, Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    } catch (e) {
      assert.equal(e.status, status);
      assert.equal(e.code, code);
      return;
    }
    assert.fail(`${name} was accepted`);
  };

  test('a PDF is judged by its first bytes, whatever the name', () => {
    assert.equal(kind('report.pdf', PDF), 'pdf');
    assert.equal(kind('no-extension', PDF), 'pdf');
    refused('x.pdf', 'not a pdf at all\0\0\0', 415, 'unreadable-file');
  });

  test('a notebook is a .ipynb that is valid UTF-8 JSON; an invalid one is judged as text', () => {
    assert.equal(kind('a.ipynb', JSON.stringify({ cells: [], nbformat: 4 })), 'notebook');
    assert.equal(kind('broken.ipynb', '{ not json'), 'text');
  });

  test('text is judged by content: code, CSV and a .ts file all count; UTF-16 with a BOM counts', () => {
    assert.equal(kind('a.ts', 'export const x: number = 1;\n'), 'text');
    assert.equal(kind('data.csv', 'a,b\n1,2\n'), 'text');
    assert.equal(kind('日本語.txt', 'こんにちは'), 'text');
    assert.equal(classify('u16.txt', Buffer.from('\ufeffhello', 'utf16le')), 'text');
    assert.equal(decodeText(Buffer.from('\ufeffhello', 'utf16le')), 'hello');
    const be = Buffer.from('\ufeffhello', 'utf16le').swap16();
    assert.equal(decodeText(be), 'hello');
  });

  test('a character cut by the 8 KB sniff window is still text', () => {
    // A 3-byte character that straddles byte 8192.
    const buf = Buffer.from('a'.repeat(8191) + '€' + 'b'.repeat(100));
    assert.equal(classify('long.txt', buf), 'text');
  });

  test('binaries are refused (415), an empty file is 400 empty-file, an image is 400 use-image', () => {
    refused('x.zip', ZIP, 415, 'unreadable-file');
    refused('x.bin', Buffer.from([1, 2, 0, 3, 4]), 415, 'unreadable-file');
    refused('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x61, 0x75, 0x20, 0x6c, 0x61, 0x69, 0x74]), 415, 'unreadable-file');
    refused('empty.txt', Buffer.alloc(0), 400, 'empty-file');
    refused('p.png', PNG, 400, 'use-image');
    refused('p.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 400, 'use-image');
    refused('p.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 400, 'use-image');
  });
});

describe('safeName', () => {
  test('the base name only; separators, NUL and control characters become _; never empty, . or ..', () => {
    assert.equal(safeName('../../x'), 'x');
    assert.equal(safeName('a/b'), 'b');
    assert.equal(safeName('a\\b.txt'), 'b.txt');
    assert.equal(safeName('..'), 'file');
    assert.equal(safeName('.'), 'file');
    assert.equal(safeName(''), 'file');
    assert.equal(safeName('a\u0000b\nc'), 'a_b_c');
    assert.equal(safeName('dir/'), 'file');
  });

  test('cut to 120 characters, keeping the extension', () => {
    const n = safeName(`${'a'.repeat(300)}.pdf`);
    assert.equal(n.length, 120);
    assert.ok(n.endsWith('.pdf'));
  });

  test('the name of the metadata file is never a name', () => {
    assert.notEqual(safeName('.shipline-attachment.json'), '.shipline-attachment.json');
  });
});

describe('the block, sizes and pages', () => {
  test('formatSize: KB rounded (at least 1), MB with one decimal', () => {
    assert.equal(formatSize(10), '1 KB');
    assert.equal(formatSize(48 * 1024), '48 KB');
    assert.equal(formatSize(1.2 * MB), '1.2 MB');
  });

  test('attachedBlock: the header and one "- <path> (<size>)" line per file; the inline header differs', () => {
    const files = [
      { path: '/h/attachments/c/1/report.pdf', size: 1.2 * MB },
      { path: '/Application Support/x (1)/data.csv', size: 48 * 1024 },
    ];
    assert.equal(
      attachedBlock(files),
      `${ATTACHED_HEADER}\n- /h/attachments/c/1/report.pdf (1.2 MB)\n- /Application Support/x (1)/data.csv (48 KB)`,
    );
    assert.ok(attachedBlock(files, { inline: true }).startsWith(ATTACHED_INLINE_HEADER));
    assert.equal(ATTACHED_HEADER, 'Attached files (read each one with the Read tool):');
    assert.equal(ATTACHED_INLINE_HEADER, 'Attached files (their contents are included above):');
  });

  test('countPdfPages: /Type /Page objects only (not /Pages); 1 per 100 KB when none are found; object streams are inflated', async () => {
    const zlib = await import('node:zlib');
    const pages = (n) => Buffer.from(`%PDF-1.4\n/Type /Pages\n${'<< /Type /Page >>\n'.repeat(n)}`);
    assert.equal(countPdfPages(pages(60)), 60);
    assert.equal(countPdfPages(Buffer.from('%PDF-1.4\n/Type /Pages\n')), 1);
    assert.equal(countPdfPages(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(250 * 1024)])), 3);
    const inner = zlib.deflateSync(Buffer.from('<< /Type /Page >> << /Type /Page >> << /Type /Page >>'));
    const withStream = Buffer.concat([
      Buffer.from('%PDF-1.5\n1 0 obj\n<< /Type /ObjStm >>\nstream\n'),
      inner,
      Buffer.from('\nendstream\nendobj\n'),
    ]);
    assert.equal(countPdfPages(withStream), 3);
  });
});

describe('the pending clean-up', () => {
  let scratch;
  let saved;
  before(() => {
    scratch = tmpDir('shipline-att-mod-');
    saved = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = homeFor(scratch);
  });
  after(() => {
    process.env.SHIPLINE_HOME = saved;
    removeDir(scratch);
  });

  const pending = (id, meta) => {
    const dir = path.join(process.env.SHIPLINE_HOME, 'attachments', 'pending', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'f.txt'), 'x');
    writeFileSync(path.join(dir, '.shipline-attachment.json'), JSON.stringify({ name: 'f.txt', size: 1, ...meta }));
    return dir;
  };

  test('uploads older than 24 hours go; a queued message keeps its uploads for 7 days', () => {
    const now = Date.now();
    const ago = (h) => new Date(now - h * 3600_000).toISOString();
    const fresh = pending('aaaaaaaaaaaaaaa1', { createdAt: ago(1) });
    const old = pending('aaaaaaaaaaaaaaa2', { createdAt: ago(25) });
    const queued = pending('aaaaaaaaaaaaaaa3', { createdAt: ago(30), queuedAt: ago(5) });
    const queuedLong = pending('aaaaaaaaaaaaaaa4', { createdAt: ago(24 * 9), queuedAt: ago(24 * 8) });
    assert.equal(cleanupPending(now), 2);
    assert.ok(existsSync(fresh));
    assert.equal(existsSync(old), false);
    assert.ok(existsSync(queued));
    assert.equal(existsSync(queuedLong), false);
  });

  test('a folder with no metadata is judged by its own age; no pending folder at all is fine', () => {
    const dir = path.join(process.env.SHIPLINE_HOME, 'attachments', 'pending', 'bbbbbbbbbbbbbbb1');
    mkdirSync(dir, { recursive: true });
    const week = new Date(Date.now() - 7 * 24 * 3600_000);
    utimesSync(dir, week, week);
    assert.equal(cleanupPending(), 1);
    rmSync(path.join(process.env.SHIPLINE_HOME, 'attachments'), { recursive: true, force: true });
    assert.equal(cleanupPending(), 0);
  });
});

// ---------- the desktop app's decision ----------

describe('attachmentAction (desktop:open-attachment)', () => {
  let home;
  before(() => {
    home = tmpDir('shipline-att-open-');
    mkdirSync(path.join(home, 'attachments', 'c', 'u'), { recursive: true });
  });
  after(() => removeDir(home));
  const file = (name) => {
    const f = path.join(home, 'attachments', 'c', 'u', name);
    writeFileSync(f, 'x');
    return f;
  };

  test('an allow-listed type opens; a script, a launcher or a file with no extension is shown in Finder', () => {
    assert.equal(attachmentAction(file('a.pdf'), home).action, 'open');
    assert.equal(attachmentAction(file('a.CSV'), home).action, 'open');
    assert.equal(attachmentAction(file('.env.example'), home).action, 'open');
    for (const n of ['run.command', 'run.tool', 'x.terminal', 'x.webloc', 'x.fileloc', 'x.inetloc', 'a.sh', 'a.zsh', 'a.html', 'Makefile', 'x.app'])
      assert.equal(attachmentAction(file(n), home).action, 'reveal', n);
    assert.ok(!OPEN_EXTENSIONS.has('sh') && !OPEN_EXTENSIONS.has('zsh') && !OPEN_EXTENSIONS.has('html'));
  });

  test('a path outside <home>/attachments/, a relative one, one that is gone and a non-string are refused', () => {
    const outside = path.join(home, 'other.pdf');
    writeFileSync(outside, 'x');
    assert.equal(attachmentAction(outside, home).action, 'refuse');
    assert.equal(attachmentAction('attachments/c/u/a.pdf', home).action, 'refuse');
    assert.equal(attachmentAction(path.join(home, 'attachments', 'c', 'u', 'gone.pdf'), home).action, 'refuse');
    assert.equal(attachmentAction(42, home).action, 'refuse');
    assert.equal(attachmentAction(file('b.pdf'), undefined).action, 'refuse');
    // A link inside the folder that points out of it is refused too.
    const link = path.join(home, 'attachments', 'c', 'u', 'link.pdf');
    symlinkSync(outside, link);
    assert.equal(attachmentAction(link, home).action, 'refuse');
  });
});

// ---------- the server ----------

describe('the server', () => {
  let dir;
  let fake;
  let ui;
  let ev;
  const PHONE_HOST = 'phone-test.tail1234.ts.net';
  const PHONE_USER = 'me@example.com';
  const saved = {};

  before(async () => {
    fake = useFakeClaude();
    dir = makeRepo({ commitInit: true });
    // A fake `tailscale` for the phone (paired device) check.
    const bin = path.join(fake.scratch, 'bin');
    mkdirSync(bin);
    const status = JSON.stringify({
      BackendState: 'Running',
      Self: { DNSName: `${PHONE_HOST}.`, UserID: 1 },
      User: { 1: { LoginName: PHONE_USER } },
      CertDomains: [PHONE_HOST],
    });
    writeFileSync(
      path.join(bin, 'tailscale'),
      `#!/bin/sh\nif [ "$1" = status ]; then echo '${status}'; exit 0; fi\nif [ "$1 $2" = "serve status" ]; then echo '{}'; exit 0; fi\nexit 0\n`,
    );
    chmodSync(path.join(bin, 'tailscale'), 0o755);
    saved.PATH = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
    ui = await startUi(dir);
    ev = await openEvents(ui);
  });

  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    process.env.PATH = saved.PATH;
    removeDir(dir);
    if (fake) fake.cleanup();
  });

  const home = () => ui.home;
  const pendingDir = (id) => path.join(home(), 'attachments', 'pending', id);
  const chatDir = (chatId) => path.join(home(), 'attachments', chatId);
  const upload = (name, body, { cookie = ui.cookie, origin = ui.origin } = {}) => {
    process.env.SHIPLINE_HOME = ui.home;
    return fetch(`${ui.base}${repoPath(ui, `/api/attachments?name=${encodeURIComponent(name)}`)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        ...(cookie ? { cookie } : {}),
        ...(origin ? { origin } : {}),
      },
      body,
    }).then(async (r) => {
      const text = await r.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: r.status, json, text };
    });
  };
  const download = (chatId, uploadId, name, { cookie = ui.cookie } = {}) => {
    process.env.SHIPLINE_HOME = ui.home;
    return fetch(
      `${ui.base}${repoPath(ui, `/api/chats/${chatId}/attachments/${uploadId}/${name}`)}`,
      { headers: cookie ? { cookie } : {} },
    );
  };
  const stdinFile = () => process.env.FAKE_CLAUDE_STDIN_OUT;
  const stdinMessages = () =>
    existsSync(stdinFile())
      ? readFileSync(stdinFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  const textOf = (m) => m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const sessionOf = (id) => readSessions(dir).find((c) => c.id === id);
  let n = 0;
  const withStdin = (script = 'normal-turn') =>
    fake.script(script, { FAKE_CLAUDE_STDIN_OUT: path.join(fake.scratch, `stdin-att-${++n}.jsonl`) });

  describe('the upload route', () => {
    test('a text file, a PDF and a notebook: the answer is { id, name, size, kind } and the file waits under pending/', async () => {
      const t = await upload('notes.txt', Buffer.from('hello\n'));
      assert.equal(t.status, 200, t.text);
      assert.deepEqual(Object.keys(t.json).sort(), ['id', 'kind', 'name', 'size']);
      assert.match(t.json.id, /^[0-9a-f]{16}$/);
      assert.deepEqual([t.json.name, t.json.size, t.json.kind], ['notes.txt', 6, 'text']);
      assert.equal(readFileSync(path.join(pendingDir(t.json.id), 'notes.txt'), 'utf8'), 'hello\n');
      const p = await upload('report.pdf', PDF);
      assert.equal(p.json.kind, 'pdf');
      const nb = await upload('a.ipynb', Buffer.from('{"cells":[]}'));
      assert.equal(nb.json.kind, 'notebook');
    });

    test('names: ../../x, a/b, .. and a NUL are stored under the safe name inside pending/<id>/', async () => {
      for (const [raw, safe] of [
        ['../../x', 'x'],
        ['a/b', 'b'],
        ['..', 'file'],
        ['a\u0000b', 'a_b'],
      ]) {
        const r = await upload(raw, Buffer.from('data'));
        assert.equal(r.status, 200, `${JSON.stringify(raw)}: ${r.text}`);
        assert.equal(r.json.name, safe);
        assert.deepEqual(
          readdirSync(pendingDir(r.json.id)).filter((f) => !f.startsWith('.')),
          [safe],
        );
      }
      assert.ok(!existsSync(path.join(home(), 'x')), 'nothing escaped the folder');
    });

    test('a zip is 415 unreadable-file, a PNG is 400 use-image, an empty file is 400, a missing name is 400', async () => {
      const zip = await upload('a.zip', ZIP);
      assert.equal(zip.status, 415, zip.text);
      assert.equal(zip.json.error.code, 'unreadable-file');
      assert.equal(zip.json.error.message, "Claude can't read this kind of file");
      const png = await upload('a.png', PNG);
      assert.equal(png.status, 400, png.text);
      assert.equal(png.json.error.code, 'use-image');
      const empty = await upload('e.txt', Buffer.alloc(0));
      assert.equal(empty.status, 400);
      assert.equal(empty.json.error.code, 'empty-file');
      process.env.SHIPLINE_HOME = ui.home;
      const noName = await fetch(`${ui.base}${repoPath(ui, '/api/attachments')}`, {
        method: 'POST',
        headers: { cookie: ui.cookie, origin: ui.origin },
        body: Buffer.from('x'),
      });
      assert.equal(noName.status, 400);
    });

    test('over 20 MB is 413 and nothing is written', async () => {
      const before = existsSync(path.join(home(), 'attachments', 'pending'))
        ? readdirSync(path.join(home(), 'attachments', 'pending')).length
        : 0;
      const r = await upload('big.log', Buffer.alloc(21 * MB, 'a'));
      assert.equal(r.status, 413, r.text);
      const after = existsSync(path.join(home(), 'attachments', 'pending'))
        ? readdirSync(path.join(home(), 'attachments', 'pending')).length
        : 0;
      assert.equal(after, before);
      const ok = await upload('ok.log', Buffer.alloc(20 * MB, 'a'));
      assert.equal(ok.status, 200, ok.text);
    });

    test('the waiting space is 400 MB: past it an upload is 413 pending-full', async () => {
      const dirFull = pendingDir('cccccccccccccccc');
      mkdirSync(dirFull, { recursive: true });
      writeFileSync(path.join(dirFull, 'f.txt'), 'x');
      writeFileSync(
        path.join(dirFull, '.shipline-attachment.json'),
        JSON.stringify({ name: 'f.txt', size: 399 * MB, createdAt: new Date().toISOString() }),
      );
      try {
        const r = await upload('more.txt', Buffer.alloc(2 * MB, 'a'));
        assert.equal(r.status, 413, r.text);
        assert.equal(r.json.error.code, 'pending-full');
        assert.equal(r.json.error.message, 'Too many unsent files; send or remove some first.');
      } finally {
        rmSync(dirFull, { recursive: true, force: true });
      }
    });

    test('without a session cookie the upload and the download are 401', async () => {
      const up = await upload('x.txt', Buffer.from('x'), { cookie: null });
      assert.equal(up.status, 401);
      const dl = await download('00000000-0000-4000-8000-000000000001', 'aaaaaaaaaaaaaaaa', 'x.txt', {
        cookie: null,
      });
      assert.equal(dl.status, 401);
    });
  });

  describe('sending files', () => {
    let chatId;
    let uploaded;

    test('a new chat with files: the block is at the end of the text claude gets, the files move into the chat folder, --add-dir names only that folder', async () => {
      const a = await upload('report.pdf', PDF);
      const b = await upload('data.csv', Buffer.from('a,b\n1,2\n'));
      uploaded = { a: a.json, b: b.json };
      withStdin();
      const since = ev.mark();
      const r = await api(ui, 'POST', '/api/chats', {
        body: { message: 'What is in these?', files: [a.json.id, b.json.id] },
      });
      assert.equal(r.status, 200, r.text);
      chatId = r.json.id;
      await ev.waitFor(isEventType(chatId, 'result'), 10_000, since);
      const first = stdinMessages()[0];
      const aPath = path.join(chatDir(chatId), a.json.id, 'report.pdf');
      const bPath = path.join(chatDir(chatId), b.json.id, 'data.csv');
      assert.deepEqual(first.message.content, [
        {
          type: 'text',
          text: `What is in these?\n\n${ATTACHED_HEADER}\n- ${aPath} (${formatSize(PDF.length)})\n- ${bPath} (${formatSize(8)})`,
        },
      ]);
      assert.ok(existsSync(aPath) && existsSync(bPath));
      assert.equal(existsSync(pendingDir(a.json.id)), false, 'moved, not copied');
      const run = fake.runs()[0];
      assert.equal(run.argv.filter((x) => x === '--add-dir').length, 1);
      assert.equal(run.argv[run.argv.indexOf('--add-dir') + 1], chatDir(chatId));
      // The chat's own log shows what was sent, block included (the chips are parsed from it).
      const page = await api(ui, 'GET', `/api/chats/${chatId}`);
      const user = page.json.entries.find((e) => e.type === 'user');
      assert.ok(user.text.includes(ATTACHED_HEADER));
    });

    test('a later message in the running chat adds files; a message of only files is accepted', async () => {
      const c = await upload('late.txt', Buffer.from('late'));
      const mark = ev.mark();
      const r = await api(ui, 'POST', `/api/chats/${chatId}/message`, {
        body: { text: '', files: [c.json.id] },
      });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(chatId, 'result'), 10_000, mark);
      const msg = stdinMessages()[1];
      assert.equal(msg.message.content.length, 1);
      assert.ok(
        textOf(msg).startsWith(`${ATTACHED_HEADER}\n- ${path.join(chatDir(chatId), c.json.id, 'late.txt')}`),
      );
      // Text and images alone still need something to send.
      const none = await api(ui, 'POST', `/api/chats/${chatId}/message`, { body: { text: '', files: [] } });
      assert.equal(none.status, 400);
    });

    test('400 bad-file: an unknown id, a non-list, more than 10, a repeated id, and an upload made for another context', async () => {
      const bad = async (files) => {
        const r = await api(ui, 'POST', `/api/chats/${chatId}/message`, { body: { text: 'x', files } });
        assert.equal(r.status, 400, JSON.stringify(files) + r.text);
        assert.equal(r.json.error.code, 'bad-file');
      };
      await bad(['ffffffffffffffff']);
      await bad(['../../etc/passwd']);
      await bad('aaaaaaaaaaaaaaaa');
      const many = [];
      for (let i = 0; i < 11; i++) many.push((await upload(`m${i}.txt`, Buffer.from('m'))).json.id);
      await bad(many);
      await bad([many[0], many[0]]);
      // An upload written for another context (here: edited to name one) is not this chat's.
      const other = (await upload('other.txt', Buffer.from('o'))).json;
      const meta = path.join(pendingDir(other.id), '.shipline-attachment.json');
      writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, 'utf8')), context: 'chat-someone-else' }));
      await bad([other.id]);
      // A bad send left everything pending, so a retry works.
      assert.ok(existsSync(pendingDir(many[0])));
    });

    test('a chat started with only a file is titled by its name', async () => {
      // The chat of the tests above is done: stop it, so this start is a new chat here and not a worktree chat.
      await stopChat(ui, ev, chatId);
      const f = await upload('only-this.txt', Buffer.from('x'));
      withStdin();
      const since = ev.mark();
      const r = await api(ui, 'POST', '/api/chats', { body: { message: '', files: [f.json.id] } });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(r.json.id, 'result'), 10_000, since);
      try {
        assert.equal(sessionOf(r.json.id).title, 'only-this.txt');
      } finally {
        await stopChat(ui, ev, r.json.id);
      }
    });

    test('a queued message keeps its uploads pending until it is sent; the queue view lists them and the clean-up leaves them', async () => {
      fake.unrelease();
      withStdin('busy-turn');
      const id = await startChat(ui, ev, 'go');
      try {
        const q = await upload('queued.txt', Buffer.from('queued'));
        const r = await api(ui, 'PUT', `/api/chats/${id}/queue`, {
          body: { text: 'then this', files: [q.json.id] },
        });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.queued, true);
        assert.deepEqual(r.json.queue.files, [
          { id: q.json.id, name: 'queued.txt', size: 6, kind: 'text' },
        ]);
        assert.ok(existsSync(pendingDir(q.json.id)), 'not moved while it waits');
        assert.ok(JSON.parse(readFileSync(path.join(pendingDir(q.json.id), '.shipline-attachment.json'), 'utf8')).queuedAt);
        // A day later the clean-up still leaves it (queued uploads live for 7 days).
        process.env.SHIPLINE_HOME = ui.home;
        cleanupPending(Date.now() + 25 * 3600_000);
        assert.ok(existsSync(pendingDir(q.json.id)));
        const mark = ev.mark();
        fake.release();
        await waitUntil(() => stdinMessages().length >= 2, 10_000);
        await ev.waitFor(isEventType(id, 'result'), 10_000, mark);
        const sent = stdinMessages()[1];
        assert.ok(textOf(sent).startsWith('then this\n\n' + ATTACHED_HEADER));
        assert.ok(existsSync(path.join(chatDir(id), q.json.id, 'queued.txt')));
        assert.equal(existsSync(pendingDir(q.json.id)), false);
      } finally {
        fake.unrelease();
        await stopChat(ui, ev, id);
      }
    });
  });

  describe('the download route', () => {
    let chatId;
    let file;
    before(async () => {
      file = (await upload('page.html', Buffer.from('<script>alert(1)</script>'))).json;
      withStdin();
      const since = ev.mark();
      const r = await api(ui, 'POST', '/api/chats', { body: { message: 'x', files: [file.id] } });
      chatId = r.json.id;
      await ev.waitFor(isEventType(chatId, 'result'), 10_000, since);
    });
    after(async () => {
      await stopChat(ui, ev, chatId);
    });

    test('the file comes back as a download: attachment, nosniff, its own type, never rendered', async () => {
      const r = await download(chatId, file.id, 'page.html');
      assert.equal(r.status, 200);
      assert.equal(await r.text(), '<script>alert(1)</script>');
      assert.match(r.headers.get('content-disposition'), /^attachment; filename="page\.html"/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
    });

    test('a non-ASCII name still gives a valid header', async () => {
      const u = (await upload('résumé 日本.txt', Buffer.from('x'))).json;
      const m = await api(ui, 'POST', `/api/chats/${chatId}/message`, { body: { text: 'y', files: [u.id] } });
      assert.equal(m.status, 200, m.text);
      await waitUntil(() => existsSync(path.join(chatDir(chatId), u.id, u.name)), 5000);
      const r = await download(chatId, u.id, encodeURIComponent(u.name));
      assert.equal(r.status, 200);
      assert.match(
        r.headers.get('content-disposition'),
        /^attachment; filename="[ -~]+"; filename\*=UTF-8''r%C3%A9sum%C3%A9%20%E6%97%A5%E6%9C%AC\.txt$/,
      );
    });

    test('another chat, a bad upload id, a traversal in the name, the metadata file and a missing file are 404', async () => {
      const other = '00000000-0000-4000-8000-0000000000aa';
      for (const [c, u, n] of [
        [other, file.id, 'page.html'],
        [chatId, 'ffffffffffffffff', 'page.html'],
        [chatId, '../..', 'page.html'],
        [chatId, file.id, '..%2F..%2F..%2Fx'],
        [chatId, file.id, '.shipline-attachment.json'],
        [chatId, file.id, 'missing.html'],
      ]) {
        const r = await download(c, u, n);
        assert.equal(r.status, 404, `${c}/${u}/${n}`);
      }
    });

    test('a link inside the folder that points outside it is 404', async () => {
      const secret = path.join(fake.scratch, 'secret.txt');
      writeFileSync(secret, 'secret');
      const folder = path.join(chatDir(chatId), 'eeeeeeeeeeeeeeee');
      mkdirSync(folder, { recursive: true });
      symlinkSync(secret, path.join(folder, 'link.txt'));
      const r = await download(chatId, 'eeeeeeeeeeeeeeee', 'link.txt');
      assert.equal(r.status, 404);
      assert.notEqual(await r.text(), 'secret');
    });
  });

  describe('delete', () => {
    test("deleting a chat removes its attachments folder", async () => {
      const f = (await upload('gone.txt', Buffer.from('bye'))).json;
      withStdin();
      const since = ev.mark();
      const r = await api(ui, 'POST', '/api/chats', { body: { message: 'x', files: [f.id] } });
      await ev.waitFor(isEventType(r.json.id, 'result'), 10_000, since);
      assert.ok(existsSync(chatDir(r.json.id)));
      const del = await api(ui, 'DELETE', `/api/chats/${r.json.id}`);
      assert.equal(del.status, 200, del.text);
      assert.equal(existsSync(chatDir(r.json.id)), false);
    });
  });

  describe('a paired phone', () => {
    test('can upload and download an attachment, and cannot change the chat defaults (403)', async () => {
      const on = await api(ui, 'POST', '/api/remote', { body: { enabled: true } });
      assert.equal(on.status, 200, on.text);
      const pair = await api(ui, 'POST', '/api/remote/pair');
      assert.equal(pair.status, 200, pair.text);
      const code = new URL(pair.json.url).searchParams.get('c');
      const phoneHeaders = { host: PHONE_HOST, 'tailscale-user-login': PHONE_USER };
      const claim = await rawRequest(ui.port, {
        method: 'POST',
        path: '/api/remote/claim',
        headers: { ...phoneHeaders, 'content-type': 'application/json', origin: `https://${PHONE_HOST}` },
        body: JSON.stringify({ code, name: 'Phone' }),
      });
      assert.equal(claim.status, 200, claim.text);
      const cookie = [].concat(claim.headers['set-cookie'])[0].split(';')[0];
      const phone = (method, p, body, extra = {}) =>
        rawRequest(ui.port, {
          method,
          path: p,
          headers: {
            ...phoneHeaders,
            cookie,
            ...(method === 'GET' ? {} : { origin: `https://${PHONE_HOST}` }),
            ...extra,
          },
          body,
        });
      const up = await phone(
        'POST',
        repoPath(ui, '/api/attachments?name=from-phone.txt'),
        Buffer.from('phone data'),
        { 'content-type': 'application/octet-stream' },
      );
      assert.equal(up.status, 200, up.text);
      assert.equal(up.json.name, 'from-phone.txt');
      // Send it from the laptop's chat, then the phone downloads it from the chip's link.
      withStdin();
      const since = ev.mark();
      const sent = await phone(
        'POST',
        repoPath(ui, '/api/chats'),
        JSON.stringify({ message: 'from the phone', files: [up.json.id] }),
        { 'content-type': 'application/json' },
      );
      assert.equal(sent.status, 200, sent.text);
      await ev.waitFor(isEventType(sent.json.id, 'result'), 10_000, since);
      try {
        const dl = await phone(
          'GET',
          repoPath(ui, `/api/chats/${sent.json.id}/attachments/${up.json.id}/from-phone.txt`),
        );
        assert.equal(dl.status, 200, dl.text);
        assert.equal(dl.text, 'phone data');
        const pref = await phone(
          'POST',
          '/api/preferences',
          JSON.stringify({ chatDefaults: { permissionMode: 'manual' } }),
          { 'content-type': 'application/json' },
        );
        assert.equal(pref.status, 403, pref.text);
        assert.equal(pref.json.error.code, 'laptop-only');
        const read = await phone('GET', '/api/preferences');
        assert.equal(read.status, 200);
        assert.deepEqual(read.json.chatDefaults, { model: 'opus', effort: 'high', permissionMode: 'auto' });
      } finally {
        await stopChat(ui, ev, sent.json.id);
      }
    });
  });
});
