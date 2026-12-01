import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://localhost:3000';
const OUT_DIR = path.resolve('tests/e2e/screenshots/responsive_audit');
fs.mkdirSync(OUT_DIR, { recursive: true });
const E2E_PASS = 'E2eVerify!2026';

function runPhp(code) {
  return execFileSync(
    'php',
    [
      '-r',
      `require 'backend/vendor/autoload.php'; $app = require_once 'backend/bootstrap/app.php'; $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap(); ${code}`,
    ],
    { encoding: 'utf8' }
  );
}

function setupUser() {
  runPhp(`
    App\\Models\\User::updateOrCreate(
      ['username' => 'e2e_audit_owner'],
      ['name' => 'E2E Audit Owner', 'email' => 'e2e_audit_owner@e2e.local', 'role' => 'OWNER', 'password' => '${E2E_PASS}', 'is_active' => true]
    );
  `);
}

function cleanupUser() {
  runPhp(`
    $ids = App\\Models\\User::where('username', 'e2e_audit_owner')->pluck('id')->all();
    if ($ids) {
      DB::table('personal_access_tokens')->whereIn('tokenable_id', $ids)->delete();
      App\\Models\\User::whereIn('id', $ids)->delete();
    }
  `);
}

async function launchBrowser() {
  for (const opts of [{ headless: true, channel: 'msedge' }, { headless: true, channel: 'chrome' }, { headless: true }]) {
    try {
      return await chromium.launch(opts);
    } catch {}
  }
  throw new Error('Cannot launch browser');
}

async function waitIdle(page, pending, extra = 350) {
  const deadline = Date.now() + 20000;
  let quiet = null;
  while (Date.now() < deadline) {
    if (pending.size === 0) {
      if (quiet === null) quiet = Date.now();
      if (Date.now() - quiet >= 400) break;
    } else {
      quiet = null;
    }
    await page.waitForTimeout(120);
  }
  if (extra > 0) await page.waitForTimeout(extra);
}

