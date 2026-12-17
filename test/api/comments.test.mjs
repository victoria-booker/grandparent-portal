import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairTablet, signInAdmin, startApp, uploadPhoto } from '../helpers/server.mjs';

test('comment alerts reach only profiles that can view the memory', async t => {
  const app = await startApp();
  t.after(() => app.stop());
  const admin = await signInAdmin(app);
  const recipient = await pairTablet(app, admin, 1);
  const other = await pairTablet(app, admin, 2);
  const { id } = await uploadPhoto(app, admin, { recipients: [1] });
  const thread = `/api/photos/${id}/comments`;
  const since = encodeURIComponent(new Date().toISOString());
  const request = (path, cookie, options = {}) => fetch(app.url + path, {
    ...options, headers: { cookie, ...options.headers },
  });
  const post = (cookie, body) => request(thread, cookie, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
    body: JSON.stringify({ body }),
  });
  assert.equal((await post(other, 'Private photo')).status, 404);
  assert.equal((await request(thread, other)).status, 404);
  assert.equal((await post(recipient, 'Love this!')).status, 201);
  const reply = await post(admin, 'We do too!');
  assert.equal(reply.status, 201);
  const { id: replyId } = await reply.json();
  const recent = `/api/photos/recent-comments?since=${since}`;
  const alerts = async (cookie, query) => {
    const response = await request(recent + query, cookie);
    assert.equal(response.status, 200);
    return (await response.json()).map(comment => comment.id);
  };
  assert.deepEqual(await alerts(recipient, ''), [replyId]);
  assert.deepEqual(await alerts(other, '&memberId=1'), []);
  assert.deepEqual(await alerts(admin, '&memberId=1'), [replyId]);
  assert.deepEqual(await alerts(recipient, `&afterId=${replyId}`), []);
});
