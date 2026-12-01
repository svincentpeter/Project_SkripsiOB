<?php

namespace Database\Seeders;

use App\Models\Account;
use Illuminate\Database\Seeder;

class AccountCoaSeeder extends Seeder
{
    public function run(): void
    {
        // Standar Chart of Accounts (COA) SAK EMKM untuk usaha perdagangan & jasa non-PKP (tanpa PPN).
        // 2-103 dan 4-103 nonaktif sejak DP booking dan surcharge EDC dihapus; 1-103 aktif untuk Piutang Usaha.
        $accounts = [
            // 1-1xx: Aset Lancar
            ['account_code' => '1-101', 'account_name' => 'Kas Laci', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT'],
            ['account_code' => '1-102', 'account_name' => 'Bank BCA', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT'],
            ['account_code' => '1-103', 'account_name' => 'Piutang Usaha', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT', 'is_active' => true],
            ['account_code' => '1-104', 'account_name' => 'Persediaan Barang Dagang', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT'],
            ['account_code' => '1-105', 'account_name' => 'Beban Dibayar di Muka', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT'],
            // 1-2xx: Aset Tetap
            ['account_code' => '1-201', 'account_name' => 'Peralatan Toko & Bengkel', 'account_type' => 'ASSET', 'normal_balance' => 'DEBIT'],
            ['account_code' => '1-202', 'account_name' => 'Akumulasi Penyusutan Peralatan', 'account_type' => 'ASSET', 'normal_balance' => 'CREDIT'],
            // 2-1xx: Kewajiban (Liabilitas)
            ['account_code' => '2-101', 'account_name' => 'Utang Usaha', 'account_type' => 'LIABILITY', 'normal_balance' => 'CREDIT'],
            ['account_code' => '2-102', 'account_name' => 'Beban Yang Masih Harus Dibayar', 'account_type' => 'LIABILITY', 'normal_balance' => 'CREDIT'],
            ['account_code' => '2-103', 'account_name' => 'Uang Muka Pelanggan', 'account_type' => 'LIABILITY', 'normal_balance' => 'CREDIT', 'is_active' => false],
            // 3-1xx: Ekuitas
            ['account_code' => '3-101', 'account_name' => 'Modal Pemilik', 'account_type' => 'EQUITY', 'normal_balance' => 'CREDIT'],
            ['account_code' => '3-102', 'account_name' => 'Laba Ditahan', 'account_type' => 'EQUITY', 'normal_balance' => 'CREDIT'],
            // Prive: ekuitas bersaldo normal debit (pengurang ekuitas), tidak ditutup saat tutup buku bulanan.
            ['account_code' => '3-103', 'account_name' => 'Prive Pemilik', 'account_type' => 'EQUITY', 'normal_balance' => 'DEBIT'],
            // 4-xxx: Pendapatan
            ['account_code' => '4-101', 'account_name' => 'Pendapatan Penjualan', 'account_type' => 'REVENUE', 'normal_balance' => 'CREDIT'],
            ['account_code' => '4-102', 'account_name' => 'Pendapatan Jasa', 'account_type' => 'REVENUE', 'normal_balance' => 'CREDIT'],
            ['account_code' => '4-103', 'account_name' => 'Pendapatan Surcharge EDC', 'account_type' => 'REVENUE', 'normal_balance' => 'CREDIT', 'is_active' => false],
            ['account_code' => '4-201', 'account_name' => 'Pendapatan Bunga Bank', 'account_type' => 'REVENUE', 'normal_balance' => 'CREDIT'],
            ['account_code' => '4-901', 'account_name' => 'Potongan Penjualan', 'account_type' => 'REVENUE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '4-902', 'account_name' => 'Retur Penjualan', 'account_type' => 'REVENUE', 'normal_balance' => 'DEBIT'],
            // 5-xxx: Harga Pokok Penjualan (HPP)
            ['account_code' => '5-101', 'account_name' => 'Harga Pokok Penjualan (HPP)', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '5-102', 'account_name' => 'Beban Selisih Persediaan', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            // 6-xxx: Beban Operasional
            ['account_code' => '6-101', 'account_name' => 'Beban Gaji', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-102', 'account_name' => 'Beban Listrik, Air & Internet', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-103', 'account_name' => 'Beban Sewa', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-104', 'account_name' => 'Beban Transportasi & Pengiriman', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-105', 'account_name' => 'Beban Perlengkapan', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-106', 'account_name' => 'Beban Perawatan Peralatan', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-107', 'account_name' => 'Beban Konsumsi & Lembur', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-108', 'account_name' => 'Beban Pajak & Retribusi', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-109', 'account_name' => 'Beban Administrasi QRIS (MDR)', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-110', 'account_name' => 'Beban Selisih Kas', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-111', 'account_name' => 'Beban Penyusutan Peralatan', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
            ['account_code' => '6-112', 'account_name' => 'Beban Administrasi Bank', 'account_type' => 'EXPENSE', 'normal_balance' => 'DEBIT'],
        ];

        $existing = Account::pluck('account_code')->all();
        foreach ($accounts as $data) {
            if (! in_array($data['account_code'], $existing, true)) {
                Account::create($data);
            }
        }
    }
}
