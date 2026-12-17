export function createCommentRepository(db) {
  return {
    listForPhoto(photoId) {
      return db.prepare(
        `SELECT id, author_name, author_role, body, created
         FROM photo_comments WHERE photo_id = ? ORDER BY created ASC`
      ).all(photoId);
    },

    add(photoId, authorName, authorRole, body) {
      const created = new Date().toISOString();
      const result = db.prepare(
        `INSERT INTO photo_comments (photo_id, author_name, author_role, body, created)
         VALUES (?, ?, ?, ?, ?)`
      ).run(photoId, authorName, authorRole, body, created);
      return { id: Number(result.lastInsertRowid), author_name: authorName, author_role: authorRole, body, created };
    },

    remove(commentId) {
      return db.prepare('DELETE FROM photo_comments WHERE id = ?').run(commentId).changes > 0;
    },

    countByPhoto(photoIds) {
      if (!photoIds.length) return {};
      const counts = {};
      for (const id of photoIds) {
        const row = db.prepare('SELECT COUNT(*) AS count FROM photo_comments WHERE photo_id = ?').get(id);
        counts[id] = row.count;
      }
      return counts;
    },

    recentForMember(memberId, since, afterId) {
      return db.prepare(
        `SELECT c.id, c.photo_id, c.author_name, c.body, c.created
         FROM photo_comments c
         WHERE c.author_role = 'admin' AND c.created >= ? AND c.id > ?
           AND (EXISTS (
             SELECT 1 FROM photo_recipients pr WHERE pr.photo_id = c.photo_id AND pr.member_id = ?
           ) OR EXISTS (
             SELECT 1 FROM mailbox_attachments a JOIN note_recipients nr ON nr.note_id = a.note_id
             WHERE c.photo_id = 'mailbox:' || a.id AND nr.member_id = ?
           ))
         ORDER BY c.id LIMIT 20`
      ).all(since, afterId, memberId, memberId);
    },
  };
}
