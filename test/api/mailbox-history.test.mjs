import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startApp, signInAdmin, pairTablet } from '../helpers/server.mjs';

test('recent mailbox keeps all unread notes, and the media archive keeps old attachments without full message bodies', async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const admin = await signInAdmin(app);
  const granny = await pairTablet(app, admin, 1);
  const other = await pairTablet(app, admin, 2);
  const db = new DatabaseSync(app.db);
  const create = (subject, days, read, member, attachment) => {
    const id = db.prepare('INSERT INTO mailbox_notes (sender, subject, message, created) VALUES (?, ?, ?, ?)')
      .run('Z', subject, 'A private note', new Date(Date.now() - days * 86_400_000).toISOString()).lastInsertRowid;
    db.prepare('INSERT INTO note_recipients (note_id, member_id, read) VALUES (?, ?, ?)').run(id, member, read);
    if (attachment) db.prepare('INSERT INTO mailbox_attachments (note_id, name, mime, bytes) VALUES (?, ?, ?, ?)')
      .run(id, 'memory.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff]));
    return Number(id);
  };
  const old = create('Old opened', 45, 1, 1, true);
  const unread = create('Old unread', 90, 0, 1, true);
  const recent = create('Recent opened', 5, 1, 1, false);
  create('Another granny', 2, 0, 2, true);
  db.close();
  const get = async (cookie, scope) => {
    const response = await fetch(app.url + '/api/mailbox?memberId=1&scope=' + scope, { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const inbox = await get(granny, 'recent');
  assert.deepEqual(inbox.map(n => n.id), [recent, unread]);
  assert(inbox.every(n => n.message === 'A private note'));
  const archive = await get(granny, 'memories');
  assert.deepEqual(archive.map(n => n.id), [unread, old]);
  assert(archive.every(n => n.message === '' && n.attachments.length === 1));
  assert.equal((await get(other, 'recent'))[0].subject, 'Another granny');
  assert.equal((await get(granny, 'all')).length, 3);
  const response = await fetch(app.url + '/api/mailbox/read', {
    method: 'POST', headers: { cookie: granny, 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
    body: JSON.stringify({ id: unread }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await get(granny, 'recent')).map(n => n.id), [recent]);
  assert.deepEqual((await get(granny, 'memories')).map(n => n.id), [unread, old]);
});
