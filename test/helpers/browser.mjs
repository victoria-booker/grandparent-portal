// A small Chrome DevTools driver so the browser tests need no extra packages.
// It uses the Chrome you already have: set CHROME_PATH to use a different one.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean).find(path => existsSync(path));

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function waitFor(check, { timeout = 15000, interval = 150, message = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${message}`);
}

export const viewports = {
  phone: { width: 430, height: 1000, deviceScaleFactor: 1, mobile: true },
  tablet: { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false },
};

export async function launchBrowser() {
  if (!chromePath) throw new Error('Chrome was not found. Set CHROME_PATH to run the browser tests.');
  const profile = mkdtempSync(join(tmpdir(), 'bookers-chrome-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu',
    '--autoplay-policy=no-user-gesture-required', 'about:blank',
  ], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  const [port, path] = (await waitFor(() => existsSync(portFile) && readFileSync(portFile, 'utf8').trim().split('\n').length >= 2 && readFileSync(portFile, 'utf8'),
    { timeout: 20000, message: 'Chrome to start' })).trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

  let nextId = 0;
  const pending = new Map();
  const listeners = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message}`)); else resolve(message.result);
    } else {
      listeners.forEach(listener => listener(message));
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  /** Opens a page in its own private browser context, so every page has its own cookies (like separate devices). */
  async function newPage({ viewport = viewports.tablet, cookie, url } = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    await cdp('Page.enable');
    await cdp('Network.enable');
    await cdp('DOM.enable');
    await cdp('Emulation.setDeviceMetricsOverride', viewport);
    if (cookie) {
      const [name, value] = cookie.split('=');
      await cdp('Network.setCookie', { name, value, domain: '127.0.0.1', path: '/' });
    }

    const page = {
      dialogs: [],
      dialogAnswer: { accept: true, promptText: '' },
      cdp,
      async goto(target, expectText) {
        await cdp('Page.navigate', { url: target });
        await waitFor(async () => (await page.ev('document.readyState')) === 'complete', { message: `${target} to load` });
        if (expectText) await page.waitForText(expectText);
      },
      async ev(expression) {
        const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Page script failed');
        return result.result.value;
      },
      text: () => page.ev('document.body.innerText'),
      async waitForText(text, timeout = 15000) {
        await waitFor(async () => (await page.text()).includes(text), { timeout, message: `"${text}" on the page` });
      },
      async waitForNoText(text, timeout = 15000) {
        await waitFor(async () => !(await page.text()).includes(text), { timeout, message: `"${text}" to go away` });
      },
      /** Clicks a button or link by its visible text or aria-label. Throws if there isn't one. */
      async click(label) {
        const clicked = await waitFor(() => page.ev(`(() => {
          const wanted = ${JSON.stringify(label)};
          const norm = t => t.trim().replace(/\\s+/g, ' ');
          const el = [...document.querySelectorAll('button,a')].find(b => !b.disabled &&
            (norm(b.innerText) === wanted || norm(b.innerText).startsWith(wanted + ' ') || b.getAttribute('aria-label') === wanted));
          if (!el) return false; el.click(); return true; })()`), { timeout: 5000, message: `a button or link named "${label}"` });
        return clicked;
      },
      hasButton: label => page.ev(`(() => {
        const wanted = ${JSON.stringify(label)};
        const norm = t => t.trim().replace(/\\s+/g, ' ');
        return [...document.querySelectorAll('button,a')].some(b =>
          norm(b.innerText) === wanted || norm(b.innerText).startsWith(wanted + ' ') || b.getAttribute('aria-label') === wanted);
      })()`),
      /** Types into the input, textarea, or select inside the label containing this text. */
      async fill(labelText, value) {
        const done = await page.ev(`(() => {
          const wrap = [...document.querySelectorAll('label')].find(l => l.innerText.includes(${JSON.stringify(labelText)}));
          const input = wrap?.querySelector('input,select,textarea'); if (!input) return false;
          const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        if (!done) throw new Error(`No field labelled "${labelText}"`);
      },
      /** Sets any input or select found by CSS selector. */
      async setValue(selector, value) {
        const done = await page.ev(`(() => {
          const input = document.querySelector(${JSON.stringify(selector)}); if (!input) return false;
          const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        if (!done) throw new Error(`Nothing matches ${selector}`);
      },
      async chooseFile(filePath) {
        const { root } = await cdp('DOM.getDocument');
        const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
        await cdp('DOM.setFileInputFiles', { files: [filePath], nodeId });
      },
      /** Pretends the person came back to this tab, which is when the app re-checks pairing. */
      returnToTab: () => page.ev(`document.dispatchEvent(new Event('visibilitychange'))`),
      async screenshot(file) {
        const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
        writeFileSync(file, Buffer.from(data, 'base64'));
      },
    };
    listeners.push(async message => {
      if (message.sessionId !== sessionId || message.method !== 'Page.javascriptDialogOpening') return;
      page.dialogs.push({ type: message.params.type, message: message.params.message });
      await cdp('Page.handleJavaScriptDialog', { accept: page.dialogAnswer.accept, promptText: page.dialogAnswer.promptText });
    });
    if (url) await page.goto(url);
    return page;
  }

  return {
    newPage,
    async close() {
      try { socket.close(); } catch { /* already closed */ }
      chrome.kill();
      await new Promise(resolve => (chrome.exitCode === null ? chrome.once('exit', resolve) : resolve()));
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
