import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/db/schema.mjs';
import { createMailboxRepository } from '../../server/db/MailboxRepository.mjs';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-mailbox-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  const repo = createMailboxRepository(db);
  return { dir, db, repo };
}

describe('MailboxRepository', () => {
  let ctx, memberV, memberC;
  before(() => {
    ctx = fresh();
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, sort_order) VALUES ('Granny V', '', 1)").run();
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, sort_order) VALUES ('Granny C', '', 2)").run();
    memberV = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    memberC = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();
  });
  after(() => rmSync(ctx.dir, { recursive: true, force: true }));

  it('inserts a note to both recipients', () => {
    const noteId = ctx.repo.insertNote({
      sender: 'Bobby', subject: 'Hello!', message: 'Test message',
      recipientIds: [memberV.id, memberC.id], files: [],
    });
    assert.ok(noteId > 0);
  });

  it('lists notes for a member via junction table', () => {
    const notes = ctx.repo.listForMember(memberV.id);
    assert.ok(notes.length >= 1);
    assert.equal(notes[0].subject, 'Hello!');
    assert.equal(notes[0].read, false);
  });

  it('marks a note as read for one member', () => {
    const notes = ctx.repo.listForMember(memberV.id);
    const marked = ctx.repo.markRead(notes[0].id, memberV.id);
    assert.ok(marked);
    const updated = ctx.repo.listForMember(memberV.id);
    assert.equal(updated[0].read, true);
    const otherNotes = ctx.repo.listForMember(memberC.id);
    assert.equal(otherNotes[0].read, false);
  });

  it('inserts a note to only one recipient', () => {
    const noteId = ctx.repo.insertNote({
      sender: 'Bobby', subject: 'Private', message: 'Just for V',
      recipientIds: [memberV.id], files: [],
    });
    const vNotes = ctx.repo.listForMember(memberV.id);
    assert.ok(vNotes.some(n => n.id === noteId));
    const cNotes = ctx.repo.listForMember(memberC.id);
    assert.ok(!cNotes.some(n => n.id === noteId));
  });

  it('inserts a note with file attachments', () => {
    const noteId = ctx.repo.insertNote({
      sender: 'Bobby', subject: 'Photos', message: '',
      recipientIds: [memberV.id],
      files: [{ name: 'pic.jpg', mime: 'image/jpeg', path: 'msg-123/0' }],
    });
    const notes = ctx.repo.listForMember(memberV.id);
    const note = notes.find(n => n.id === noteId);
    assert.ok(note.attachments.length >= 1);
    assert.equal(note.attachments[0].name, 'pic.jpg');
  });

  it('gets attachment metadata for authorized member', () => {
    const notes = ctx.repo.listForMember(memberV.id);
    const withAttachments = notes.find(n => n.attachments.length > 0);
    assert.ok(withAttachments);
    const att = ctx.repo.getAttachmentForMember(withAttachments.attachments[0].id, memberV.id);
    assert.ok(att);
    assert.equal(att.mime, 'image/jpeg');
  });

  it('denies attachment for non-recipient', () => {
    const notes = ctx.repo.listForMember(memberV.id);
    const privateNote = notes.find(n => n.subject === 'Photos');
    assert.ok(privateNote);
    const att = ctx.repo.getAttachmentForMember(privateNote.attachments[0].id, memberC.id);
    assert.equal(att, undefined);
  });

  it('deletes a note', () => {
    const noteId = ctx.repo.insertNote({
      sender: 'Bobby', subject: 'Delete me', message: 'Gone',
      recipientIds: [memberV.id], files: [],
    });
    assert.ok(ctx.repo.deleteNote(noteId));
    const notes = ctx.repo.listForMember(memberV.id);
    assert.ok(!notes.some(n => n.id === noteId));
  });

  it('lists members', () => {
    const members = ctx.repo.listMembers();
    assert.ok(members.length >= 2);
  });
});
