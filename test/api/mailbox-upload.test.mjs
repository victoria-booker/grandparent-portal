import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { startApp, signInAdmin, pairTablet, fakeJpeg } from '../helpers/server.mjs';

const root = '/api/admin/mailbox/uploads';
const MB = 1024 * 1024;
const toolsAvailable = ['ffmpeg', 'ffprobe'].every(binary => {
  try { execFileSync(binary, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
});
const request = (app, cookie, path, body = {}) => fetch(app.url + path, {
  method: 'POST', headers: { cookie, 'x-bookers-action': '1', 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const chunk = (app, cookie, id, index, offset, bytes) => fetch(app.url + root + '/' + id + '/chunk?index=' + index + '&offset=' + offset, {
  method: 'POST', headers: { cookie, 'x-bookers-action': '1', 'content-type': 'application/octet-stream' }, body: bytes,
});
async function create(app, cookie, files) {
  const result = await request(app, cookie, root, { files });
  assert.equal(result.status, 201, await result.clone().text());
  return result.json();
}
async function upload(app, cookie, job, index, bytes) {
  for (let offset = 0; offset < bytes.length; offset += job.chunkSize) {
    const r = await chunk(app, cookie, job.id, index, offset, bytes.subarray(offset, offset + job.chunkSize));
    assert.equal(r.status, 200, await r.clone().text());
  }
}
async function prepare(app, cookie, job) {
  const r = await request(app, cookie, root + '/' + job.id + '/prepare');
  assert.equal(r.status, 202);
  for (let i = 0; i < 200; i++) {
    const state = await (await request(app, cookie, root + '/' + job.id + '/status')).json();
    if (state.state !== 'processing') return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('Preparation timed out');
}
async function send(app, cookie, job) {
  return request(app, cookie, '/api/admin/mailbox', { sender: 'Z', audience: 'both', subject: 'Christmas fun', message: '', uploadId: job.id });
}
async function inbox(app, cookie) {
  return (await fetch(app.url + '/api/mailbox?memberId=1', { headers: { cookie } })).json();
}

test('staged attachments enforce access, chunk sequence and completion; only published messages are visible', async t => {
  const app = await startApp(); t.after(() => app.stop());
  const admin = await signInAdmin(app);
  const tablet = await pairTablet(app, admin, 1);
  const bytes = fakeJpeg(3 * MB);
  assert.equal((await request(app, tablet, root, { files: [{ name: 'a.jpg', size: 100 }] })).status, 403);
  assert.equal((await request(app, admin, root, { files: [{ name: 'too-large.mov', size: 1024 * MB + 1 }] })).status, 413);
  const job = await create(app, admin, [{ name: 'memory.jpg', size: bytes.length }]);
  assert.equal((await chunk(app, tablet, job.id, 0, 0, bytes.subarray(0, job.chunkSize))).status, 403);
  assert.equal((await chunk(app, admin, job.id, 0, 1, bytes.subarray(0, job.chunkSize))).status, 409);
  assert.equal((await request(app, admin, root + '/' + job.id + '/prepare')).status, 400);
  await upload(app, admin, job, 0, bytes);
  assert.equal((await prepare(app, admin, job)).state, 'ready');
  assert.equal((await inbox(app, tablet)).length, 0);
  assert.equal((await send(app, admin, job)).status, 201);
  const notes = await inbox(app, tablet);
  assert.equal(notes.length, 1);
  const r = await fetch(app.url + '/api/mailbox/attachments/' + notes[0].attachments[0].id + '?memberId=1', { headers: { cookie: tablet } });
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
  assert.equal((await send(app, admin, job)).status, 400);
  const cancelled = await create(app, admin, [{ name: 'cancel.jpg', size: bytes.length }]);
  assert.equal((await request(app, admin, root + '/' + cancelled.id + '/cancel')).status, 200);
  assert.equal((await request(app, admin, root + '/' + cancelled.id + '/status')).status, 404);
});

test('oversized MOV is converted to an H.264/AAC MP4 before delivery', { skip: !toolsAvailable }, async t => {
  const app = await startApp(); t.after(() => app.stop());
  const admin = await signInAdmin(app);
  const tablet = await pairTablet(app, admin, 1);
  const source = join(app.dir, 'source.mov');
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:v', 'libx264', '-threads', '2', '-c:a', 'aac', source]);
  // Pad a valid MOV to exercise the size-triggered conversion without a huge video fixture.
  await truncate(source, 151 * MB);
  const bytes = await readFile(source);
  const job = await create(app, admin, [{ name: 'christmas.mov', size: bytes.length }]);
  await upload(app, admin, job, 0, bytes);
  const status = await prepare(app, admin, job);
  assert.equal(status.state, 'ready', JSON.stringify(status));
  assert.equal((await send(app, admin, job)).status, 201);
  const note = (await inbox(app, tablet))[0];
  assert.equal(note.attachments[0].mime, 'video/mp4');
  assert.equal(note.attachments[0].name, 'christmas.mp4');
  const response = await fetch(app.url + '/api/mailbox/attachments/' + note.attachments[0].id + '?memberId=1', { headers: { cookie: tablet } });
  assert(Number(response.headers.get('content-length')) < 150 * MB);
  const result = Buffer.from(await response.arrayBuffer());
  assert.equal(result.toString('ascii', 4, 8), 'ftyp');
});
