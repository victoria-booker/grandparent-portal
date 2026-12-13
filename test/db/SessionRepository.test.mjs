import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase, derive } from '../../server/db/schema.mjs';
import { createSessionRepository } from '../../server/db/SessionRepository.mjs';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-session-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  const repo = createSessionRepository(db);
  return { dir, db, repo };
}

describe('SessionRepository', () => {
  let ctx;
  before(() => { ctx = fresh(); });
  after(() => rmSync(ctx.dir, { recursive: true, force: true }));

  it('generates hex tokens', () => {
    const token = ctx.repo.generateToken();
    assert.equal(typeof token, 'string');
    assert.equal(token.length, 64);
  });

  it('creates and retrieves sessions', () => {
    const token = ctx.repo.generateToken();
    const hash = ctx.repo.hashFromToken(token);
    ctx.repo.create(hash, 'admin', 'Bobby');
    const session = ctx.repo.getByHash(hash);
    assert.equal(session.role, 'admin');
    assert.equal(session.subject, 'Bobby');
  });

  it('deletes sessions', () => {
    const token = ctx.repo.generateToken();
    const hash = ctx.repo.hashFromToken(token);
    ctx.repo.create(hash, 'admin', 'Test');
    ctx.repo.delete(hash);
    assert.equal(ctx.repo.getByHash(hash), undefined);
  });

  it('creates and redeems access codes', () => {
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, sort_order) VALUES ('Test Member', 1)").run();
    const member = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Test Member'").get();
    const code = ctx.repo.createCode('tablet', String(member.id), 60000);
    assert.equal(typeof code, 'string');
    const result = ctx.repo.redeemCode(code, 'tablet');
    assert.equal(result.subject, String(member.id));
    assert.equal(ctx.repo.redeemCode(code, 'tablet'), undefined);
  });

  it('reports paired tablets from family_members', () => {
    const tablets = ctx.repo.pairedTablets();
    assert.ok(Array.isArray(tablets));
    for (const t of tablets) {
      assert.equal(typeof t.id, 'number');
      assert.equal(typeof t.name, 'string');
      assert.equal(typeof t.paired, 'boolean');
    }
  });

  it('unpairs a tablet', () => {
    const members = ctx.repo.listMembers();
    const member = members[0];
    const token = ctx.repo.generateToken();
    const hash = ctx.repo.hashFromToken(token);
    ctx.repo.create(hash, 'tablet', String(member.id));
    let tablets = ctx.repo.pairedTablets();
    assert.ok(tablets.find(t => t.id === member.id)?.paired);
    ctx.repo.unpairTablet(member.id);
    tablets = ctx.repo.pairedTablets();
    assert.ok(!tablets.find(t => t.id === member.id)?.paired);
  });

  it('manages admin accounts with password_hash', () => {
    ctx.repo.createAdmin('TestAdmin', 'somesalt', 'hashvalue');
    assert.ok(ctx.repo.adminExists('TestAdmin'));
    const admin = ctx.repo.getAdmin('TestAdmin');
    assert.equal(admin.name, 'TestAdmin');
    assert.equal(admin.password_hash, 'hashvalue');
    assert.equal(admin.salt, 'somesalt');
  });

  it('looks up members by ID', () => {
    const members = ctx.repo.listMembers();
    assert.ok(members.length > 0);
    const found = ctx.repo.getMemberById(members[0].id);
    assert.equal(found.name, members[0].name);
  });
});
