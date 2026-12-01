<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Standarisasi kode akun COA menjadi format 3 digit (1-101, 1-102, dst.) dan nama akun
 * standar akuntansi SAK EMKM yang ringkas (tanpa label "Cabang 3", tanpa akun PPN karena non-PKP).
 *
 * Pemetaan bersifat bebas tabrakan (4 digit → 3 digit) dan mempertahankan `accounts.id`
 * sehingga seluruh referensi `journal_items.account_id` tetap utuh.
 */
return new class extends Migration
{
    /** @var array<string, array{code: string, name: string}> */
    public const MAP = [
        '1-1000' => ['code' => '1-101', 'name' => 'Kas Laci'],
        '1-1001' => ['code' => '1-102', 'name' => 'Bank BCA'],
        '1-1002' => ['code' => '1-103', 'name' => 'Piutang Usaha'],
        '1-2000' => ['code' => '1-104', 'name' => 'Persediaan Barang Dagang'],
        '1-1100' => ['code' => '1-105', 'name' => 'Beban Dibayar di Muka'],
        '1-3000' => ['code' => '1-201', 'name' => 'Peralatan Toko & Bengkel'],
        '1-3999' => ['code' => '1-202', 'name' => 'Akumulasi Penyusutan Peralatan'],
        '2-1000' => ['code' => '2-101', 'name' => 'Utang Usaha'],
        '2-1100' => ['code' => '2-102', 'name' => 'Beban Yang Masih Harus Dibayar'],
        '2-1004' => ['code' => '2-103', 'name' => 'Uang Muka Pelanggan'],
        '3-1000' => ['code' => '3-101', 'name' => 'Modal Pemilik'],
        '3-2000' => ['code' => '3-102', 'name' => 'Laba Ditahan'],
        '3-3000' => ['code' => '3-103', 'name' => 'Prive Pemilik'],
        '4-1000' => ['code' => '4-101', 'name' => 'Pendapatan Penjualan'],
        '4-1001' => ['code' => '4-102', 'name' => 'Pendapatan Jasa'],
        '4-2000' => ['code' => '4-103', 'name' => 'Pendapatan Surcharge EDC'],
        '4-3000' => ['code' => '4-201', 'name' => 'Pendapatan Bunga Bank'],
        '4-9000' => ['code' => '4-901', 'name' => 'Potongan Penjualan'],
        '4-9100' => ['code' => '4-902', 'name' => 'Retur Penjualan'],
        '5-1000' => ['code' => '5-101', 'name' => 'Harga Pokok Penjualan (HPP)'],
        '5-2000' => ['code' => '5-102', 'name' => 'Beban Selisih Persediaan'],
        '6-1000' => ['code' => '6-101', 'name' => 'Beban Gaji'],
        '6-1001' => ['code' => '6-102', 'name' => 'Beban Listrik, Air & Internet'],
        '6-1003' => ['code' => '6-103', 'name' => 'Beban Sewa'],
        '6-1004' => ['code' => '6-104', 'name' => 'Beban Transportasi & Pengiriman'],
        '6-1005' => ['code' => '6-105', 'name' => 'Beban Perlengkapan'],
        '6-1006' => ['code' => '6-106', 'name' => 'Beban Perawatan Peralatan'],
        '6-1007' => ['code' => '6-107', 'name' => 'Beban Konsumsi & Lembur'],
        '6-1008' => ['code' => '6-108', 'name' => 'Beban Pajak & Retribusi'],
        '6-1009' => ['code' => '6-109', 'name' => 'Beban Administrasi QRIS (MDR)'],
        '6-1010' => ['code' => '6-110', 'name' => 'Beban Selisih Kas'],
        '6-1011' => ['code' => '6-111', 'name' => 'Beban Penyusutan Peralatan'],
        '6-1012' => ['code' => '6-112', 'name' => 'Beban Administrasi Bank'],
    ];

    /** @var array<string, string> */
    private const STRING_CODE_COLUMNS = [
        'expense_categories' => 'default_account_code',
        'sale_payments' => 'account_code',
        'purchase_payments' => 'account_code',
        'opening_receivable_payments' => 'account_code',
        'receivable_payments' => 'account_code',
        'purchase_returns' => 'refund_account_code',
        'sales_bookings' => 'dp_account_code',
    ];

    public function up(): void
    {
        $now = now();

        if (Schema::hasTable('accounts')) {
            foreach (self::MAP as $oldCode => $target) {
                $oldRow = DB::table('accounts')->where('account_code', $oldCode)->first();
                if (! $oldRow) {
                    continue;
                }
                $newExists = DB::table('accounts')->where('account_code', $target['code'])->exists();
                if (! $newExists) {
                    DB::table('accounts')->where('id', $oldRow->id)->update([
                        'account_code' => $target['code'],
                        'account_name' => $target['name'],
                        'updated_at' => $now,
                    ]);
                }
            }
        }

        foreach (self::STRING_CODE_COLUMNS as $table => $column) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)) {
                continue;
            }
            foreach (self::MAP as $oldCode => $target) {
                DB::table($table)->where($column, $oldCode)->update([$column => $target['code']]);
            }
        }
    }

    public function down(): void
    {
        $now = now();

        if (Schema::hasTable('accounts')) {
            foreach (self::MAP as $oldCode => $target) {
                DB::table('accounts')->where('account_code', $target['code'])->update([
                    'account_code' => $oldCode,
                    'updated_at' => $now,
                ]);
            }
        }

        foreach (self::STRING_CODE_COLUMNS as $table => $column) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)) {
                continue;
            }
            foreach (self::MAP as $oldCode => $target) {
                DB::table($table)->where($column, $target['code'])->update([$column => $oldCode]);
            }
        }
    }
};
