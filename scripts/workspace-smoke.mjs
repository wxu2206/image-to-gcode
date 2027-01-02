import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4173/');
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), 'Use a local instance of the converter');
const profile = await mkdtemp(join(tmpdir(), 'image-to-gcode-smoke-'));
const chromium = spawn(process.env.CHROMIUM ?? 'chromium', [
  '--headless',
  ...(process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
  '--disable-dev-shm-usage',
  '--disable-background-networking',
  '--no-first-run',
  '--no-proxy-server',
  '--remote-debugging-pipe',
  '--user-data-dir=' + profile,
  'about:blank',
], {
  env: { ...process.env, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile },
  stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
});
const browserClosed = once(chromium, 'close');
const pending = new Map();
let nextId = 0;
let buffered = '';
chromium.stdio[4].setEncoding('utf8').on('data', (chunk) => {
  buffered += chunk;
  const messages = buffered.split('\0');
  buffered = messages.pop();
  for (const message of messages) {
    const response = JSON.parse(message);
    pending.get(response.id)?.(response);
  }
});

function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Chromium timed out on ' + method));
    }, 8000);
    pending.set(id, ({ result, error }) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (error) reject(new Error(method + ': ' + error.message));
      else resolve(result);
    });
    chromium.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

async function checkWorkspace() {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression) => {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? expression);
    return response.result.value;
  };
  async function waitFor(expression) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await evaluate('Boolean(' + expression + ')')) return;
      await delay(100);
    }
    throw new Error('Timed out waiting for ' + expression);
  }
  const viewport = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const click = (selector) => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');

  await viewport(1440, 900);
  await call('Page.navigate', { url: base.href });
  await waitFor("document.querySelector('#consent-heading')?.textContent === 'Optional analytics'");
  for (const [width, height] of [[1440, 900], [900, 850], [390, 844], [320, 640]]) {
    await viewport(width, height);
    const layout = await evaluate("(() => { const rect = (selector) => document.querySelector(selector).getBoundingClientRect(); const page = document.querySelector('.page-scroll'); const oldTop = page.scrollTop; page.scrollTop = page.scrollHeight; const atBottom = Math.abs(rect('.site-footer').bottom - rect('.page-scroll').bottom) < 2; page.scrollTop = oldTop; return { horizontal: page.scrollWidth - page.clientWidth, bannerOverflow: document.querySelector('#cookie-consent').scrollWidth > innerWidth, bannerBottom: rect('.consent-panel').bottom, pageBottom: rect('.page-scroll').bottom, bannerTop: rect('.consent-panel').top, previewBottom: rect('.layout').bottom, playbackTop: rect('.playback').top, playbackBottom: rect('.playback').bottom, safetyTop: rect('.safety').top, atBottom }; })()");
    assert.ok(layout.horizontal <= 1, 'Horizontal page overflow at ' + width);
    assert.equal(layout.bannerOverflow, false, 'Cookie panel overflow at ' + width);
    assert.ok(Math.abs(layout.bannerBottom - height) < 2, 'Cookie panel is not docked at ' + width);
    assert.ok(layout.pageBottom <= layout.bannerTop, 'Cookie panel covers the page at ' + width);
    assert.ok(layout.previewBottom <= layout.playbackTop, 'Playback overlaps the workspace at ' + width);
    assert.ok(layout.playbackBottom <= layout.safetyTop, 'Safety notice overlaps playback at ' + width);
    assert.equal(layout.atBottom, true, 'The legal footer is not at the bottom at ' + width);
  }

  await viewport(1440, 900);
  await evaluate("[...document.querySelectorAll('.consent-actions button')].find(button => button.textContent === 'Reject optional analytics').click()");
  await waitFor("!document.querySelector('#consent-heading')");
  await call('Page.reload');
  await waitFor("document.querySelector('.site-footer')");
  assert.equal(await evaluate("document.querySelector('#consent-heading') === null"), true);
  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[aria-label="Choose image or SVG"]' });
  const svg = fileURLToPath(new URL('../public/examples/curves-and-lines.svg', import.meta.url));
  await call('DOM.setFileInputFiles', { nodeId, files: [svg] });
  await waitFor("document.querySelector('.file-meta')?.textContent.includes('curves-and-lines.svg')");
  // Wait for the worker to finish and the initial paper fit to settle before measuring zoom.
  await waitFor("document.querySelector('.gcode-empty button:not([disabled])')");
  await click('button[aria-label="Fit current preview"]');
  const zoom = () => evaluate("parseInt(document.querySelector('.zoom-readout').textContent, 10)");
  const center = await evaluate("(() => { const r = document.querySelector('.canvas-wrap').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
  const wheel = (point, deltaY) => call('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaY, deltaX: 0 });
  const initialZoom = await zoom();
  await wheel(center, 90);
  await waitFor('parseInt(document.querySelector(".zoom-readout").textContent, 10) < ' + initialZoom);
  assert.equal(await evaluate("document.querySelector('.page-scroll').scrollTop"), 0);
  const smallerZoom = await zoom();
  for (let step = 0; step < 5; step += 1) await wheel(center, -4);
  await waitFor('parseInt(document.querySelector(".zoom-readout").textContent, 10) > ' + smallerZoom);
  await wheel({ x: 600, y: 20 }, 180);
  await waitFor("document.querySelector('.page-scroll').scrollTop > 0");
  await evaluate("document.querySelector('.page-scroll').scrollTop = 0");
  await click('.preview-modes button:last-child');
  await waitFor("document.querySelector('.preview-status')?.textContent.includes('segments')");
  await click('.gcode-empty button');
  await waitFor("document.querySelector('pre[aria-label=\"G-code search results\"]')?.textContent.includes('G1 X')");

  for (const [route, heading] of [['/privacy/', 'Privacy Policy'], ['/terms/', 'Terms of Service'], ['/license/', 'MIT License']]) {
    await click('.site-footer a[href="' + route + '"]');
    await waitFor('document.querySelector("main h1")?.textContent === ' + JSON.stringify(heading));
    assert.equal(await evaluate('location.pathname'), route);
    await call('Page.reload');
    await waitFor('document.querySelector("main h1")?.textContent === ' + JSON.stringify(heading));
    if (route === '/license/') {
      assert.equal(await evaluate('document.querySelector("pre").textContent'), await readFile(new URL('../LICENSE', import.meta.url), 'utf8'));
    }
    await click('.legal-home');
    await waitFor("document.querySelector('.site-footer')");
  }
  await call('Page.navigate', { url: new URL('/privacy/', base).href });
  await waitFor("document.querySelector('main h1')?.textContent === 'Privacy Policy'");
  await click('main a[href="/?cookie-settings=1"]');
  await waitFor("document.querySelector('.consent-status')?.textContent === 'Analytics rejected'");

  console.log('Chromium passed responsive layout, consent persistence, wheel zoom and scrolling, SVG conversion, and legal navigation.');
}

try {
  await Promise.race([checkWorkspace(), browserClosed.then(() => { throw new Error('Chromium exited before the smoke checks finished'); })]);
} finally {
  chromium.kill();
  await browserClosed.catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
