export function createMailboxRepository(db) {
  return {
    listForMember(memberId, { scope = 'all', since = '' } = {}) {
      const filter = scope === 'recent' ? ' AND (nr.read = 0 OR n.created >= ?)'
        : scope === 'memories' ? ' AND EXISTS (SELECT 1 FROM mailbox_attachments a WHERE a.note_id = n.id)' : '';
      const args = scope === 'recent' ? [memberId, since] : [memberId];
      const message = scope === 'memories' ? "'' AS message" : 'n.message';
      const notes = db.prepare(`
        SELECT n.id, n.sender, n.subject, ${message}, n.created, nr.read
        FROM mailbox_notes n JOIN note_recipients nr ON nr.note_id = n.id
        WHERE nr.member_id = ?${filter} ORDER BY n.id DESC
      `).all(...args);
      const attachments = db.prepare(`
        SELECT a.id, a.name, a.mime, a.note_id
        FROM mailbox_attachments a JOIN note_recipients nr ON nr.note_id = a.note_id
        JOIN mailbox_notes n ON n.id = a.note_id
        WHERE nr.member_id = ?${filter} ORDER BY a.id
      `).all(...args);
      const byNote = new Map();
      for (const { note_id, ...item } of attachments) {
        if (!byNote.has(note_id)) byNote.set(note_id, []);
        byNote.get(note_id).push(item);
      }
      return notes.map(note => ({
        ...note, read: Boolean(note.read), attachments: byNote.get(note.id) ?? [],
      }));
    },

    getAttachmentForMember(attachmentId, memberId) {
      return db.prepare(`
        SELECT a.mime, a.name, a.file_path, length(a.bytes) AS size
        FROM mailbox_attachments a JOIN note_recipients nr ON nr.note_id = a.note_id
        WHERE a.id = ? AND nr.member_id = ?
      `).get(attachmentId, memberId);
    },

    getAttachment(attachmentId) {
      return db.prepare('SELECT mime, name, file_path, length(bytes) AS size FROM mailbox_attachments WHERE id = ?')
        .get(attachmentId);
    },

    getAttachmentBlob(attachmentId, start, length) {
      return db.prepare('SELECT substr(bytes, ?, ?) AS bytes FROM mailbox_attachments WHERE id = ?')
        .get(start + 1, length, attachmentId)?.bytes;
    },

    markRead(noteId, memberId) {
      return db.prepare('UPDATE note_recipients SET read = 1 WHERE note_id = ? AND member_id = ?')
        .run(noteId, memberId).changes > 0;
    },

    insertNote({ sender, subject, message, recipientIds, files }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = db.prepare('INSERT INTO mailbox_notes (sender, subject, message, created) VALUES (?, ?, ?, ?)')
          .run(sender, subject, message, new Date().toISOString());
        const noteId = result.lastInsertRowid;
        const addRecipient = db.prepare('INSERT INTO note_recipients (note_id, member_id) VALUES (?, ?)');
        for (const memberId of recipientIds) addRecipient.run(noteId, memberId);
        if (files?.length) {
          const addAttachment = db.prepare(`
            INSERT INTO mailbox_attachments (note_id, name, mime, bytes, file_path) VALUES (?, ?, ?, X'', ?)
          `);
          for (const file of files) addAttachment.run(noteId, file.name, file.mime, file.path);
        }
        db.exec('COMMIT');
        return noteId;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    deleteNote(noteId) {
      return db.prepare('DELETE FROM mailbox_notes WHERE id = ?').run(noteId).changes > 0;
    },

    listForAdmin() {
      const notes = db.prepare('SELECT id, sender, subject, message, created FROM mailbox_notes ORDER BY id DESC').all();
      const attachments = db.prepare('SELECT id, name, mime, note_id FROM mailbox_attachments ORDER BY id').all();
      const recipients = db.prepare(`
        SELECT nr.note_id, fm.id AS member_id, fm.name
        FROM note_recipients nr JOIN family_members fm ON fm.id = nr.member_id
      `).all();
      const attByNote = new Map();
      for (const { note_id, ...a } of attachments) {
        if (!attByNote.has(note_id)) attByNote.set(note_id, []);
        attByNote.get(note_id).push(a);
      }
      const recByNote = new Map();
      for (const { note_id, ...r } of recipients) {
        if (!recByNote.has(note_id)) recByNote.set(note_id, []);
        recByNote.get(note_id).push(r);
      }
      return notes.flatMap(note =>
        (attByNote.get(note.id) ?? []).map(att => ({
          id: `mailbox:${att.id}`,
          caption: note.subject || 'Special message',
          sender: note.sender,
          album: 'Special Memories',
          location: '',
          created: note.created,
          kind: att.mime.startsWith('video/') ? 'video' : 'photo',
          has_thumb: 0,
          recipients: recByNote.get(note.id) ?? [],
        })),
      );
    },

    listMembers() {
      return db.prepare('SELECT id, name FROM family_members ORDER BY sort_order').all();
    },
  };
}

