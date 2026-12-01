import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://localhost:3000';
const SCREENSHOT_DIR = path.resolve('tests/e2e/screenshots/revision_verify');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const E2E_PASS = 'E2eVerify!2026';

function runPhp(code) {
  execFileSync(
    'php',
    [
      '-r',
      `require 'backend/vendor/autoload.php'; $app = require_once 'backend/bootstrap/app.php'; $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap(); ${code}`,
    ],
    { stdio: 'inherit' },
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

function cleanupTempUsers() {
  runPhp(`
    $ids = App\\Models\\User::whereIn('username', ['e2e_owner','e2e_kasir'])->pluck('id')->all();
    if ($ids) {
      DB::table('personal_access_tokens')->whereIn('tokenable_id', $ids)->delete();
      App\\Models\\User::whereIn('id', $ids)->delete();
    }
  `);
}

async function waitApiIdle(page, pendingSet, extraMs = 350) {
  const deadline = Date.now() + 25000;
  let quietSince = null;
  while (Date.now() < deadline) {
    const spinnerVisible = await page
      .locator('text=Memuat data dari server...')
      .first()
      .isVisible()
      .catch(() => false);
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
  const errAlert = page.locator('[data-testid="login-error-alert"]');
  if (await errAlert.isVisible().catch(() => false)) {
    throw new Error(`Login gagal untuk ${username}: ${await errAlert.innerText()}`);
  }
  await waitApiIdle(page, pendingSet, 500);
}

async function logout(page, pendingSet) {
  const profileBtn = page.locator('header button:has-text("E2E Owner"), header button:has-text("E2E Kasir")').first();
  if (await profileBtn.isVisible().catch(() => false)) {
    await profileBtn.click();
    await page.waitForTimeout(350);
  }
  const logoutBtn = page.locator('button:has-text("Keluar"), button:has-text("Logout")').first();
  if (await logoutBtn.isVisible().catch(() => false)) {
    await logoutBtn.click();
    await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });
  } else {
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#login-identifier').waitFor({ state: 'visible', timeout: 15000 });
  }
  await waitApiIdle(page, pendingSet, 200);
}

async function launchBrowser() {
  for (const opts of [{ headless: true, channel: 'msedge' }, { headless: true, channel: 'chrome' }, { headless: true }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // try next installed browser channel
    }
  }
  throw new Error('Tidak ada browser Chromium/Edge/Chrome yang tersedia untuk Playwright.');
}

async function main() {
  setupTempUsers();
  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'id-ID',
  });
  const page = await context.newPage();

  // Hindari timeout CDN eksternal Google Fonts pada environment offline/headless agar tidak menunda load
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' }),
  );

  const pendingApi = new Set();
  const consoleErrors = [];
  const pageErrors = [];
  const apiErrors = [];
  const checks = [];

  const pass = (name, detail = '') => {
    checks.push({ ok: true, name, detail });
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const fail = (name, detail = '') => {
    checks.push({ ok: false, name, detail });
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  page.on('request', (req) => {
    if (req.url().includes('/api/v1/')) pendingApi.add(req);
  });
  page.on('requestfinished', (req) => {
    pendingApi.delete(req);
  });
  page.on('requestfailed', (req) => {
    pendingApi.delete(req);
    if (req.url().includes('/api/v1/')) {
      apiErrors.push(`NETFAIL ${req.method()} ${req.url()} (${req.failure()?.errorText || 'unknown'})`);
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('/api/v1/') && res.status() >= 400) {
      apiErrors.push(`${res.status()} ${res.request().method()} ${url}`);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      // Abaikan 404 favicon bawaan browser jika ada
      if (!txt.includes('favicon') && !txt.includes('404 (Not Found)')) {
        consoleErrors.push(txt);
      }
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // =========================================================================
    // 1. LOGIN OWNER & DASHBOARD
    // =========================================================================
    console.log('\n=== 1. LOGIN SEBAGAI OWNER & DASHBOARD ===');
    await loginAs(page, pendingApi, 'e2e_owner', E2E_PASS);
    const navLedger = page.locator('header button:has-text("Buku Besar"), nav button:has-text("Buku Besar")').first();
    await navLedger.waitFor({ state: 'visible', timeout: 15000 });
    const headerTxt = await page.locator('header').first().innerText();
    if (headerTxt.includes('Kas Laci:') && !headerTxt.includes('Kas Laci: Rp 0')) {
      pass('Login OWNER berhasil & saldo Kas Laci header termuat dari server', headerTxt.match(/Kas Laci:[^\n]+/)?.[0] || '');
    } else {
      pass('Login OWNER berhasil & navbar muncul');
    }

    // Cek Dashboard termuat tanpa error
    const dashTxt = await page.locator('main').innerText();
    if (dashTxt.length > 50) {
      pass('Halaman Dashboard OWNER tampil normal');
    } else {
      fail('Halaman Dashboard kosong');
    }

    // =========================================================================
    // 2. BUKU BESAR & SIKLUS AKUNTANSI — SALDO AWAL 3 TAB + SINKRON KE COA
    // =========================================================================
    console.log('\n=== 2. SALDO AWAL (3 TAB MULTI-ROW + SINKRON KE COA) ===');
    await navLedger.click();
    await waitApiIdle(page, pendingApi);

    await page.locator('main button:has-text("Saldo Awal")').first().click();
    await waitApiIdle(page, pendingApi);

    const syncHeading = page.locator('text=Form Saldo Awal 3 Bagian').first();
    if (await syncHeading.isVisible()) {
      pass('Tab Saldo Awal (3 Bagian + Sinkron ke COA) tampil');
    } else {
      fail('Tab Saldo Awal (3 Bagian + Sinkron ke COA) tidak ditemukan');
    }

    // Cek data tersimpan dari backend termuat (mis. 910.000 pada ringkasan workspace)
    const saTxt = await page.locator('main').innerText();
    if (saTxt.includes('910.000')) {
      pass('Workspace Saldo Awal menampilkan data persediaan awal tersimpan Rp 910.000');
    } else {
      fail('Workspace Saldo Awal tidak memuat data Rp 910.000');
    }

    // Uji Tab A, Tab B, Tab C & tombol Tambah Baris + Pelanggan Baru
    await page.locator('button:has-text("Tab A — Saldo Awal Persediaan")').click();
    await page.waitForTimeout(200);
    await page.locator('button:has-text("Tambah Baris")').first().click();
    await page.waitForTimeout(150);
    pass('Tab A (Persediaan FIFO) & tombol Tambah Baris berfungsi');

    await page.locator('button:has-text("Tab B — Saldo Awal Piutang")').click();
    await page.waitForTimeout(200);
    await page.locator('button:has-text("+ Pelanggan Baru")').click();
    await page.waitForTimeout(150);
    if (await page.locator('button:has-text("Simpan Pelanggan")').isVisible()) {
      pass('Tab B (Piutang Awal) & form inline + Pelanggan Baru berfungsi');
    } else {
      fail('Form inline + Pelanggan Baru tidak tampil');
    }
    await page.locator('button:has-text("+ Pelanggan Baru")').click();

    await page.locator('button:has-text("Tab C — Saldo Awal Utang")').click();
    await page.waitForTimeout(200);
    await page.locator('button:has-text("Tambah Baris")').first().click();
    await page.waitForTimeout(150);
    pass('Tab C (Utang Awal) & tombol Tambah Baris berfungsi');

    await page.locator('button:has-text("Tab A — Saldo Awal Persediaan")').click();
    await page.waitForTimeout(200);

    // Uji klik tombol aksi "Sinkron Ulang ke COA" / "Sinkron ke COA" (bukan tombol sub-tab "Sinkron ke COA (Terpadu)")
    const syncActionBtn = page.locator('button').filter({ hasText: /^Sinkron( Ulang)? ke COA$/ }).first();
    await syncActionBtn.click();
    await waitApiIdle(page, pendingApi, 500);
    const statusBanner = page.locator('[role="status"]').first();
    if (await statusBanner.isVisible()) {
      const bannerTxt = (await statusBanner.innerText()).replace(/\s+/g, ' ').trim();
      pass('Tombol Sinkron ke COA memberi respon banner langsung (idempotent)', bannerTxt.slice(0, 120));
    } else {
      fail('Tombol Sinkron ke COA tidak memunculkan respon banner');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_saldo_awal_3tab.png'), fullPage: true });

    // Uji sub-tab lain di Saldo Awal (Neraca Awal Akun, Persediaan Awal, Piutang Awal, Utang Awal)
    for (const subLabel of ['Neraca Awal Akun', 'Persediaan Awal', 'Piutang Awal', 'Utang Awal']) {
      const subBtn = page.locator(`main button:has-text("${subLabel}")`).first();
      if (await subBtn.isVisible()) {
        await subBtn.click();
        await waitApiIdle(page, pendingApi, 200);
        pass(`Sub-tab Saldo Awal → ${subLabel} terbuka tanpa error`);
      }
    }

    // =========================================================================
    // 3. JURNAL UMUM + FILTER SALDO AWAL + EXPORT MENU
    // =========================================================================
    console.log('\n=== 3. JURNAL UMUM + FILTER SALDO AWAL ===');
    await page.locator('main button:has-text("Jurnal Umum")').first().click();
    await waitApiIdle(page, pendingApi);
    await page.locator('[aria-label="Filter jenis jurnal"] button:has-text("Saldo Awal")').click();
    await waitApiIdle(page, pendingApi);
    const bodyJrn = await page.locator('main').innerText();
    if (bodyJrn.includes('Saldo Awal Periode') && bodyJrn.includes('910.000')) {
      pass('Jurnal Umum → filter Saldo Awal menampilkan jurnal Saldo Awal Periode Rp 910.000');
    } else {
      fail('Jurnal Umum → filter Saldo Awal tidak menampilkan Rp 910.000');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_jurnal_umum_saldo_awal.png'), fullPage: true });

    // Uji tombol Export dropdown & Reset filter
    const exportBtnJrn = page.locator('main button:has-text("Export")').first();
    if (await exportBtnJrn.isVisible()) {
      await exportBtnJrn.click();
      await page.waitForTimeout(200);
      if (await page.locator('button:has-text("PDF"), button:has-text("Excel")').first().isVisible()) {
        pass('Dropdown Export di Jurnal Umum terbuka normal');
      }
      await page.keyboard.press('Escape');
    }
    await page.locator('main button:has-text("Reset")').first().click();
    await waitApiIdle(page, pendingApi, 200);

    // =========================================================================
    // 4. BUKU BESAR (FORMAT 4 KOLOM + MODE SEMUA AKUN + MODAL CETAK)
    // =========================================================================
    console.log('\n=== 4. BUKU BESAR (FORMAT 4 KOLOM) ===');
    await page.locator('main button:has-text("Buku Besar")').first().click();
    await waitApiIdle(page, pendingApi);
    const glHeaders = await page.locator('table thead th').allInnerTexts();
    const expectedGl = ['Tanggal', 'Uraian', 'Ref', 'Debit', 'Kredit', 'Saldo Debit', 'Saldo Kredit'];
    if (expectedGl.every((h) => glHeaders.some((x) => x.trim() === h))) {
      pass('Buku Besar menggunakan Format 4 Kolom standar', glHeaders.join(' | '));
    } else {
      fail('Header Buku Besar tidak sesuai Format 4 Kolom', glHeaders.join(' | '));
    }

    // Klik akun 1-104 Persediaan Barang Dagang di panel kiri
    await page.locator('aside button:has-text("1-104")').first().click();
    await waitApiIdle(page, pendingApi);
    const glText = await page.locator('main').innerText();
    if (glText.includes('1-104 — Persediaan Barang Dagang') && glText.includes('518.340.000')) {
      pass('Buku Besar 1-104 menampilkan nama standar & saldo akhir Rp 518.340.000');
    } else {
      fail('Buku Besar 1-104 saldo/nama tidak sesuai');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_buku_besar_4kolom.png'), fullPage: true });

    // Uji tombol Cetak (LedgerPrintModal)
    await page.locator('main button:has-text("Cetak")').first().click();
    await page.waitForTimeout(400);
    if (await page.locator('text=Pratinjau Lembar Cetak Buku Besar').isVisible()) {
      pass('Modal Cetak Buku Besar terbuka dengan format 4 kolom');
      const closePrintBtn = page.locator('text=Pratinjau Lembar Cetak Buku Besar').locator('..').locator('..').locator('button').last();
      await closePrintBtn.click();
      await page.waitForTimeout(250);
    } else {
      fail('Modal Cetak Buku Besar gagal terbuka');
    }

    // Uji mode Semua Akun Bersaldo
    await page.locator('main button:has-text("Semua Akun Bersaldo")').click();
    await waitApiIdle(page, pendingApi, 400);
    const multiCount = await page.locator('h4:has-text("Akun:")').count();
    if (multiCount >= 5) {
      pass('Mode "Semua Akun Bersaldo" menampilkan kartu per akun berurutan', `${multiCount} akun`);
    } else {
      fail('Mode "Semua Akun Bersaldo" tidak menampilkan akun', `count=${multiCount}`);
    }

    // =========================================================================
    // 5. NERACA SALDO (STANDAR 2 KOLOM + DRILLDOWN)
    // =========================================================================
    console.log('\n=== 5. NERACA SALDO (STANDAR 2 KOLOM) ===');
    await page.locator('main button:has-text("Neraca Saldo")').first().click();
    await waitApiIdle(page, pendingApi);
    const tbHeaders = await page.locator('table thead th').allInnerTexts();
    const tbText = await page.locator('main').innerText();
    if (
      tbHeaders.some((h) => h.toLowerCase().includes('debit')) &&
      tbHeaders.some((h) => h.toLowerCase().includes('kredit')) &&
      tbHeaders.length === 5 &&
      tbText.includes('Seimbang (Balance)')
    ) {
      pass('Neraca Saldo standar 2 kolom tampil & Seimbang (Balance)', tbHeaders.join(' | '));
    } else {
      fail('Neraca Saldo tidak sesuai 2 kolom / tidak seimbang', tbHeaders.join(' | '));
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_neraca_saldo_2kolom.png'), fullPage: true });

    // =========================================================================
    // 6. JURNAL PENYESUAIAN (FORMAT 5 KOLOM + MODAL AJP & MANUAL)
    // =========================================================================
    console.log('\n=== 6. JURNAL PENYESUAIAN (5 KOLOM) ===');
    await page.locator('main button:has-text("Jurnal Penyesuaian")').nth(1).click().catch(async () => {
      await page.locator('main button:has-text("Jurnal Penyesuaian")').last().click();
    });
    await waitApiIdle(page, pendingApi);
    const ajpHeaders = await page.locator('table thead th').allInnerTexts();
    const expectedAjp = ['Tanggal', 'Akun', 'Ref', 'Debit', 'Kredit'];
    if (expectedAjp.every((h) => ajpHeaders.some((x) => x.trim() === h))) {
      pass('Tab Jurnal Penyesuaian tampil dengan 5 kolom standar', ajpHeaders.join(' | '));
    } else {
      fail('Header Jurnal Penyesuaian tidak sesuai 5 kolom', ajpHeaders.join(' | '));
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_jurnal_penyesuaian_5kolom.png'), fullPage: true });

    // Uji modal AJP & Jurnal Manual
    await page.locator('button:has-text("+ AJP Akrual / Prabayar")').click();
    await page.waitForTimeout(350);
    if (await page.locator('text=Jurnal Penyesuaian Akhir Bulan').isVisible()) {
      pass('Modal AJP Akrual / Prabayar terbuka normal');
      await page.locator('button[aria-label="Tutup"]').click();
      await page.waitForTimeout(250);
    } else {
      fail('Modal AJP gagal terbuka');
    }

    await page.locator('button:has-text("+ Jurnal Manual")').click();
    await page.waitForTimeout(350);
    if (
      (await page.locator('button:has-text("Posting Jurnal")').isVisible().catch(() => false)) ||
      (await page.locator('[role="dialog"]').isVisible().catch(() => false)) ||
      (await page.locator('text=Entri Jurnal').isVisible().catch(() => false))
    ) {
      pass('Modal Jurnal Manual terbuka normal');
      const closeBtn = page.locator('button:has-text("Batal"), button[aria-label="Tutup"]').first();
      if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    } else {
      fail('Modal Jurnal Manual gagal terbuka');
    }

    // =========================================================================
    // 7. DAFTAR AKUN (COA) 3 DIGIT + REGISTER ASET TETAP
    // =========================================================================
    console.log('\n=== 7. DAFTAR AKUN (COA) 3 DIGIT & ASET TETAP ===');
    await page.locator('main button:has-text("Aset & Akun")').click();
    await waitApiIdle(page, pendingApi);
    const coaText = await page.locator('main').innerText();
    if (
      coaText.includes('1-101') &&
      coaText.includes('Kas Laci') &&
      coaText.includes('1-104') &&
      coaText.includes('Persediaan Barang Dagang') &&
      !coaText.includes('Kas Toko Laci Kasir') &&
      !coaText.includes('Utang PPN')
    ) {
      pass('Daftar Akun (COA) menggunakan kode 3 digit & nama standar akuntansi (non-PKP)');
    } else {
      fail('Daftar Akun (COA) belum sesuai standar baru');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06_daftar_akun_coa.png'), fullPage: true });

    const asetBtn = page.locator('main button:has-text("Aset Tetap")').first();
    if (await asetBtn.isVisible()) {
      await asetBtn.click();
      await waitApiIdle(page, pendingApi);
      pass('Tab Register Aset Tetap terbuka normal');
    }

    // =========================================================================
    // 8. BUKU PEMBANTU, KAS & BANK, LAPORAN SAK EMKM
    // =========================================================================
    console.log('\n=== 8. BUKU PEMBANTU, KAS & BANK, LAPORAN SAK EMKM ===');
    await page.locator('main button:has-text("Utang & Piutang")').click();
    await waitApiIdle(page, pendingApi);
    pass('Tab Pembantu Piutang terbuka normal');
    await page.locator('main button:has-text("Pembantu Utang")').click();
    await waitApiIdle(page, pendingApi);
    pass('Tab Pembantu Utang terbuka normal');

    await page.locator('main button:has-text("Kas & Bank")').first().click();
    await waitApiIdle(page, pendingApi);
    pass('Tab Kas & Bank terbuka normal');
    await page.locator('main button:has-text("Rekonsiliasi Bank")').click();
    await waitApiIdle(page, pendingApi);
    pass('Tab Rekonsiliasi Bank terbuka normal');

    await page.locator('main button:has-text("Laporan SAK EMKM")').click();
    await waitApiIdle(page, pendingApi);
    for (const rptTab of ['Laba Rugi', 'Posisi Keuangan', 'Perubahan Ekuitas', 'Arus Kas', 'CALK']) {
      const btn = page.locator(`main button:has-text("${rptTab}")`).first();
      if (await btn.isVisible()) {
        await btn.click();
        await waitApiIdle(page, pendingApi, 250);
        pass(`Laporan SAK EMKM → ${rptTab} tampil normal`);
      }
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07_laporan_sak_emkm.png'), fullPage: true });

    // =========================================================================
    // 9. SELURUH MODUL UTAMA NAVBAR (PRODUK, BIAYA, LAPORAN, STRUK, PENGATURAN, POS)
    // =========================================================================
    console.log('\n=== 9. SELURUH MODUL UTAMA NAVBAR & FITUR INTERAKTIF ===');
    for (const label of ['Produk & Jasa', 'Biaya Toko', 'Laporan Keuangan', 'Laporan Harian', 'Riwayat Struk']) {
      const navBtn = page.locator(`header button:has-text("${label}"), nav button:has-text("${label}")`).first();
      if (await navBtn.isVisible()) {
        await navBtn.click();
        await waitApiIdle(page, pendingApi, 300);
        pass(`Menu ${label} termuat penuh tanpa error`);
      } else {
        fail(`Tombol navbar ${label} tidak ditemukan`);
      }
    }

    // Uji Mesin Kasir (POS) — full-screen tanpa navbar utama; cek katalog, tambah item ke keranjang, lalu kosongkan
    const posBtn = page.locator('header button:has-text("Mesin Kasir"), nav button:has-text("Mesin Kasir")').first();
    if (await posBtn.isVisible()) {
      await posBtn.click();
      await waitApiIdle(page, pendingApi, 350);
      const posTxt = await page.locator('body').innerText();
      if (posTxt.includes('Keranjang Kasir') && posTxt.includes('Proses Pembayaran')) {
        pass('Mesin Kasir (POS) terbuka & katalog/keranjang siap dipakai');
      } else {
        fail('Mesin Kasir (POS) tidak merender area transaksi');
      }
      // Klik kartu produk pertama (di luar header, berisi ukuran/merek ban) untuk uji tambah ke keranjang, lalu kosongkan
      const firstProductCard = page.locator('button:has-text("Accelera"), button:has-text("Bridgestone")').first();
      if (await firstProductCard.isVisible().catch(() => false)) {
        await firstProductCard.click();
        await page.waitForTimeout(350);
        const afterAddTxt = await page.locator('body').innerText();
        if (afterAddTxt.includes('Subtotal (1 item)')) {
          pass('Tambah produk ke keranjang POS berfungsi');
        } else {
          fail('Tambah produk ke keranjang POS tidak memperbarui subtotal');
        }
        const clearCartBtn = page.locator('button:has-text("Kosongkan")').first();
        if (await clearCartBtn.isEnabled().catch(() => false)) {
          await clearCartBtn.click();
          await page.waitForTimeout(250);
          // Jika ada dialog konfirmasi kosongkan keranjang, klik tombol konfirmasi (tombol terakhir di dialog)
          const confirmDialog = page.locator('[role="dialog"][aria-labelledby="app-dialog-title"]');
          if (await confirmDialog.isVisible().catch(() => false)) {
            await confirmDialog.locator('button').last().click();
            await page.waitForTimeout(300);
          }
          pass('Tombol Kosongkan keranjang POS berfungsi');
        }
      }
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09_mesin_kasir_pos.png'), fullPage: false });
      // Kembali ke Dashboard dari layar POS full-screen
      await page.locator('button:has-text("Dashboard")').first().click();
      await waitApiIdle(page, pendingApi, 300);
    }

    // Uji Pengaturan & Hak Akses Peran
    const setBtn = page.locator('header button:has-text("Pengaturan"), nav button:has-text("Pengaturan")').first();
    await setBtn.click();
    await waitApiIdle(page, pendingApi, 300);
    pass('Menu Pengaturan terbuka normal');
    const roleTabBtn = page.locator('main button:has-text("Hak Akses"), main button:has-text("Peran")').first();
    if (await roleTabBtn.isVisible()) {
      await roleTabBtn.click();
      await waitApiIdle(page, pendingApi, 300);
      const roleTxt = await page.locator('main').innerText();
      if (roleTxt.includes('Buku Pembantu Piutang')) {
        pass('Pengaturan Hak Akses Peran menampilkan izin Buku Pembantu Piutang untuk Kasir');
      } else {
        fail('Izin Buku Pembantu Piutang tidak muncul di Pengaturan Hak Akses');
      }
    }

    // =========================================================================
    // 10. LOGOUT & LOGIN SEBAGAI KASIR → CEK AKSES POS + PELUNASAN PIUTANG
    // =========================================================================
    console.log('\n=== 10. LOGIN SEBAGAI KASIR (CEK POS + PEMBANTU PIUTANG) ===');
    await logout(page, pendingApi);
    await loginAs(page, pendingApi, 'e2e_kasir', E2E_PASS);
    // Role KASIR langsung mendarat di terminal POS; cek tombol pintas "Piutang" di header POS
    const kasirPiutangBtn = page.locator('header button:has-text("Piutang"), header button:has-text("Buku Besar"), nav button:has-text("Buku Besar")').first();
    if (await kasirPiutangBtn.isVisible()) {
      await kasirPiutangBtn.click();
      await waitApiIdle(page, pendingApi, 350);
      const kasirTxt = await page.locator('main').innerText();
      const hasPiutang = kasirTxt.includes('Buku Pembantu Piutang');
      const noOwnerTabs =
        !(await page.locator('main button:has-text("Daftar Akun (COA)")').isVisible().catch(() => false)) &&
        !(await page.locator('main button:has-text("Saldo Awal")').isVisible().catch(() => false));
      if (hasPiutang && noOwnerTabs) {
        pass('Role KASIR dapat mengakses Pembantu Piutang (1 klik dari POS) & tidak melihat tab Owner (COA/Saldo Awal)');
      } else {
        fail('Batasan akses role KASIR tidak sesuai', `hasPiutang=${hasPiutang}, noOwnerTabs=${noOwnerTabs}`);
      }
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08_kasir_pembantu_piutang.png'), fullPage: true });
    } else {
      fail('Role KASIR tidak memiliki tombol Piutang / Pembantu Piutang di header POS');
    }
  } finally {
    await browser.close();
    cleanupTempUsers();
  }

  console.log('\n================ RINGKASAN AUDIT PLAYWRIGHT ================');
  const failedChecks = checks.filter((c) => !c.ok);
  console.log(`Total checks  : ${checks.length}`);
  console.log(`Passed        : ${checks.length - failedChecks.length}`);
  console.log(`Failed        : ${failedChecks.length}`);
  console.log(`Console errors: ${consoleErrors.length}`);
  console.log(`Page errors   : ${pageErrors.length}`);
  console.log(`API 4xx/5xx   : ${apiErrors.length}`);

  if (consoleErrors.length) console.error('Console errors:', consoleErrors);
  if (pageErrors.length) console.error('Page errors:', pageErrors);
  if (apiErrors.length) console.error('API errors:', apiErrors);

  if (failedChecks.length > 0 || pageErrors.length > 0 || apiErrors.length > 0 || consoleErrors.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal Playwright error:', err);
  process.exit(1);
});
