import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://localhost:3000';
const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots/owner_approvals');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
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

function setupTempData() {
  const sessionId = runPhp(`
    $owner = App\\Models\\User::updateOrCreate(
      ['username' => 'e2e_owner_app'],
      ['name' => 'E2E Owner', 'email' => 'e2e_owner_app@e2e.local', 'role' => 'OWNER', 'password' => '${E2E_PASS}', 'is_active' => true]
    );
    $kasir = App\\Models\\User::updateOrCreate(
      ['username' => 'e2e_kasir_app'],
      ['name' => 'E2E Kasir Approval', 'email' => 'e2e_kasir_app@e2e.local', 'role' => 'KASIR', 'password' => '${E2E_PASS}', 'is_active' => true]
    );
    $book = app(App\\Services\\Accounting\\CashSessionService::class)->bookBalance();
    $session = App\\Models\\CashSession::create([
      'user_id' => $kasir->id,
      'opened_at' => now()->subHours(2),
      'opening_float' => $book,
      'book_opening' => $book,
      'opening_difference' => 0,
      'closed_at' => now()->subMinutes(5),
      'closed_by' => $kasir->id,
      'expected_cash' => $book,
      'counted_cash' => $book,
      'variance' => 0,
      'variance_reason' => 'Uji E2E Halaman Persetujuan Owner',
      'status' => 'PENDING_APPROVAL',
    ]);
    echo $session->id;
  `).trim();
  return Number(sessionId);
}

function cleanupTempData() {
  runPhp(`
    $ids = App\\Models\\User::whereIn('username', ['e2e_owner_app', 'e2e_kasir_app'])->pluck('id')->all();
    if ($ids) {
      $sessionIds = App\\Models\\CashSession::whereIn('user_id', $ids)->pluck('id')->all();
      if ($sessionIds) {
        $jIds = App\\Models\\CashSession::whereIn('id', $sessionIds)->pluck('journal_entry_id')->filter()->all();
        if ($jIds) {
          DB::table('journal_items')->whereIn('journal_entry_id', $jIds)->delete();
          DB::table('journal_entries')->whereIn('id', $jIds)->delete();
        }
        App\\Models\\CashSession::whereIn('id', $sessionIds)->delete();
      }
      DB::table('personal_access_tokens')->whereIn('tokenable_id', $ids)->delete();
      App\\Models\\User::whereIn('id', $ids)->delete();
    }
  `);
}

async function launchBrowser() {
  for (const opts of [{ headless: true, channel: 'msedge' }, { headless: true, channel: 'chrome' }, { headless: true }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // try next
    }
  }
  throw new Error('Tidak dapat meluncurkan browser Playwright.');
}

async function waitIdle(page, pendingSet, extraMs = 400) {
  const deadline = Date.now() + 25000;
  let quietSince = null;
  while (Date.now() < deadline) {
    if (pendingSet.size === 0) {
      if (quietSince === null) quietSince = Date.now();
      if (Date.now() - quietSince >= 450) break;
    } else {
      quietSince = null;
    }
    await page.waitForTimeout(150);
  }
  if (extraMs > 0) await page.waitForTimeout(extraMs);
}

async function login(page, pendingSet, username, password) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#login-identifier').fill(username);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForTimeout(1000);
  await waitIdle(page, pendingSet, 500);
}

const results = [];
const pageErrors = [];
const apiErrors = [];

