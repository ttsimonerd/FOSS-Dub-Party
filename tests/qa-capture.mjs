/**
 * Visual QA capture (dev tool, not part of `npm test`).
 *
 *   npm run build && node tests/qa-capture.mjs
 *
 * Spawns an isolated server, drives real browsers with a fake microphone through
 * the screens that the e2e smoke test does not cover (Green Room, spectator,
 * In Turns, Versus, solo, error states) at desktop and phone widths, and writes
 * screenshots to QA_DIR (default /tmp/dubparty-qa).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from './helpers.mjs';

const OUT = process.env.QA_DIR || '/tmp/dubparty-qa';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) throw new Error('No Chrome/Chromium found. Set CHROME_PATH.');

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const profiles = {
  Ana: { name: 'Ana', emoji: '🦊', color: '#ffd23f' },
  Ben: { name: 'Ben', emoji: '🐸', color: '#35d4f0' },
  Cy: { name: 'Cy', emoji: '🦉', color: '#c084fc' },
  Dee: { name: 'Dee', emoji: '🐙', color: '#ff6b9d' },
};

const problems = [];
const log = (msg) => console.log(msg);

async function newPlayer(browser, base, profile, viewport = DESKTOP, extra = {}) {
  const context = await browser.newContext({ viewport });
  if (!extra.denyMic) await context.grantPermissions(['microphone'], { origin: base });
  await context.addInitScript((p) => {
    localStorage.setItem('dubparty.profile', JSON.stringify(p));
    localStorage.setItem('dubparty.mic', JSON.stringify({ deviceId: '', noise: 'off', micOffsetMs: 0 }));
  }, profile);
  if (extra.denyMic) {
    await context.addInitScript(() => {
      const md = navigator.mediaDevices;
      if (!md) return;
      Object.defineProperty(md, 'getUserMedia', {
        configurable: true,
        value: () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
      });
    });
  }
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept().catch(() => {}));
  page.on('pageerror', (err) => problems.push(`[pageerror ${profile.name}] ${err.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|Failed to load resource.*404/.test(m.text())) problems.push(`[console ${profile.name}] ${m.text()}`);
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  return page;
}

let n = 0;
async function shot(page, name, opts = {}) {
  const file = path.join(OUT, `qa-${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: !!opts.full });
  log(`  📸 ${path.basename(file)}`);
  return file;
}

async function hostRoom(host, base, waitFor = '.lobby') {
  await host.waitForSelector('.hero h1');
  await host.locator('.tile-host .btn-big').click();
  await host.waitForURL(/\/r\/[A-Z]{4}$/);
  await host.waitForSelector(waitFor);
  return (await host.locator('.room-code-text').textContent()).trim();
}

async function joinRoom(page, base, code) {
  await page.goto(`${base}/r/${code}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.gate-card');
  return page;
}

async function clearCast(page) {
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.cast-chip').length === 0, null, { timeout: 4000 });
  await page.waitForTimeout(150);
}

async function assign(page, playerName, roleIndex) {
  await page.locator('.player-chip', { hasText: playerName }).first().click();
  await page.locator('.cast-card').nth(roleIndex).click();
  await page.waitForTimeout(200);
}

async function recordAllLines(page, max = 24) {
  for (let guard = 0; guard < max; guard++) {
    const finish = page.locator('.finish-bar .btn-big.btn-pink');
    if (await finish.isEnabled().catch(() => false)) return;
    const before = await page.locator('.line-tab.has-take').count();
    await page.locator('.record-actions .btn-yellow').click();
    await page.waitForFunction((b) => document.querySelectorAll('.line-tab.has-take').length > b, before, { timeout: 25000 });
    await page.waitForTimeout(120);
  }
  throw new Error('recordAllLines: too many attempts');
}

async function finish(page) {
  await page.locator('.finish-bar .btn-big.btn-pink').click();
}

async function switchOn(page, label) {
  const sw = page.locator('button[role="switch"]', { hasText: label }).first();
  if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
  await page.waitForTimeout(300);
}

async function startRecording(host) {
  await host.locator('.start-bar .btn-big').click();
  await host.waitForSelector('.recorder, .greenroom');
}

/** Simple two-or-more player lobby with roles 0..assigned to names in order. */
async function setupRoom(browser, base, hostProfile, guestProfiles, { viewport = DESKTOP, hostViewport = viewport, clear = true, beforeStart, cast } = {}) {
  const host = await newPlayer(browser, base, hostProfile, hostViewport);
  const code = await hostRoom(host, base);
  const guests = [];
  for (const g of guestProfiles) {
    const p = await newPlayer(browser, base, g, viewport);
    await joinRoom(p, base, code);
    await p.locator('.gate-card .btn-yellow').click();
    await p.waitForSelector('.lobby');
    guests.push(p);
  }
  await host.waitForFunction((c) => document.querySelectorAll('.player-row').length === c, 1 + guests.length, { timeout: 8000 });
  if (beforeStart) await beforeStart(host, guests, code);
  if (clear) {
    await clearCast(host);
    const names = [hostProfile.name, ...guestProfiles.map((g) => g.name)];
    const plan = cast || names.map((name, i) => [name, i]);
    for (const [name, roleIndex] of plan) await assign(host, name, roleIndex);
    await host.waitForFunction((c) => document.querySelectorAll('.cast-chip').length === c, plan.length, { timeout: 5000 });
  }
  return { host, guests, code };
}

