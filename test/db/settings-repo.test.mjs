import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/db/schema.mjs';
import { createSettingsRepository } from '../../server/db/settings-repo.mjs';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-settings-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  const repo = createSettingsRepository(db);
  return { dir, db, repo };
}

describe('SettingsRepository', () => {
  let ctx;
  before(() => { ctx = fresh(); });
  after(() => rmSync(ctx.dir, { recursive: true, force: true }));

  describe('family settings', () => {
    it('returns default family settings', () => {
      const settings = ctx.repo.getFamilySettings();
      assert.equal(settings.timezone, 'America/Chicago');
      assert.equal(settings.family_name, 'Bookers');
      assert.equal(settings.whatsapp, '');
    });

    it('updates family settings partially', () => {
      const updated = ctx.repo.updateFamilySettings({ whatsapp: '+15551234567' });
      assert.equal(updated.whatsapp, '+15551234567');
      assert.equal(updated.timezone, 'America/Chicago');
    });

    it('sanitizes WhatsApp numbers', () => {
      const updated = ctx.repo.updateFamilySettings({ whatsapp: '+1 (555) 123-4567' });
      assert.equal(updated.whatsapp, '+15551234567');
    });
  });

  describe('family members', () => {
    it('lists members', () => {
      ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, theme_id, sort_order) VALUES ('Granny V', '', (SELECT id FROM themes WHERE name = 'Blue'), 1)").run();
      ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, theme_id, sort_order) VALUES ('Granny C', '', (SELECT id FROM themes WHERE name = 'Purple'), 2)").run();
      const members = ctx.repo.listMembers();
      assert.ok(members.length >= 2);
      assert.ok(members.some(m => m.name === 'Granny V'));
      assert.ok(members.some(m => m.name === 'Granny C'));
    });

    it('adds a new member', () => {
      const member = ctx.repo.addMember('Aunt Pat', 'Auntie', null);
      assert.equal(member.name, 'Aunt Pat');
      assert.equal(member.display_name, 'Auntie');
      assert.ok(member.sort_order > 0);
    });

    it('creates frame_settings for new member', () => {
      const member = ctx.repo.addMember('Uncle Bob');
      const frame = ctx.repo.getFrameSettings(member.id);
      assert.ok(frame);
      assert.equal(frame.activate_after, 300);
    });

    it('updates a member', () => {
      const members = ctx.repo.listMembers();
      const member = members.find(m => m.name === 'Aunt Pat');
      const updated = ctx.repo.updateMember(member.id, { displayName: 'Pat' });
      assert.equal(updated.display_name, 'Pat');
    });

    it('removes a member', () => {
      const member = ctx.repo.addMember('Temp');
      assert.ok(ctx.repo.removeMember(member.id));
      assert.equal(ctx.repo.getMember(member.id), undefined);
    });

    it('gets a member with theme info', () => {
      const v = ctx.repo.listMembers().find(m => m.name === 'Granny V');
      assert.ok(v, 'Granny V should exist');
      assert.equal(v.theme_name, 'Blue');
      assert.ok(v.primary_color);
    });
  });

  describe('themes', () => {
    it('lists 6 default themes', () => {
      const themes = ctx.repo.listThemes();
      assert.equal(themes.length, 6);
      assert.ok(themes.some(t => t.name === 'Blue'));
      assert.ok(themes.some(t => t.name === 'Red'));
    });
  });

  describe('frame settings', () => {
    it('updates frame settings for a member', () => {
      const members = ctx.repo.listMembers();
      const member = members[0];
      const updated = ctx.repo.updateFrameSettings(member.id, {
        ...ctx.repo.getFrameSettings(member.id), activate_after: 60, time_per_photo: 12,
      });
      assert.equal(updated.activate_after, 60);
      assert.equal(updated.time_per_photo, 12);
      assert.equal(updated.photo_source, 'all');
    });
  });

  describe('tablet settings bundle', () => {
    it('returns combined settings for a tablet', () => {
      const v = ctx.repo.listMembers().find(m => m.name === 'Granny V');
      assert.ok(v, 'Granny V should exist for bundle test');
      ctx.repo.getFrameSettings(v.id);
      const bundle = ctx.repo.getSettingsForTablet(v.id);
      assert.equal(typeof bundle.displayName, 'string');
      assert.ok(bundle.theme, 'Granny V should have a theme');
      assert.ok(bundle.frame, 'Granny V should have frame settings');
    });
  });
});