async function inspectViewport(page, label) {
  return page.evaluate((lbl) => {
    const vw = window.innerWidth;
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const bodyOverflow = document.body.scrollWidth - document.body.clientWidth;

    const offenders = [];
    const nodes = document.querySelectorAll('h1, h2, h3, button, table, nav, header, section, main > div');
    for (const el of nodes) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      // skip elements inside horizontally scrollable containers
      let p = el.parentElement;
      let inScroll = false;
      while (p && p !== document.body) {
        const ps = window.getComputedStyle(p);
        if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
          inScroll = true;
          break;
        }
        p = p.parentElement;
      }
      if (inScroll) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.right > vw + 4) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50),
          right: Math.round(r.right),
          vw,
          cls: (el.className || '').toString().slice(0, 80),
        });
      }
    }

    // Check wrapped multi-line nav/tab buttons that look awkward
    const wrappedTabs = [];
    for (const btn of document.querySelectorAll('header nav button, main button')) {
      const r = btn.getBoundingClientRect();
      const s = window.getComputedStyle(btn);
      if (r.height > 54 && r.width < 260 && s.display !== 'none' && (btn.innerText || '').trim().length < 40) {
        wrappedTabs.push({
          text: (btn.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
    }

    return {
      label: lbl,
      vw,
      docOverflow,
      bodyOverflow,
      offenders: offenders.slice(0, 8),
      wrappedTabs: wrappedTabs.slice(0, 8),
    };
  }, label);
}

setupUser();
const browser = await launchBrowser();
const report = [];

try {
  const viewports = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 },
  ];

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pending = new Set();
  const errors = [];

  page.on('request', (req) => { if (req.url().includes('/api/')) pending.add(req); });
  page.on('requestfinished', (req) => pending.delete(req));
  page.on('requestfailed', (req) => pending.delete(req));
  page.on('pageerror', (err) => errors.push(`PAGEERROR: ${err.message}`));

  // Login once
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#login-identifier').fill('e2e_audit_owner');
  await page.locator('#login-password').fill(E2E_PASS);
  await page.locator('button[type="submit"]').click();
  await page.waitForTimeout(1000);
  await waitIdle(page, pending, 500);

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(300);

    // 1. Dashboard
    await page.locator('header nav button:has-text("Dashboard")').click();
    await waitIdle(page, pending, 300);
    report.push(await inspectViewport(page, `${vp.name}_dashboard`));
    if (vp.name !== 'desktop') {
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_01_dashboard.png`) });
    }

    // 2. Persetujuan Owner (shifts + history + receivables)
    await page.locator('header nav button:has-text("Persetujuan")').click();
    await waitIdle(page, pending, 400);
    report.push(await inspectViewport(page, `${vp.name}_persetujuan_shifts`));
    await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_02_persetujuan_shifts.png`) });

    await page.locator('button:has-text("Pantauan Piutang BON/DP & Utang")').first().click();
    await waitIdle(page, pending, 250);
    report.push(await inspectViewport(page, `${vp.name}_persetujuan_receivables`));

    await page.locator('button:has-text("Jejak Riwayat Notifikasi Owner")').first().click();
    await waitIdle(page, pending, 250);
    report.push(await inspectViewport(page, `${vp.name}_persetujuan_history`));
    if (vp.name === 'mobile') {
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_03_persetujuan_history.png`) });
    }

    // 3. Buku Besar (default + Neraca Saldo + Kas & Bank + Piutang)
    await page.locator('header nav button:has-text("Buku Besar")').click();
    await waitIdle(page, pending, 400);
    report.push(await inspectViewport(page, `${vp.name}_ledger_default`));
    await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_04_ledger.png`) });

    // 4. Laporan Keuangan
    await page.locator('header nav button:has-text("Laporan Keuangan")').click();
    await waitIdle(page, pending, 400);
    report.push(await inspectViewport(page, `${vp.name}_financials`));
    if (vp.name === 'mobile') {
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_05_financials.png`) });
    }

    // 5. Bell dropdown check on mobile & desktop
    if (vp.name === 'mobile' || vp.name === 'desktop') {
      await page.locator('header button[title="Pemberitahuan Sistem"]').click();
      await page.waitForTimeout(300);
      report.push(await inspectViewport(page, `${vp.name}_bell_open`));
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_06_bell.png`) });
      await page.locator('header button[title="Pemberitahuan Sistem"]').click();
      await page.waitForTimeout(200);
    }

    // 6. POS + Checkout Modal (DP mode)
    await page.locator('header button:has-text("Kasir")').click();
    await waitIdle(page, pending, 500);
    report.push(await inspectViewport(page, `${vp.name}_pos`));
    if (vp.name === 'mobile' || vp.name === 'tablet') {
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_07_pos.png`) });
    }

    // Add first item and open checkout modal if available
    const firstCard = page.locator('main button:has-text("Rp")').first();
    if (await firstCard.isVisible().catch(() => false)) {
      await firstCard.click();
      await page.waitForTimeout(250);
    }
    const payBtn = page.locator('button:has-text("Proses Pembayaran"), button:has-text("Bayar")').first();
    if (await payBtn.isVisible().catch(() => false) && await payBtn.isEnabled().catch(() => false)) {
      await payBtn.click();
      await page.waitForTimeout(400);
      const dpBtn = page.locator('button:has-text("Transaksi DP")').first();
      if (await dpBtn.isVisible().catch(() => false)) {
        await dpBtn.click();
        await page.waitForTimeout(250);
      }
      report.push(await inspectViewport(page, `${vp.name}_checkout_dp`));
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}_08_checkout_dp.png`) });
      // Close checkout modal
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      const closeX = page.locator('div.fixed button:has(svg.lucide-x)').first();
      if (await closeX.isVisible().catch(() => false)) {
        await closeX.click();
        await page.waitForTimeout(200);
      }
    }

    // Exit POS back to backoffice
    const backBtn = page.locator('button:has-text("Backoffice"), button:has-text("Dashboard")').first();
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click();
      await waitIdle(page, pending, 400);
    }
  }

  console.log(JSON.stringify({ report, errors }, null, 2));
} finally {
  await browser.close();
  cleanupUser();
}