async function main() {
  const srv = await startServer();
  log(`Server: ${srv.base} (data: ${srv.dir})  shots: ${OUT}`);
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });

  const scenario = async (name, fn) => {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
    log(`\n▶ ${name}`);
    try {
      await fn();
    } catch (err) {
      problems.push(`[scenario ${name}] ${err.message.split('\n')[0]}`);
      log(`  ❌ ${err.message.split('\n')[0]}`);
    }
  };

  // ---------------------------------------------------------------- A. 3 players: spectator + Green Room + duel
  await scenario('3 players: lobby, spectator, Green Room, duel, premiere, voting, results', async () => {
    const { host: ana, guests: [ben, cy] } = await setupRoom(browser, srv.base, profiles.Ana, [profiles.Ben, profiles.Cy], {
      cast: [['Ana', 0], ['Ben', 1]], // Cy stays in the wings as a spectator
    });
    await shot(ana, 'd-lobby-3p-host');
    await shot(cy, 'd-lobby-3p-spectator');
    await cy.locator('.cast-grid').scrollIntoViewIfNeeded();
    await cy.waitForTimeout(200);
    await shot(cy, 'd-lobby-3p-spectator-cast');
    await cy.evaluate(() => window.scrollTo(0, 0));

    await startRecording(ana);
    log('  · host in recorder');
    await ben.waitForSelector('.recorder');
    log('  · ben in recorder');
    await cy.waitForSelector('.greenroom');
    log('  · spectating cy in greenroom');
    await ana.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await cy.waitForTimeout(400);
    await shot(cy, 'd-greenroom-spectator-early');

    await recordAllLines(ana);
    log('  · ana recorded all lines');
    await finish(ana);
    await ana.waitForSelector('.greenroom');
    log('  · ana in greenroom');
    const chat = ana.locator('.greenroom input[placeholder="Say something…"]');
    await chat.fill('That soup line was wild 🤣');
    await chat.press('Enter');
    await ana.waitForTimeout(400);
    await ana.getByRole('button', { name: /Start a duel/i }).click();
    await ana.waitForTimeout(300);
    await shot(ana, 'd-greenroom-actor-duel-waiting');
    await ana.waitForSelector('.duel-btn.is-go', { timeout: 12000 });
    await shot(ana, 'd-greenroom-actor-duel-go');
    await ana.locator('.duel-btn').click();
    await ana.waitForSelector('.duel-results', { timeout: 6000 });
    await ana.waitForTimeout(250);
    await shot(ana, 'd-greenroom-actor-duel-done');
    await ana.evaluate(() => window.scrollTo(0, 0));
    await ana.waitForTimeout(150);
    await shot(ana, 'd-greenroom-actor-top');

    await recordAllLines(ben);
    await finish(ben);
    await ana.waitForSelector('.premiere', { timeout: 12000 });
    await cy.waitForSelector('.premiere', { timeout: 12000 });
    await ana.waitForTimeout(4500);
    await shot(ana, 'd-premiere-host-3p');
    await shot(cy, 'd-premiere-spectator');
    await ana.getByRole('button', { name: /End premiere/i }).click();
    await cy.waitForSelector('.voting', { timeout: 8000 });
    await cy.waitForTimeout(400);
    await shot(cy, 'd-voting-spectator');
    for (const p of [ana, ben, cy]) await p.locator('.vote-card:not(:disabled)').first().click();
    await ana.waitForSelector('.results', { timeout: 8000 });
    await ana.waitForTimeout(600);
    await shot(ana, 'd-results-3p-host');
    await shot(cy, 'd-results-3p-spectator');
  });

  // ---------------------------------------------------------------- B. Versus
  await scenario('Versus: two actors on one role, two passes, duel vote, results', async () => {
    const ana = await newPlayer(browser, srv.base, profiles.Ana);
    const ben = await newPlayer(browser, srv.base, profiles.Ben);
    const code = await hostRoom(ana, srv.base);
    await joinRoom(ben, srv.base, code);
    await ben.locator('.gate-card .btn-yellow').click();
    await ben.waitForSelector('.lobby');
    await ana.waitForFunction(() => document.querySelectorAll('.player-row').length === 2, null, { timeout: 8000 });
    await clearCast(ana);
    await assign(ana, 'Ana', 0);
    await assign(ana, 'Ben', 0); // second actor on role 0 = Versus
    await ana.waitForFunction(() => document.querySelectorAll('.cast-chip').length === 2, null, { timeout: 5000 });
    await ana.locator('.cast-grid').scrollIntoViewIfNeeded();
    await ana.waitForTimeout(200);
    await shot(ana, 'd-lobby-versus-cast');
    await ana.evaluate(() => window.scrollTo(0, 0));
    await ana.locator('.start-bar .btn-big').click();
    await ana.waitForSelector('.recorder');
    await ben.waitForSelector('.recorder');
    await ana.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await ben.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await Promise.all([recordAllLines(ana), recordAllLines(ben)]);
    await Promise.all([finish(ana), finish(ben)]);
    await ana.waitForSelector('.premiere', { timeout: 12000 });
    await ana.waitForTimeout(4200);
    await shot(ana, 'd-versus-premiere-passA');
    await ana.getByRole('button', { name: /Next version/i }).click();
    await ana.waitForFunction(() => /Version B/.test(document.querySelector('.premiere')?.textContent || ''), null, { timeout: 15000 });
    await ana.waitForTimeout(4200);
    await shot(ana, 'd-versus-premiere-passB');
    await ana.getByRole('button', { name: /End premiere/i }).click();
    await ana.waitForSelector('.voting', { timeout: 8000 });
    await ben.waitForSelector('.voting', { timeout: 8000 });
    await ana.waitForTimeout(400);
    await shot(ana, 'd-versus-voting');
    // Each player votes for the other side in the duel, then for Best Voice.
    await ana.locator('.vs-choice.side-b').first().click();
    await ben.locator('.vs-choice.side-a').first().click();
    await ana.locator('.vote-card:not(:disabled)').first().click();
    await ben.locator('.vote-card:not(:disabled)').first().click();
    await ana.waitForSelector('.results', { timeout: 8000 });
    await ana.waitForTimeout(600);
    await shot(ana, 'd-versus-results');
    await shot(ben, 'd-versus-results-guest');
  });

  // ---------------------------------------------------------------- C. In Turns
  await scenario('In Turns: turn strip, waiting actor, active actor, premiere, results', async () => {
    const { host: ana, guests: [ben] } = await setupRoom(browser, srv.base, profiles.Ana, [profiles.Ben], {
      beforeStart: async (h) => {
        await switchOn(h, 'In Turns');
        await h.locator('.settings-grid').scrollIntoViewIfNeeded();
        await h.waitForTimeout(200);
        await shot(h, 'd-inturns-lobby-settings');
        await h.evaluate(() => window.scrollTo(0, 0));
      },
    });
    await ana.locator('.start-bar .btn-big').click();
    await ana.waitForSelector('.recorder');
    await ben.waitForSelector('.greenroom', { timeout: 8000 });
    await ana.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await ben.waitForTimeout(400);
    await shot(ben, 'd-inturns-waiting-actor');
    await shot(ana, 'd-inturns-recorder');
    await recordAllLines(ana);
    await finish(ana);
    await ana.waitForSelector('.greenroom', { timeout: 8000 });
    await ben.waitForSelector('.recorder', { timeout: 8000 });
    await ben.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await ana.waitForTimeout(400);
    await shot(ana, 'd-inturns-actor-now-waiting');
    await shot(ben, 'd-inturns-second-actor-recorder');
    await recordAllLines(ben);
    await finish(ben);
    await ana.waitForSelector('.premiere', { timeout: 12000 });
    await ana.waitForTimeout(4200);
    await shot(ana, 'd-inturns-premiere');
    await ana.getByRole('button', { name: /End premiere/i }).click();
    await ana.waitForSelector('.voting', { timeout: 8000 });
    await ben.waitForSelector('.voting', { timeout: 8000 });
    for (const p of [ana, ben]) await p.locator('.vote-card:not(:disabled)').first().click();
    await ana.waitForSelector('.results', { timeout: 8000 });
    await ana.waitForTimeout(600);
    await shot(ana, 'd-inturns-results');
  });

  // ---------------------------------------------------------------- D. Solo
  await scenario('Solo run: lobby, recorder, premiere, results', async () => {
    const solo = await newPlayer(browser, srv.base, profiles.Dee);
    await solo.waitForSelector('.hero h1');
    await solo.locator('.tile-solo .btn-pink').click();
    await solo.waitForURL(/\/r\/[A-Z]{4}$/);
    await solo.waitForSelector('.lobby');
    await solo.waitForTimeout(500);
    await shot(solo, 'd-solo-lobby');
    await solo.locator('.start-bar .btn-big').click();
    await solo.waitForSelector('.recorder');
    await solo.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await shot(solo, 'd-solo-recorder');
    await recordAllLines(solo);
    await finish(solo);
    await solo.waitForSelector('.premiere', { timeout: 12000 });
    await solo.waitForTimeout(4200);
    await shot(solo, 'd-solo-premiere');
    await solo.getByRole('button', { name: /End premiere/i }).click();
    await solo.waitForSelector('.results', { timeout: 8000 });
    await solo.waitForTimeout(600);
    await shot(solo, 'd-solo-results');
  });

  // ---------------------------------------------------------------- E. Error / edge states
  await scenario('Error states: bad code, mic denied, kicked, host left', async () => {
    const lost = await newPlayer(browser, srv.base, profiles.Cy);
    await lost.goto(`${srv.base}/r/ZZZZ`, { waitUntil: 'domcontentloaded' });
    await lost.waitForTimeout(1500);
    await shot(lost, 'd-state-bad-code');
    await lost.context().close();

    const denied = await newPlayer(browser, srv.base, profiles.Ana, DESKTOP, { denyMic: true });
    const code = await hostRoom(denied, srv.base);
    await denied.locator('.start-bar .btn-big').click();
    await denied.waitForSelector('.recorder');
    await denied.locator('.record-actions .btn-yellow').click({ timeout: 4000 }).catch(() => {});
    await denied.waitForSelector('.alert-err', { timeout: 10000 });
    await denied.waitForTimeout(300);
    await shot(denied, 'd-state-mic-denied');
    await denied.context().close();

    const { host, guests: [guest] } = await setupRoom(browser, srv.base, profiles.Ana, [profiles.Ben], { clear: false });
    await host.locator('.player-row', { hasText: 'Ben' }).locator('button').click();
    await guest.getByText('The host removed you from the party.').waitFor({ timeout: 5000 }).catch(() => {});
    await guest.waitForTimeout(500);
    await shot(guest, 'd-state-kicked');
    await guest.context().close();

    const { host: h2, guests: [g2] } = await setupRoom(browser, srv.base, profiles.Ana, [profiles.Cy], { clear: false });
    await h2.getByRole('button', { name: /^Leave$/ }).click();
    await g2.waitForTimeout(1400);
    await shot(g2, 'd-state-host-left');
    await g2.context().close();
    await h2.context().close();
    void code;
  });

  // ---------------------------------------------------------------- F. Phone 390x844 full flow
  await scenario('Phone (390x844): home, gate, lobby, recorder, Green Room, premiere, voting, results, maker', async () => {
    const phoneBrowser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    const host = await newPlayer(phoneBrowser, srv.base, profiles.Ana, PHONE);
    await host.waitForSelector('.hero h1');
    await host.waitForTimeout(800);
    await shot(host, 'p-home', { full: true });
    const code = await hostRoom(host, srv.base);
    const guest = await newPlayer(phoneBrowser, srv.base, profiles.Ben, PHONE);
    await joinRoom(guest, srv.base, code);
    await guest.waitForTimeout(400);
    await shot(guest, 'p-gate', { full: true });
    await guest.locator('.gate-card .btn-yellow').click();
    await guest.waitForSelector('.lobby');
    await host.waitForFunction(() => document.querySelectorAll('.player-row').length === 2, null, { timeout: 8000 });
    await host.waitForTimeout(500);
    await shot(host, 'p-lobby');
    await shot(host, 'p-lobby-full', { full: true });
    await clearCast(host);
    await assign(host, 'Ana', 0);
    await assign(host, 'Ben', 1);
    await host.locator('.start-bar .btn-big').click();
    await host.waitForSelector('.recorder');
    await guest.waitForSelector('.recorder');
    await host.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await guest.waitForSelector('.record-actions .btn-yellow', { timeout: 15000 });
    await host.waitForTimeout(300);
    await shot(host, 'p-recorder');
    await shot(host, 'p-recorder-full', { full: true });
    await recordAllLines(host);
    await finish(host);
    await host.waitForSelector('.greenroom', { timeout: 8000 });
    await host.waitForTimeout(500);
    await shot(host, 'p-greenroom', { full: true });
    await recordAllLines(guest);
    await finish(guest);
    await host.waitForSelector('.premiere', { timeout: 12000 });
    await host.waitForTimeout(4200);
    await shot(host, 'p-premiere');
    await host.getByRole('button', { name: /End premiere/i }).click();
    await host.waitForSelector('.voting', { timeout: 8000 });
    await guest.waitForSelector('.voting', { timeout: 8000 });
    await host.waitForTimeout(400);
    await shot(host, 'p-voting');
    await shot(host, 'p-voting-full', { full: true });
    for (const p of [host, guest]) await p.locator('.vote-card:not(:disabled)').first().click();
    await host.waitForSelector('.results', { timeout: 8000 });
    await host.waitForTimeout(600);
    await shot(host, 'p-results');
    await shot(host, 'p-results-full', { full: true });
    const maker = await newPlayer(phoneBrowser, `${srv.base}/maker`, profiles.Ana, PHONE);
    await maker.waitForSelector('.maker');
    await maker.waitForTimeout(400);
    await shot(maker, 'p-maker');
    await shot(maker, 'p-maker-full', { full: true });
    await phoneBrowser.close();
  });

  await browser.close();
  await srv.stop();
  log(`\nDone. ${n} screenshots in ${OUT}`);
  if (problems.length) {
    log('\nProblems seen during capture:');
    for (const p of [...new Set(problems)]) log('  ⚠ ' + p);
  } else {
    log('No page errors or console errors.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
