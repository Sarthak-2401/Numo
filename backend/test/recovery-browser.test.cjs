const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { pool, outbox, request, apiBase } = require('./app.cjs');

// An isolated PostgreSQL-compatible database and captured email; no real accounts or mail.
test('email link signs in automatically, persists on refresh, and handles invalid links and retries', async () => {
  const vite = spawn(process.execPath, [path.resolve(__dirname, '../../web-client/node_modules/vite/bin/vite.js'),
    '--host', '127.0.0.1', '--port', '5188', '--strictPort'], {
    cwd: path.resolve(__dirname, '../../web-client'), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let viteLog = '';
  vite.stdout.on('data', chunk => { viteLog += chunk; });
  vite.stderr.on('data', chunk => { viteLog += chunk; });
  vite.on('error', error => { viteLog += error.message; });
  let browser;
  try {
    const origin = 'http://127.0.0.1:5188';
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { ready = (await fetch(origin)).ok; } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(ready, 'Vite must start: ' + viteLog);
    browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'msedge' });
    const context = await browser.newContext();
    let confirmations = 0;
    let failNext = false;
    await context.route('**/api/**', async route => {
      const incoming = route.request();
      if (incoming.url().endsWith('/recovery/confirm')) {
        confirmations++;
        if (failNext) { failNext = false; await route.abort('failed'); return; }
      }
      const url = apiBase() + new URL(incoming.url()).pathname.slice('/api'.length);
      const response = await route.fetch({ url });
      await route.fulfill({ response });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const phone = '+15550101888';
    await require('../dist/db/recovery').ensureRecoverySchema();
    const user = (await pool.query('INSERT INTO users (phone,email,display_name) VALUES ($1,$2,$3) RETURNING id',
      [phone, '5550101888@numo.test', 'Recovery Browser'])).rows[0];
    await pool.query('INSERT INTO numo_recovery_contacts (user_id,email) VALUES ($1,$2)', [user.id, 'browser@example.test']);
    async function newLink() {
      await pool.query('DELETE FROM numo_auth_limits');
      assert.equal((await request('/auth/recovery/request', { phone })).status, 200);
      return origin + '/recover#' + new URL(outbox.at(-1).body.match(/http:\/\/[^\s]+/)[0]).hash.slice(1);
    }
    const link = await newLink();
    await page.goto(link);
    await page.waitForURL(origin + '/');
    await page.getByRole('button', { name: 'Compose', exact: true }).waitFor();
    assert.equal(confirmations, 1, 'StrictMode must not consume the link twice');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('numo_user')).id), user.id);
    await page.reload();
    await page.getByRole('button', { name: 'Compose', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/');
    await page.evaluate(() => localStorage.clear());
    await page.goto(link);
    await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(), /expired|already used/i);
    assert.equal(new URL(page.url()).pathname, '/recover', 'Invalid links must show an error, not login onboarding');
    const expired = await newLink();
    await pool.query("UPDATE numo_recovery_contacts SET link_expires_at=now()-interval '1 second' WHERE user_id=$1", [user.id]);
    await page.goto(expired);
    await page.getByRole('alert').waitFor();
    await page.goto(origin + '/recover');
    await page.getByText('Open the full link', { exact: false }).waitFor();
    const retry = await newLink();
    failNext = true;
    await page.goto(retry);
    await page.getByRole('alert').waitFor();
    assert.equal(page.url(), retry, 'Keep token available after network failure');
    await page.getByRole('button', { name: 'Try sign-in again' }).click();
    await page.waitForURL(origin + '/');
    await page.getByRole('button', { name: 'Compose', exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
});
