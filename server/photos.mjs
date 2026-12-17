import { dirname, join } from 'node:path';
import { openDatabase } from './db/schema.mjs';
import { createSessionRepository } from './db/session-repo.mjs';
import { createPhotoRepository } from './db/photo-repo.mjs';
import { createSettingsRepository } from './db/settings-repo.mjs';
import { createMailboxRepository } from './db/mailbox-repo.mjs';
import { createMailboxPushRepository } from './db/mailbox-push-repo.mjs';
import { createMailboxPushController } from './controllers/mailbox-push-controller.mjs';
import { createMailboxPush } from './services/mailbox-push.mjs';
import { createTravelRepository } from './db/travel-repo.mjs';
import { createCommentRepository } from './db/comment-repo.mjs';
import { createSessionController } from './controllers/session-controller.mjs';
import { json } from './http-utils.mjs';
import { createPhotoController } from './controllers/photo-controller.mjs';
import { createSettingsController } from './controllers/settings-controller.mjs';
import { createMailboxController } from './controllers/mailbox-controller.mjs';
import { createTravelController } from './controllers/travel-controller.mjs';
import { whatsappConfig } from './send-to-phone.mjs';
import { phoneDelivery } from './send-to-phone.mjs';
import { albumDownload } from './album-download.mjs';

export function photoApi(path, { https = false, cookiePath = '/', whatsapp, ...mapOptions } = {}) {
  let db;
  let sessionCtrl, photoCtrl, settingsCtrl, mailboxCtrl, mailboxPushCtrl, travelCtrl, sendToPhone;

  function connection() {
    if (db) return db;
    db = openDatabase(path);
    const mediaDir = join(dirname(path), 'media');

    const sessionRepo = createSessionRepository(db);
    const photoRepo = createPhotoRepository(db, mediaDir);
    const settingsRepo = createSettingsRepository(db);
    const mailboxRepo = createMailboxRepository(db);
    const mailboxPushRepo = createMailboxPushRepository(db);
    const travelRepo = createTravelRepository(db);
    const commentRepo = createCommentRepository(db);

    sessionCtrl = createSessionController(sessionRepo, { https, cookiePath });
    photoCtrl = createPhotoController(photoRepo, travelRepo, settingsRepo, commentRepo, json, mailboxRepo);
    settingsCtrl = createSettingsController(settingsRepo, json, {
      callNumber: whatsapp?.apiKey ? '' : '',
    });
    const mailboxPush = createMailboxPush(mailboxPushRepo);
    mailboxPushCtrl = createMailboxPushController(mailboxPushRepo, mailboxPush, json);
    mailboxCtrl = createMailboxController(mailboxRepo, json, mailboxPush.notify, commentRepo, settingsRepo);
    travelCtrl = createTravelController(travelRepo, json, mapOptions);

    sendToPhone = phoneDelivery(whatsapp ?? whatsappConfig({}));
    return db;
  }

  const mediaDir = join(dirname(path), 'media');

  return (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return next();

    connection();

    (async () => {
      if (url.pathname === '/api/session' || url.pathname.startsWith('/api/session/')) {
        return await sessionCtrl.handle(req, res, url.pathname);
      }

      const session = sessionCtrl.getSession(req);
      if (!session) return json(res, 401, { error: 'Sign in or pair this tablet first.' });

      if (url.pathname === '/api/send-to-phone') {
        return await sendToPhone(db, req, res, session, mediaDir);
      }
      if (url.pathname === '/api/album-download') {
        return await albumDownload(db, req, res, session, mediaDir);
      }
      if (url.pathname === '/api/travel' || url.pathname.startsWith('/api/admin/travel/')) {
        return await travelCtrl(req, res, url, session);
      }
      if (url.pathname === '/api/mailbox/push') {
        return await mailboxPushCtrl(req, res, session);
      }
      if (url.pathname === '/api/mailbox' || url.pathname.startsWith('/api/mailbox/') || (url.pathname === '/api/admin/mailbox' || url.pathname.startsWith('/api/admin/mailbox/uploads'))) {
        return await mailboxCtrl(req, res, url, session, join(mediaDir, 'mailbox'));
      }
      if (url.pathname === '/api/settings' || url.pathname === '/api/settings/profile-photo' || url.pathname.startsWith('/api/admin/settings') ||
          url.pathname.startsWith('/api/admin/members')) {
        return await settingsCtrl(req, res, url, session);
      }
      if (url.pathname.startsWith('/api/photos') || url.pathname.startsWith('/api/admin/photos') ||
          url.pathname.startsWith('/api/admin/albums') || url.pathname === '/api/admin/videos') {
        return await photoCtrl(req, res, url, session);
      }

      json(res, 404, { error: 'Page unavailable.' });
    })().catch(error => {
      console.error('Bookers request failed:', error);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong. Try again.' });
      else res.end();
    });
  };
}