function pass(name, detail = '') {
  results.push({ name, ok: true, detail });
  console.log(`PASS: ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name, detail = '') {
  results.push({ name, ok: false, detail });
  console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
}

cleanupTempData();
const testSessionId = setupTempData();
const browser = await launchBrowser();

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const pendingReqs = new Set();
  page.on('request', (req) => {
    if (req.url().includes('/api/')) pendingReqs.add(req);
  });
  page.on('requestfinished', (req) => pendingReqs.delete(req));
  page.on('requestfailed', (req) => pendingReqs.delete(req));
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/api/') && res.status() >= 400) {
      apiErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  // 1. Login Kasir — pastikan menu Persetujuan TIDAK tampil
  await login(page, pendingReqs, 'e2e_kasir_app', E2E_PASS);
  const riwayatBtn = page.locator('button:has-text("Riwayat")').first();
  if (await riwayatBtn.isVisible().catch(() => false)) {
    await riwayatBtn.click();
    await page.waitForTimeout(800);
  }
  const kasirSeesPersetujuan = await page.locator('header nav button:has-text("Persetujuan")').count();
  if (kasirSeesPersetujuan === 0) {
    pass('Role isolation Kasir', 'Menu Persetujuan tidak tampil untuk role KASIR');
  } else {
    fail('Role isolation Kasir', 'Menu Persetujuan bocor ke role KASIR');
  }

  // 2. Login Owner — cek tombol Persetujuan + badge & dropdown lonceng
  await login(page, pendingReqs, 'e2e_owner_app', E2E_PASS);
  const persetujuanNav = page.locator('header nav button:has-text("Persetujuan")');
  await persetujuanNav.waitFor({ state: 'visible', timeout: 10000 });
  const navText = (await persetujuanNav.innerText()).replace(/\s+/g, ' ').trim();
  pass('Owner nav Persetujuan tampil', navText);

  await page.locator('header button[title="Pemberitahuan Sistem"]').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_owner_bell_menu.png') });

  const ownerHubBtn = page.locator('button:has-text("Buka Pusat Persetujuan & Riwayat Owner")');
  if (await ownerHubBtn.isVisible()) {
    pass('Footer tombol Pusat Persetujuan di dropdown lonceng tampil');
  } else {
    fail('Footer tombol Pusat Persetujuan di dropdown lonceng tidak tampil');
  }

  // 3. Klik notifikasi shift E2E Kasir → harus masuk ke halaman Pusat Persetujuan Owner
  const shiftNotif = page.locator(`text=ACC Tutup Shift Kasir #${testSessionId}`).first();
  await shiftNotif.waitFor({ state: 'visible', timeout: 8000 });
  await shiftNotif.click();
  await waitIdle(page, pendingReqs, 500);

  const headingVisible = await page.locator('h1:has-text("Pusat Persetujuan & Riwayat Owner")').isVisible();
  if (headingVisible) {
    pass('Klik notifikasi shift mengarah ke Pusat Persetujuan Owner');
  } else {
    fail('Klik notifikasi shift tidak membuka halaman Pusat Persetujuan Owner');
  }

  // 4. Klik ACC Shift langsung dari halaman Owner
  const accBtn = page.locator(`button:has-text("ACC Shift #${testSessionId}")`);
  await accBtn.waitFor({ state: 'visible', timeout: 10000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_owner_approvals_shifts.png') });
  await accBtn.click();
  await page.waitForTimeout(300);
  await page.locator('button:has-text("Setujui (ACC) Shift")').click();
  await page.waitForTimeout(400);
  await waitIdle(page, pendingReqs, 500);

  const stillPending = await page.locator(`button:has-text("ACC Shift #${testSessionId}")`).count();
  if (stillPending === 0) {
    pass('ACC Shift langsung dari halaman Persetujuan Owner berhasil', `Shift #${testSessionId} keluar dari antrean pending`);
  } else {
    fail('ACC Shift gagal', `Tombol ACC Shift #${testSessionId} masih ada`);
  }

  // 5. Cek Tab Audit Perubahan Harga
  await page.locator('button:has-text("Audit Perubahan Harga")').first().click();
  await waitIdle(page, pendingReqs, 400);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_owner_approvals_price_audit.png') });
  pass('Tab Audit Perubahan Harga tampil bersih');

  // 6. Cek Tab Pantauan Piutang BON/DP & Utang
  await page.locator('button:has-text("Pantauan Piutang BON/DP & Utang")').first().click();
  await waitIdle(page, pendingReqs, 300);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_owner_approvals_receivables.png') });
  pass('Tab Pantauan Piutang BON/DP & Utang tampil bersih');

  // 7. Cek Tab Jejak Riwayat Notifikasi Owner
  await page.locator('button:has-text("Jejak Riwayat Notifikasi Owner")').first().click();
  await waitIdle(page, pendingReqs, 300);
  const historyRow = page.locator(`tr:has-text("Tutup Shift Kasir #${testSessionId}")`);
  await historyRow.waitFor({ state: 'visible', timeout: 8000 });
  const rowText = (await historyRow.innerText()).replace(/\s+/g, ' ');
  if (rowText.includes('Selesai') && rowText.includes('E2E Owner')) {
    pass('Jejak Riwayat Notifikasi Owner mencatat keputusan ACC', `Shift #${testSessionId} berstatus Selesai oleh E2E Owner`);
  } else {
    fail('Jejak Riwayat tidak lengkap', rowText);
  }
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_owner_approvals_history.png') });

  if (pageErrors.length === 0 && apiErrors.length === 0) {
    pass('Zero runtime & API errors');
  } else {
    fail('Runtime/API errors detected', JSON.stringify({ pageErrors, apiErrors }));
  }
} finally {
  await browser.close();
  cleanupTempData();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed.`);
if (failed.length > 0) process.exit(1);
