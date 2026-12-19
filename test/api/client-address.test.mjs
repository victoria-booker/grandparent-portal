// PR-M-03: sign-in throttling must tell visitors apart behind the Cloudflare/Coolify proxy,
// without letting a directly connected client choose its own identity.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { clientAddress, clientIpHeader } from '../../server/client-address.mjs';
import { startApp } from '../helpers/server.mjs';

const request = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

describe('client address', () => {
  it('uses the configured header only from a proxy on the same host or private network', () => {
    for (const proxy of ['127.0.0.1', '::ffff:10.0.1.5', '172.18.0.3', '192.168.1.2', '::1', 'fd00::7']) {
      assert.equal(clientAddress(request(proxy, { 'cf-connecting-ip': '203.0.113.9' }), 'cf-connecting-ip'), '203.0.113.9', proxy);
    }
  });

  it('ignores the header from public peers, so direct clients cannot pick their identity', () => {
    for (const peer of ['198.51.100.4', '172.32.0.1', '2001:db8::1']) {
      assert.equal(clientAddress(request(peer, { 'cf-connecting-ip': '203.0.113.9' }), 'cf-connecting-ip'), peer);
    }
  });

  it('ignores the header when unconfigured, missing or not an IP address', () => {
    assert.equal(clientAddress(request('10.0.0.2', { 'cf-connecting-ip': '203.0.113.9' })), '10.0.0.2');
    assert.equal(clientAddress(request('10.0.0.2'), 'cf-connecting-ip'), '10.0.0.2');
    assert.equal(clientAddress(request('10.0.0.2', { 'cf-connecting-ip': 'evil, 1.2.3.4' }), 'cf-connecting-ip'), '10.0.0.2');
  });

  it('validates the configured header name', () => {
    assert.equal(clientIpHeader({}), '');
    assert.equal(clientIpHeader({ BOOKERS_CLIENT_IP_HEADER: ' CF-Connecting-IP ' }), 'cf-connecting-ip');
    assert.throws(() => clientIpHeader({ BOOKERS_CLIENT_IP_HEADER: 'x: y' }), /BOOKERS_CLIENT_IP_HEADER/);
  });
});

const signIn = (app, ip) => fetch(app.url + '/api/session/sign-in', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-bookers-action': '1', ...(ip ? { 'cf-connecting-ip': ip } : {}) },
  body: JSON.stringify({ name: 'Victoria', password: 'not the right password' }),
});

describe('sign-in throttling behind the proxy', () => {
  let app;
  // The test talks to the server from 127.0.0.1, standing in for Coolify's proxy.
  before(async () => { app = await startApp({ env: { BOOKERS_CLIENT_IP_HEADER: 'cf-connecting-ip' } }); });
  after(() => app.stop());

  it("limits one visitor without locking out the others", async () => {
    for (let i = 0; i < 12; i++) assert.equal((await signIn(app, '203.0.113.1')).status, 401);
    assert.equal((await signIn(app, '203.0.113.1')).status, 429, 'the repeating visitor is limited');
    assert.equal((await signIn(app, '203.0.113.2')).status, 401, 'another visitor can still try to sign in');
  });
});

describe('sign-in throttling without the proxy header configured', () => {
  let app;
  before(async () => { app = await startApp(); });
  after(() => app.stop());

  it('keeps counting by connection address and ignores the header', async () => {
    for (let i = 0; i < 12; i++) assert.equal((await signIn(app, `203.0.113.${i + 10}`)).status, 401);
    assert.equal((await signIn(app, '203.0.113.99')).status, 429);
  });
});
