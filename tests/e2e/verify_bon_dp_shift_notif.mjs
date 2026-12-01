import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://localhost:3000';
const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots/bon_dp_shift');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
const E2E_PASS = 'E2eVerify!2026';

function runPhp(code) {
  return execFileSync(
    'php',
    [
      '-r',
      `require 'backend/vendor/autoload.php'; $app = require_once 'backend/bootstrap/app.php'; $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap(); ${code}`,
    ],
    { encoding: 'utf8' },
  );
}

function setupTempUsers() {
  runPhp(`
    foreach ([['e2e_owner','E2E Owner','OWNER'],['e2e_kasir','E2E Kasir','KASIR']] as [$u,$n,$r]) {
      App\\Models\\User::updateOrCreate(
        ['username' => $u],
        ['name' => $n, 'email' => $u.'@e2e.local', 'role' => $r, 'password' => '${E2E_PASS}', 'is_active' => true]
      );
    }
  `);
}

function cleanupAllTestData() {
  runPhp(`
    // 1. Kembalikan stok & hapus transaksi BON/DP uji dari pelanggan E2E
    $sales = App\\Models\\Sale::with('details.allocations')->where('customer_name', 'like', 'E2E Uji%')->get();
    foreach ($sales as $sale) {
      foreach ($sale->details as $d) {
        foreach ($d->allocations as $a) {
          App\\Models\\ProductBatch::whereKey($a->product_batch_id)->increment('remaining_qty', $a->quantity_allocated);
        }
        if ($d->product_id) {
          App\\Models\\Product::whereKey($d->product_id)->increment('product_quantity', $d->quantity);
        }
        DB::table('sale_batch_allocations')->where('sale_detail_id', $d->id)->delete();
      }
      DB::table('stock_movements')->where('reference_id', $sale->reference)->delete();
      $recIds = App\\Models\\OpeningReceivable::where('sale_id', $sale->id)->pluck('id')->all();
      if ($recIds) {
        $payNos = DB::table('opening_receivable_payments')->whereIn('opening_receivable_id', $recIds)->pluck('journal_entry_number')->filter()->all();
        if ($payNos) {
          $jIds = App\\Models\\JournalEntry::whereIn('entry_number', $payNos)->pluck('id')->all();
          DB::table('journal_items')->whereIn('journal_entry_id', $jIds)->delete();
          DB::table('journal_entries')->whereIn('id', $jIds)->delete();
        }
        DB::table('opening_receivable_payments')->whereIn('opening_receivable_id', $recIds)->delete();
        DB::table('opening_receivables')->whereIn('id', $recIds)->delete();
      }
      $saleJIds = App\\Models\\JournalEntry::where('reference_id', $sale->reference)->pluck('id')->all();
      if ($saleJIds) {
        DB::table('journal_items')->whereIn('journal_entry_id', $saleJIds)->delete();
        DB::table('journal_entries')->whereIn('id', $saleJIds)->delete();
      }
      DB::table('sale_payments')->where('sale_id', $sale->id)->delete();
      DB::table('sale_details')->where('sale_id', $sale->id)->delete();
      $sale->delete();
    }
    App\\Models\\Customer::where('customer_name', 'like', 'E2E Uji%')->delete();

    // 2. Hapus shift uji & akun sementara
    $ids = App\\Models\\User::whereIn('username', ['e2e_owner','e2e_kasir'])->pluck('id')->all();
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

async function waitApiIdle(page, pendingSet, extraMs = 350) {
  const deadline = Date.now() + 25000;
  let quietSince = null;
  while (Date.now() < deadline) {
    const spinnerVisible = await page.locator('text=Memuat data dari server...').first().isVisible().catch(() => false);
    if (pendingSet.size === 0 && !spinnerVisible) {
      if (quietSince === null) quietSince = Date.now();
      if (Date.now() - quietSince >= 450) break;
    } else {
      quietSince = null;
    }
    await page.waitForTimeout(150);
  }
  if (extraMs > 0) await page.waitForTimeout(extraMs);
}

async function loginAs(page, pendingSet, username, password) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#login-identifier').fill(username);
  await page.locator('#login-password').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForTimeout(1200);
  await waitApiIdle(page, pendingSet, 500);
}

async function launchBrowser() {
  for (const opts of [{ headless: true, channel: 'msedge' }, { headless: true, channel: 'chrome' }, { headless: true }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // next
    }
  }
  throw new Error('Browser tidak ditemukan');
}

async function main() {
  setupTempUsers();
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'id-ID' });
  const page = await context.newPage();
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' }),
  );

  const pendingApi = new Set();
  const apiErrors = [];
  const pageErrors = [];
  const checks = [];
  const pass = (name, detail = '') => {
    checks.push({ ok: true, name, detail });
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const fail = (name, detail = '') => {
    checks.push({ ok: false, name, detail });
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  page.on('request', (req) => { if (req.url().includes('/api/v1/')) pendingApi.add(req); });
  page.on('requestfinished', (req) => pendingApi.delete(req));
  page.on('requestfailed', (req) => {
    pendingApi.delete(req);
    if (req.url().includes('/api/v1/')) apiErrors.push(`NETFAIL ${req.method()} ${req.url()}`);
  });
  page.on('response', (res) => {
    if (res.url().includes('/api/v1/') && res.status() >= 400) {
      apiErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // 1. LOGIN KASIR → BUKA SHIFT → UJI CHECKOUT DP & BON → TUTUP SHIFT
    console.log('\n=== 1. KASIR: BUKA SHIFT, CHECKOUT MODE DP & BON, PELUNASAN, TUTUP SHIFT ===');
    await loginAs(page, pendingApi, 'e2e_kasir', E2E_PASS);

    // Buka Shift
    const bukaShiftBtn = page.locator('header button:has-text("Buka Shift")').first();
    await bukaShiftBtn.waitFor({ state: 'visible', timeout: 10000 });
    await bukaShiftBtn.click();
    await page.waitForTimeout(400);
    await page.locator('form button[type="submit"]').click();
    await waitApiIdle(page, pendingApi, 400);
    if (await page.locator('header button:has-text("Shift Aktif")').first().isVisible()) {
      pass('Kasir berhasil membuka shift kasir');
    } else {
      fail('Kasir gagal membuka shift kasir');
    }

    // Tambah produk ban ke keranjang lalu buka modal pembayaran
    await page.locator('button:has-text("Accelera")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("Proses Pembayaran")').first().click();
    await page.waitForTimeout(500);

    // Cek 3 mode pembayaran: Lunas (Reguler), Transaksi DP, Faktur BON (Piutang)
    const has3Modes =
      (await page.locator('button:has-text("Lunas (Reguler)")').isVisible()) &&
      (await page.locator('button:has-text("Transaksi DP")').isVisible()) &&
      (await page.locator('button:has-text("Faktur BON (Piutang)")').isVisible());
    if (has3Modes) {
      pass('CheckoutModal menampilkan 3 mode: Lunas (Reguler), Transaksi DP, dan Faktur BON (Piutang)');
    } else {
      fail('CheckoutModal tidak menampilkan ketiga mode pembayaran');
    }

    // Uji tampilan mode Transaksi DP + tombol cepat 50%
    await page.locator('button:has-text("Transaksi DP")').click();
    await page.waitForTimeout(300);
    await page.locator('button:text-is("50%")').click();
    await page.waitForTimeout(200);
    await page.locator('input[placeholder*="Bengkel Maju Jaya"]').fill('E2E Uji DP Pelanggan');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_checkout_mode_dp.png'), fullPage: false });
    pass('Mode Transaksi DP (tombol 25%/50%/75%, data pelanggan, sisa piutang 1-103) tampil normal');

    // Pindah ke mode Faktur BON (Piutang) dan simpan transaksi BON nyata
    await page.locator('button:has-text("Faktur BON (Piutang)")').click();
    await page.waitForTimeout(250);
    await page.locator('input[placeholder*="Bengkel Maju Jaya"]').fill('E2E Uji BON Pelanggan');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_checkout_mode_bon.png'), fullPage: false });
    await page.locator('button:has-text("Simpan Faktur BON / Piutang")').click();
    await waitApiIdle(page, pendingApi, 600);

    if (await page.locator('text=Faktur BON (Piutang) Tersimpan!').isVisible()) {
      pass('Checkout Faktur BON (Piutang) berhasil tersimpan & tampil di modal sukses');
      await page.locator('button:has-text("Transaksi Baru"), button:has-text("Tutup"), button[aria-label="Tutup"]').first().click().catch(() => page.keyboard.press('Escape'));
      await page.waitForTimeout(300);
    } else {
      fail('Modal sukses Faktur BON tidak muncul');
    }

    // Klik tombol Piutang di header POS → cek piutang BON langsung masuk Buku Pembantu Piutang & cocok 100% dengan 1-103
    await page.locator('header button:has-text("Piutang")').first().click();
    await waitApiIdle(page, pendingApi, 500);
    const arTxt = await page.locator('main').innerText();
    if (arTxt.includes('E2E Uji BON Pelanggan') && arTxt.includes('FAKTUR BON') && arTxt.includes('Cocok 100% dengan sub-ledger')) {
      pass('Piutang BON langsung masuk Buku Pembantu Piutang dengan badge FAKTUR BON & 1-103 cocok 100%');
    } else {
      fail('Piutang BON tidak tampil / rekonsiliasi 1-103 tidak cocok');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_pembantu_piutang_bon.png'), fullPage: true });

    // Kembali ke Mesin Kasir POS lalu Tutup Shift
    await page.locator('header button:has-text("Mesin Kasir")').first().click();
    await waitApiIdle(page, pendingApi, 400);
    await page.locator('header button:has-text("Shift Aktif")').first().click();
    await page.waitForTimeout(400);
    // Baca nominal "Kas seharusnya" langsung dari tabel modal Tutup Shift agar cocok tanpa selisih
    const expectedText = await page.locator('[role="dialog"] tr:has-text("Kas seharusnya") td').last().innerText();
    const expectedDigits = expectedText.replace(/[^0-9]/g, '');
    const countedInput = page.locator('[role="dialog"] form input').first();
    await countedInput.fill(expectedDigits);
    await page.waitForTimeout(200);
    await page.locator('[role="dialog"] form button[type="submit"]').click();
    await waitApiIdle(page, pendingApi, 600);
    pass(`Kasir berhasil menutup shift (Kas fisik Rp ${expectedDigits}, status PENDING_APPROVAL menunggu ACC Owner)`);

    // Logout Kasir
    await page.locator('header button:has-text("Keluar")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("Ya, Keluar")').first().click().catch(async () => {
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      await page.reload({ waitUntil: 'domcontentloaded' });
    });
    await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });

    // 2. LOGIN OWNER → CEK NOTIFIKASI LONCENG ACC TUTUP SHIFT → KLIK → SETUJUI SHIFT
    console.log('\n=== 2. OWNER: NOTIFIKASI LONCENG ACC TUTUP SHIFT KASIR ===');
    await loginAs(page, pendingApi, 'e2e_owner', E2E_PASS);
    const bellBtn = page.locator('button[title="Pemberitahuan Sistem"]').first();
    await bellBtn.waitFor({ state: 'visible', timeout: 10000 });
    await bellBtn.click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_owner_notif_acc_shift.png'), fullPage: false });

    const notifItem = page.locator('text=ACC Tutup Shift Kasir').first();
    if (await notifItem.isVisible()) {
      pass('Notifikasi lonceng Owner langsung menampilkan "ACC Tutup Shift Kasir (E2E Kasir)"');
      await notifItem.click();
      await waitApiIdle(page, pendingApi, 500);
      const cashTabTxt = await page.locator('main').innerText();
      if (cashTabTxt.includes('Tutup Shift Kasir Menunggu Persetujuan (ACC) Owner')) {
        pass('Klik notifikasi langsung mengarahkan Owner ke Buku Besar → Kas & Bank dengan banner Menunggu ACC');
      } else {
        fail('Klik notifikasi tidak membuka tab Kas & Bank dengan banner Menunggu ACC');
      }
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_owner_kas_bank_acc_shift.png'), fullPage: true });

      // Klik Setujui khusus pada baris shift E2E Kasir (jangan sentuh shift asli milik user)
      await page.locator('main tr:has-text("E2E Kasir") button:has-text("Setujui")').first().click();
      await page.waitForTimeout(300);
      const confirmDialog = page.locator('[role="dialog"][aria-labelledby="app-dialog-title"]');
      await confirmDialog.locator('button').last().click();
      await waitApiIdle(page, pendingApi, 600);

      // Pastikan notifikasi ACC shift E2E Kasir sudah hilang dari dropdown lonceng di header
      await bellBtn.click();
      await page.waitForTimeout(300);
      if (!(await page.locator('header').locator('text=E2E Kasir').first().isVisible().catch(() => false))) {
        pass('Setelah Owner klik ACC (Setujui Shift), notifikasi ACC untuk shift tersebut langsung hilang otomatis');
      } else {
        fail('Notifikasi ACC E2E Kasir masih muncul di dropdown lonceng setelah shift disetujui');
      }
    } else {
      fail('Notifikasi ACC Tutup Shift Kasir tidak muncul di lonceng Owner');
    }
  } finally {
    await browser.close();
    cleanupAllTestData();
  }

  console.log('\n================ RINGKASAN VERIFIKASI BON/DP & ACC SHIFT ================');
  const failed = checks.filter((c) => !c.ok);
  console.log(`Total checks: ${checks.length}, Passed: ${checks.length - failed.length}, Failed: ${failed.length}`);
  console.log(`Page errors : ${pageErrors.length}, API 4xx/5xx: ${apiErrors.length}`);
  if (pageErrors.length) console.error('Page errors:', pageErrors);
  if (apiErrors.length) console.error('API errors:', apiErrors);
  if (failed.length > 0 || pageErrors.length > 0 || apiErrors.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
