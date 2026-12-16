import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const home = mkdtempSync(join(tmpdir(), 'bates-smoke-'));
const env = { ...process.env, HOME: home, BATES_NO_UPDATE_CHECK: '1' };
const db = join(home, 'board.sqlite');
const cli = 'packages/cli/dist/index.js';
const title = 'Verify board refresh';
const base = 'http://127.0.0.1:8767';
mkdirSync('browser-shots', { recursive: true });
execFileSync(process.execPath, [cli, 'propose', title, '--db', db, '--as', 'smoke'], { env });
const server = spawn(process.execPath, [cli, 'serve', '--db', db, '--host', '127.0.0.1',
  '--static-dir', 'packages/web/dist-web', '--artifacts', join(home, 'artifacts'), '--quiet'],
  { env, stdio: ['ignore', 'ignore', 'inherit'] });
let browser;
let page;
try {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**/*', route => route.abort());
  for (let attempt = 0; attempt < 50; attempt++) {
    assert.equal(server.exitCode, null, 'Bates server stopped');
    if (await fetch(base + '/api/health').then(r => r.ok).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  // Hold the first board fetch to expose flashes of stale or demo data.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/board?**', async route => {
    await gate;
    await route.continue();
  });
  const graph = page.getByTestId('graph-view');
  const cards = page.locator('[data-graph-card-id]');
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  try {
    await page.getByText('Loading workspace…').waitFor();
    assert.equal(await graph.count(), 0);
    assert.equal(await cards.count(), 0);
  } finally {
    release();
  }
  await graph.waitFor();
  await cards.filter({ hasText: title }).waitFor();
  assert.equal(await cards.count(), 1);
  await page.screenshot({ path: 'browser-shots/graph.png' });
  await page.getByRole('button', { name: /^Kanban\b/i }).first().click();
  await graph.waitFor({ state: 'detached' });
  await page.getByRole('main').getByRole('button', { name: /: Verify board refresh$/ }).waitFor();
  await page.screenshot({ path: 'browser-shots/kanban.png' });
  await page.getByRole('button', { name: /^Graph\b/i }).first().click();
  await graph.waitFor();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Appearance' });
  await dialog.getByRole('radio', { name: 'Nord' }).check();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('html[data-theme="nord"]').waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await cards.filter({ hasText: title }).waitFor();
  assert.equal(await cards.count(), 1);
  await page.locator('html[data-theme="nord"]').waitFor();
  await page.screenshot({ path: 'browser-shots/graph-nord.png' });
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: 'browser-shots/failure.png', timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  server.kill();
  await browser?.close();
}
