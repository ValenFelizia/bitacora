import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { get } from 'node:http';
import { WebSocket } from 'ws';
import { WorkspaceFiles, MAX_FILE, MAX_REQUEST } from '../src/workspace-files';
import { App } from '../src/app';
import { serve } from '../src/server';
import { screenHeaders, screenProtocols, screenSecret } from './screen-fixture';
import { FakeEngine } from './fake-engine';
import type { EngineFile } from '../src/engine';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
async function fixture() {
  await mkdir('.local', { recursive: true });
  const dir = await mkdtemp(resolve('.local/files-'));
  const files = new WorkspaceFiles(join(dir, 'agency'));
  await files.initialize();
  return { dir, files, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
const upload = (name = 'foto con ñ y acentós.png') => ({ name, data: png.toString('base64') });

test('attachments validate formats, content, limits and safe unique names without overwriting', async () => {
  const f = await fixture();
  try {
    for (const name of ['foto.png', 'foto.jpg', 'foto.jpeg', 'foto.webp', 'viaje.pdf', 'notas.txt', 'notas.md', 'precios.csv', 'datos.json']) {
      const data = name.endsWith('.png') ? png : name.match(/jpe?g$/) ? Buffer.from([255,216,255,0]) : name.endsWith('.webp') ? Buffer.from('RIFF1234WEBP') : name.endsWith('.pdf') ? Buffer.from('%PDF-1.4') : Buffer.from('Hola, ñ');
      assert.equal(f.files.validate([{ name, data: data.toString('base64') }]).length, 1);
    }
    for (const input of [[upload('programa.exe')], [{ name: 'f.png', data: 'bad' }], [{ name: 'f.txt', data: Buffer.from([0]).toString('base64') }], [{ name: 'f.txt', data: Buffer.from([255]).toString('base64') }], [{ name: 'f.png', data: Buffer.from('not an image').toString('base64') }], Array(11).fill(upload()), [{ name: 'big.txt', data: 'a'.repeat(Math.ceil(MAX_FILE / 3) * 4 + 4) }]]) assert.throws(() => f.files.validate(input));
    const big = { name: 'big.txt', data: Buffer.alloc(MAX_FILE, 65).toString('base64') };
    assert.throws(() => f.files.validate([big, big, { name: 'extra.txt', data: 'YQ==' }]), /40 MB/);
    assert.equal(MAX_REQUEST, MAX_FILE * 2);
    const refs = await f.files.attach('work', f.files.validate([upload(), upload(), upload('../../archivo.png')]));
    assert.equal(refs[0].name, 'foto con ñ y acentós.png');
    assert.notEqual(refs[0].path, refs[1].path);
    assert.equal(refs[2].name, 'archivo.png');
    assert.deepEqual(await f.files.read(refs[0]), png);
    for (const path of ['../secret.png', 'C:/secret.png', '/secret.png', 'adjuntos/../secret.png', '.secret/file.png', 'node_modules/file.png', 'NODE_MODULES/file.png', 'Node_Modules/file.png']) await assert.rejects(f.files.safePath(path));
    const outside = join(f.dir, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.png'), png);
    await symlink(outside, join(f.files.root, 'escape'), 'junction');
    await assert.rejects(f.files.safePath('escape/secret.png'));
    await symlink(outside, join(f.files.root, 'adjuntos', 'escape'), 'junction');
    await assert.rejects(f.files.attach('escape', f.files.validate([upload()])));
    await rm(join(f.files.root, 'adjuntos'), { recursive: true });
    await symlink(outside, join(f.files.root, 'adjuntos'), 'junction');
    await assert.rejects(f.files.attach('must-not-exist', f.files.validate([upload()])));
    await assert.rejects(readFile(join(outside, 'must-not-exist')));
  } finally { await f.cleanup(); }
});

test('new and modified results exclude inputs, hidden directories and dependencies, persist per request and survive deletion', async () => {
  const f = await fixture();
  const engine = new FakeEngine();
  let delivered: EngineFile[] = [];
  engine.send = async (_id, _text, files?: EngineFile[]) => { delivered = files || []; };
  let app = new App(engine, join(f.dir, 'data'), () => {}, undefined, f.files);
  try {
    await writeFile(join(f.files.root, 'existing.png'), png);
    await app.start();
    await app.command({ type: 'send', text: 'Mirá https://example.test', attachments: [upload()] }, () => {});
    assert.equal(delivered.length, 1);
    assert.ok(delivered[0].path.includes('adjuntos'));
    const workId = app.snapshot().works[0].id;
    for (const dir of ['.hidden', 'node_modules', 'adjuntos/extra', 'salida']) {
      await mkdir(join(f.files.root, dir), { recursive: true }); await writeFile(join(f.files.root, dir, 'new.png'), png);
    }
    await writeFile(join(f.files.root, 'existing.png'), Buffer.concat([png, Buffer.from('changed')]));
    await writeFile(join(f.files.root, 'salida', 'viaje.pdf'), '%PDF-1.4');
    engine.emit({ type: 'finished', conversationId: 'conversation-1', status: 'completed' });
    await app.close();
    app = new App(new FakeEngine(), join(f.dir, 'data'), () => {}, undefined, f.files);
    await app.start();
    const message = app.snapshot().works[0].messages[0];
    assert.deepEqual(message.results?.map(f => f.name).sort(), ['existing.png', 'new.png', 'viaje.pdf']);
    assert.equal(message.attachments?.[0].name, 'foto con ñ y acentós.png');
    const result = message.results![0];
    await rm(join(f.files.root, result.path));
    await assert.rejects(f.files.read(result));
    assert.equal(app.file(result.id)?.id, result.id);
    await app.command({ type: 'send', workId, text: 'Otra' }, () => {});
    assert.equal(app.snapshot().works[0].messages[1].results, undefined);
  } finally { await app.close(); await f.cleanup(); }
});

test('HTTP files require session token, local host, allowed origin and registered real workspace path', async () => {
  const f = await fixture();
  const engine = new FakeEngine();
  const server = await serve(engine, join(f.dir, 'data'), 0, undefined, f.files.root, undefined, screenSecret);
  const base = `http://127.0.0.1:${server.port}`;
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', screenProtocols, { origin: 'http://127.0.0.1:5173' });
  ws.on('error', () => {});
  const messages: any[] = [];
  ws.on('message', data => messages.push(JSON.parse(String(data))));
  const until = async (check: () => boolean, timeoutMs = 15000) => { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { if (check()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error(`condition timed out after ${timeoutMs}ms`); };
  try {
    await until(() => !!messages[0]);
    ws.send(JSON.stringify({ type: 'send', text: 'foto', attachments: [upload()] }));
    await until(() => messages.some(m => m.state?.works[0]?.messages[0]?.attachments?.length));
    const ref = messages.find(m => m.state?.works[0]?.messages[0]?.attachments?.length).state.works[0].messages[0].attachments[0];
    const url = `${base}/files?id=${ref.id}`;
    const Origin = 'http://127.0.0.1:5173';
    assert.equal((await fetch(url, { headers: { Origin } })).status, 403);
    assert.equal((await fetch(url, { headers: { Origin, Authorization: `Bearer ${'0'.repeat(64)}` } })).status, 403);
    for (const secret of [screenSecret.slice(1), screenSecret.toUpperCase()]) {
      assert.equal((await fetch(url, { headers: { Origin, Authorization: `Bearer ${secret}` } })).status, 403);
      const healthy = await fetch(url, { headers: { ...screenHeaders, Origin } });
      assert.equal(healthy.status, 200);
      assert.deepEqual(Buffer.from(await healthy.arrayBuffer()), png);
    }
    assert.equal((await fetch(url + '&token=' + screenSecret, { headers: { Origin } })).status, 403);
    assert.equal((await fetch(url, { headers: { ...screenHeaders, Origin: 'https://evil.test' } })).status, 403);
    assert.equal(await new Promise<number | undefined>(resolve => get(url, { headers: { ...screenHeaders, Host: 'evil.test' } }, res => { res.resume(); resolve(res.statusCode); })), 403);
    for (const id of ['../outside.png', 'C:/outside.png', '/outside.png', 'missing']) assert.equal((await fetch(`${base}/files?id=${encodeURIComponent(id)}`, { headers: screenHeaders })).status, 404);
    const good = await fetch(url + '&download=1', { headers: { ...screenHeaders, Origin } });
    assert.equal(good.status, 200); assert.match(good.headers.get('content-disposition')!, /attachment.*%C3%B1/);
    assert.deepEqual(Buffer.from(await good.arrayBuffer()), png);
    assert.equal(good.headers.get('access-control-allow-origin'), null);

    const workId = messages.find(m => m.state?.works[0]?.id).state.works[0].id;
    const quote = 'cotización Natal.pdf';
    const quotePath = join(f.files.root, quote);
    const pdf = '%PDF-1.4\nBitácora';
    await writeFile(quotePath, pdf);
    await writeFile(join(f.dir, 'outside.pdf'), pdf);
    await symlink(f.dir, join(f.files.root, 'junction'), 'junction');
    const citedFile = (reference: string, work = workId) =>
      `${base}/files?${new URLSearchParams({ reference, work })}`;
    assert.equal((await fetch(citedFile(quote))).status, 403);
    assert.equal((await fetch(citedFile(quote, 'other-work'), { headers: screenHeaders })).status, 404);
    for (const path of [quote, quotePath, quotePath.replace(/\\/g, '/')]) {
      const head = await fetch(citedFile(path), { method: 'HEAD', headers: screenHeaders });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      assert.equal(head.headers.get('content-type'), 'application/pdf');
      assert.match(head.headers.get('content-disposition')!, /attachment.*cotizaci%C3%B3n%20Natal\.pdf/);
      const download = await fetch(citedFile(path), { headers: screenHeaders });
      assert.equal(download.status, 200);
      assert.equal(await download.text(), pdf);
    }
    for (const path of ['missing.pdf', '../outside.pdf', join(f.dir, 'outside.pdf'), 'junction/outside.pdf', 'junction', 'cotización Natal.pdf:stream', '//server/share/outside.pdf', '\\\\?\\C:\\Windows\\notepad.exe', '\\\\server\\share\\outside.pdf', 'C:archivo.pdf', 'NODE_MODULES/secret.pdf', 'Node_Modules\\secret.pdf', '..\\outside.pdf', 'Salida/..\\..\\outside.pdf']) {
      for (const method of ['HEAD', 'GET']) {
        const unavailable = await fetch(citedFile(path), { method, headers: screenHeaders });
        assert.equal(unavailable.status, 404, path);
        assert.equal(await unavailable.text(), '');
      }
    }
    await rm(quotePath);
    assert.equal((await fetch(citedFile(quote), { headers: screenHeaders })).status, 404);
    await rm(join(f.files.root, ref.path));
    assert.equal((await fetch(url, { headers: screenHeaders })).status, 404);
  } finally {
    const closed = ws.readyState === WebSocket.CLOSED ? Promise.resolve() : new Promise<void>(r => { ws.once('close', () => r()); ws.terminate(); });
    await closed;
    await server.close();
    await f.cleanup();
  }
});

test('openReference keeps mixed slashes inside the folder and rejects paths that leave it', async () => {
  const f = await fixture();
  try {
    const pdf = '%PDF-1.4\nBitácora';
    await mkdir(join(f.files.root, 'Salida'));
    const note = join(f.files.root, 'Salida', 'Nota.pdf');
    await writeFile(note, pdf);
    await mkdir(join(f.files.root, 'NODE_MODULES'));
    await writeFile(join(f.files.root, 'NODE_MODULES', 'secret.pdf'), pdf);
    for (const target of ['Salida\\Nota.pdf', 'Salida/Nota.pdf', 'salida\\nota.pdf', 'Salida/Notas\\..\\Nota.pdf']) {
      const opened = await f.files.openReference(target);
      assert.match(opened.name, /^nota\.pdf$/i, target);
      assert.equal((await opened.handle.readFile()).toString(), pdf);
      await opened.handle.close();
    }
    for (const target of [
      `\\\\?\\${note}`,
      '\\\\servidor\\recurso\\Nota.pdf',
      '//servidor/recurso/Nota.pdf',
      'C:archivo.pdf',
      'c:Nota.pdf',
      'NODE_MODULES/secret.pdf',
      'Node_Modules\\secret.pdf',
      'Salida\\..\\..\\outside.pdf',
      'Salida/../../outside.pdf',
    ]) await assert.rejects(() => f.files.openReference(target), target);
  } finally { await f.cleanup(); }
});

test('a visible link inside the folder cannot reach hidden files or dependencies', async () => {
  const f = await fixture();
  try {
    for (const hidden of ['.oculto', 'node_modules']) {
      await mkdir(join(f.files.root, hidden));
      await writeFile(join(f.files.root, hidden, 'secret.pdf'), '%PDF-1.4');
    }
    await symlink(join(f.files.root, '.oculto'), join(f.files.root, 'visible'), 'junction');
    await symlink(join(f.files.root, 'node_modules'), join(f.files.root, 'libs'), 'junction');
    for (const target of ['visible/secret.pdf', 'libs\\secret.pdf']) {
      await assert.rejects(() => f.files.openReference(target), target);
      await assert.rejects(() => f.files.safePath(target), target);
    }
  } finally { await f.cleanup(); }
});
