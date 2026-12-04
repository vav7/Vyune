/* e2e.mjs — concise Playwright smoke suite against the running server. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const PORT = 3400 + (process.pid % 500);
const BASE = `http://localhost:${PORT}`;

const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});
process.on('exit', () => { try { server.kill('SIGKILL'); } catch {} });

await wait(3000);
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav[aria-label="Main"]');
  assert.ok((await page.title()).includes('VYUNE'));

  const home = await page.evaluate(() => fetch('/api/home').then((r) => r.json()));
  assert.ok(Array.isArray(home.charts?.tracks) && home.charts.tracks.length > 0, 'home charts populated');

  await page.goto(`${BASE}/search`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('form[role="search"] input[type="search"]');

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('e2e.mjs: all smoke checks passed');
} finally {
  await browser.close().catch(() => {});
  try { server.kill('SIGKILL'); } catch {}
}
