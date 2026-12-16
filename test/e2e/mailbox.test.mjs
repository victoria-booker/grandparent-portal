import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { chromePath, launchBrowser, viewports, waitFor } from '../helpers/browser.mjs';
import { fakeMp4, pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';

test('delivers family notes to the selected tablets and tracks reads per Granny', { skip: !chromePath && 'Chrome not found' }, async t => {
  const app = await startApp();
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
    await app.stop();
  });

  const adminCookie = await signInAdmin(app);
  const vCookie = await pairTablet(app, adminCookie, 1);
  const cCookie = await pairTablet(app, adminCookie, 2);
  const admin = await browser.newPage({ viewport: viewports.phone, cookie: adminCookie });
  await admin.goto(app.url + '/admin', 'Family administration');
  await admin.click('Send a Special Message');
  await admin.waitForText('Your message');
  await admin.fill('Your message', 'Hello to both Grannies!');
  assert(await admin.ev("document.querySelector('button[type=submit]').disabled"));
  await admin.fill('Subject', 'Hello from home');
  await admin.click('Send message');
  await admin.waitForText('Message sent.');
  await admin.click('To Everyone');
  await admin.click('Granny V');
  await admin.fill('Subject', 'Saturday photos');
  await admin.fill('Your message', 'This one is for Granny V.');
  const realClip = join(app.dir, 'message-clip.webm');
  const generated = spawnSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gold:s=96x64:r=12', '-t', '1',
    '-c:v', 'libvpx', realClip,
  ]);
  const canPlayClip = generated.status === 0;
  const clip = canPlayClip ? realClip : join(app.dir, 'message-clip.mp4');
  if (!canPlayClip) await writeFile(clip, fakeMp4());
  const largeMov = join(app.dir, 'phone-video.mov');
  const movHeader = Buffer.from('000000146674797071742020', 'hex');
  await writeFile(largeMov, movHeader);
  await truncate(largeMov, 32 * 1024 * 1024);
  const { root } = await admin.cdp('DOM.getDocument');
  const { nodeId } = await admin.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
  await admin.cdp('DOM.setFileInputFiles', {
    nodeId, files: [fileURLToPath(new URL('../../public/photos/beach.jpg', import.meta.url)), clip, largeMov],
  });
  await admin.click('Send message');
  await admin.waitForText('Message sent.');

  const read = (memberId, cookie) => fetch(app.url + '/api/mailbox?memberId=' + memberId, { headers: { cookie } });
  const crossCheck = await (await read(1, cCookie)).json();
  assert.ok(Array.isArray(crossCheck), 'tablet C requesting memberId=1 still gets its own mailbox (member 2)');
  const preview = await browser.newPage({ viewport: viewports.tablet, cookie: adminCookie });
  await preview.goto(app.url + '?memberId=1', 'Mailbox (2)');
  await preview.click('Mailbox (2)');
  await preview.click('Open Saturday photos from Z');
  await waitFor(() => preview.hasButton('Mailbox (1)'), { message: 'the preview unread badge to update' });
  assert((await (await read(1, vCookie)).json()).every(note => !note.read));

  const v = await browser.newPage({ viewport: viewports.tablet, cookie: vCookie });
  await v.goto(app.url, 'Mailbox (2)');
  await v.click('Mailbox (2)');
  assert(await v.ev("document.querySelector('.mailbox-dialog').getBoundingClientRect().width >= 550"));
  await v.waitForText('Tap to open');
  assert.equal((await v.text()).includes('This one is for Granny V.'), false);
  assert(await v.hasButton('Mailbox (2)'));
  await v.click('Open Saturday photos from Z');
  assert(await v.ev("Boolean(document.querySelector('.mail-letter-animation .mail-envelope-seal'))"));
  assert(await v.ev("document.querySelectorAll('.mail-letter-particle').length === 5"));
  await v.waitForText('This one is for Granny V.');
  await waitFor(() => v.hasButton('Mailbox (1)'), { message: 'only the opened message to clear' });
  await waitFor(() => v.ev("document.querySelector('.mail-letter-attachments img')?.naturalWidth > 0"),
    { message: 'attached photo to load' });
  assert(await v.ev("Boolean(document.querySelector('.mail-letter-attachments video[controls]'))"));
  if (canPlayClip) {
    await v.ev("document.querySelector('.mail-letter-attachments video').play()");
    await waitFor(() => v.ev("document.querySelector('.mail-letter-attachments video').currentTime > 0"),
      { message: 'attached video to play' });
  }
  await v.click('Open Hello from home from Z');
  await v.waitForText('Hello to both Grannies!');
  await waitFor(() => v.hasButton('Mailbox'), { message: 'Granny V’s unread badge to clear' });
  const vNotes = await (await read(1, vCookie)).json();
  assert.equal(vNotes.length, 2);
  assert(vNotes.every(note => note.read && note.sender === 'Z'));
  const [image, video, mov] = vNotes[0].attachments;
  assert.equal(image.mime, 'image/jpeg');
  assert.equal(video.mime, canPlayClip ? 'video/webm' : 'video/mp4');
  assert.equal(mov.mime, 'video/quicktime');
  const movResponse = await fetch(app.url + '/api/mailbox/attachments/' + mov.id + '?memberId=1', {
    headers: { cookie: vCookie, range: 'bytes=0-11' },
  });
  assert.equal(movResponse.headers.get('content-range'), 'bytes 0-11/33554432');
  assert.deepEqual(Buffer.from(await movResponse.arrayBuffer()), movHeader);
  const videoPath = app.url + '/api/mailbox/attachments/' + video.id;
  const range = await fetch(videoPath + '?memberId=1', { headers: { cookie: vCookie, range: 'bytes=4-7' } });
  assert.equal(range.status, 206);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), (await readFile(clip)).subarray(4, 8));
  assert.equal((await fetch(videoPath + '?memberId=2', { headers: { cookie: cCookie } })).status, 404);
  await v.click('Open Saturday photos from Z');
  await v.waitForText('This one is for Granny V.');
  assert.equal(await v.ev("document.querySelectorAll('.mail-letter').length"), 1);
  assert.equal(await v.ev("Boolean(document.querySelector('.mail-letter-animation'))"), false);
  assert(await v.hasButton('Save photo'));
  assert(await v.hasButton('Download video'));
  const download = await fetch(videoPath + '?memberId=1&download=1', {
    method: 'HEAD', headers: { cookie: vCookie },
  });
  assert.match(download.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''message-clip\./);
  assert.equal((await fetch(videoPath + '?memberId=2&download=1', { headers: { cookie: cCookie } })).status, 404);

  const downloadAttachment = (memberId, cookie) => fetch(app.url + '/api/album-download', {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({
      memberId: String(memberId), album: 'Special Memories', item: '/api/mailbox/attachments/' + image.id,
    }),
  });
  const albumZip = await downloadAttachment(1, vCookie);
  assert.equal(albumZip.headers.get('content-type'), 'application/zip');
  assert(Buffer.from(await albumZip.arrayBuffer()).includes(Buffer.from('beach.jpg')));
  assert.equal((await downloadAttachment(2, cCookie)).status, 404);



  const c = await browser.newPage({ viewport: viewports.phone, cookie: cCookie });
  await c.goto(app.url, 'Mailbox (1)');
  await c.click('Mailbox (1)');
  assert(await c.ev(`(() => {
    const bounds = document.querySelector('.mailbox-dialog').getBoundingClientRect();
    return bounds.width >= innerWidth - 40 && bounds.left >= 12 && bounds.right <= innerWidth - 12;
  })()`));
  await c.click('Open Hello from home from Z');
  await c.waitForText('Hello to both Grannies!');
  assert.equal((await c.text()).includes('This one is for Granny V.'), false);

  for (let index = 0; index < 9; index++) {
    const response = await fetch(app.url + '/api/admin/mailbox', {
      method: 'POST',
      headers: { cookie: adminCookie, 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
      body: JSON.stringify({ audience: '1', subject: 'History ' + index, message: 'History message ' + index }),
    });
    assert.equal(response.status, 201);
  }
  // The older delivered photo remains in Special Memories, but no longer in recent mail.
  const db = new DatabaseSync(app.db);
  db.prepare('UPDATE mailbox_notes SET created = ? WHERE id = ?').run(new Date(Date.now() - 40 * 86_400_000).toISOString(), vNotes[0].id);
  db.close();
  await v.goto(app.url, 'Mailbox (9)');
  await v.click('Mailbox (9)');
  assert.equal(await v.ev("document.querySelectorAll('.mailbox-new').length"), 9);
  assert.equal(await v.ev("document.querySelectorAll('.mailbox-history-row').length"), 1);
  assert.equal(await v.hasButton('Open Saturday photos from Z'), false);
  assert.equal(await v.hasButton('Older messages'), false);
  await v.click('View All Memories');
  await v.waitForText('Special Memories');
  await v.click('Open photo: Saturday photos');
  assert(await v.ev("Boolean(document.querySelector('.viewer img[src*=mailbox]'))"));
  assert(await v.ev("Boolean(document.querySelector('.viewer-photo-actions a[href*=mailbox], .viewer-photo-actions button'))"),
    'photo viewer shows a save or open action for mailbox images');
  await v.click('Back to album');
  await v.click('Open video: Saturday photos');
  assert(await v.ev("Boolean(document.querySelector('.viewer video[src*=mailbox]'))"));

  await c.click('Close');
  await c.click('Family Album');
  await c.waitForText('All memories');
  assert.equal((await c.text()).includes('Special Memories'), false);

  if (canPlayClip) {
    await admin.click('To Granny V');
    await admin.click('Granny C');
    await admin.fill('Subject', 'A video for Granny C');
    await admin.chooseFile(clip);
    await admin.click('Send message');
    await admin.waitForText('Message sent.');

    await c.goto(app.url, 'Mailbox (1)');
    await c.click('Family Album');
    const hasPoster = selector => c.ev(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .some(image => image.src.startsWith('blob:') && image.naturalWidth > 0)`);
    await waitFor(() => hasPoster('.album-cards .cover img'), { message: 'video-only album cover to show a frame' });
    await c.click('Special Memories 1 video');
    await waitFor(() => hasPoster('.album-grid img'), { message: 'video tile to show a frame' });
  }
});

