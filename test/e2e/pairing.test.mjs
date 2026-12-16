import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromePath, launchBrowser, viewports, waitFor } from '../helpers/browser.mjs';
import { PASSWORD, startApp } from '../helpers/server.mjs';

describe('pairing a tablet from the admin page', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, browser, admin, tablet;
  before(async () => {
    app = await startApp();
    browser = await launchBrowser();
    admin = await browser.newPage({ viewport: viewports.phone });
    tablet = await browser.newPage({ viewport: viewports.tablet });
  });
  after(async () => {
    await browser?.close();
    await app?.stop();
  });

  const pairCode = async () => {
    const code = await waitFor(() => admin.ev(`document.querySelector('dialog[open] .pair-code-value')?.innerText.trim() || null`), { message: 'a pairing code' });
    await admin.click('Done');
    return code;
  };
  const pairTabletWith = async code => {
    await tablet.fill('Tablet pairing code', code);
    await tablet.click('Pair tablet');
    await tablet.waitForText('Life by the Bookers');
  };

  const openMemberDevices = async (name) => {
    await admin.click(name);
    await admin.click('Devices');
  };

  it('lets an admin create an account from the setup code', async () => {
    await admin.goto(`${app.url}/admin`, 'Admin sign-in');
    await admin.click('I have a setup code');
    await admin.fill('Setup code', app.setupCode);
    await admin.fill('Create a password', PASSWORD);
    await admin.click('Create account');
    await admin.click('Family Profiles');
    await admin.waitForText('Granny V');
    assert.ok((await admin.text()).includes('Granny C'));
  });

  it('shows an unpaired tablet the pairing screen, and a code opens the dashboard', async () => {
    await openMemberDevices('Granny V');
    await admin.click('Pair a device');
    const code = await pairCode();
    await tablet.goto(`${app.url}/`, 'Pair this tablet');
    assert.ok(!(await tablet.text()).includes('Life by the Bookers'), 'no dashboard before pairing');
    await pairTabletWith(code);
  });

  it('shows the paired device and offers Unpair', async () => {
    await admin.returnToTab();
    await admin.waitForText('Unpair');
    assert.ok(await admin.hasButton('Unpair'));
  });

  it('does nothing when unpairing is cancelled', async () => {
    admin.dialogAnswer = { accept: false, promptText: '' };
    await admin.click('Unpair');
    assert.ok(await admin.hasButton('Unpair'));
    admin.dialogAnswer = { accept: true, promptText: '' };
  });

  it('removes the device after unpairing', async () => {
    await admin.click('Unpair');
    await admin.waitForText('Pair a device');
  });

  it('sends an unpaired tablet to a re-pair screen with no dashboard or location', async () => {
    await tablet.returnToTab();
    await tablet.waitForText('Re-pair this tablet');
    const text = await tablet.text();
    assert.match(text, /no longer paired/);
    assert.ok(!text.includes('Life by the Bookers'));
    assert.ok(!text.includes('Mailbox'));
  });

  it('shows the dashboard again after entering a new code', async () => {
    await admin.click('Pair a device');
    const code = await pairCode();
    await pairTabletWith(code);
  });

  it('notices an unpair on its own, without anyone touching the tablet (timer)', async () => {
    await admin.returnToTab();
    await admin.waitForText('Unpair');
    await admin.click('Unpair');
    await admin.waitForText('Pair a device');
    await tablet.waitForText('Re-pair this tablet', 45000);
  });
});
