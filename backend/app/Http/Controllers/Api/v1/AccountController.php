<?php

namespace App\Http\Controllers\Api\v1;

use App\Exceptions\PosRuleException;
use App\Http\Controllers\Controller;
use App\Models\Account;
use App\Models\ExpenseCategory;
use App\Models\OpeningDraftItem;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * Manajemen Daftar Akun (Chart of Accounts / COA) sesuai struktur SAK EMKM.
 * Akun inti sistem tetap terlindungi dari penghapusan / penonaktifan agar posting otomatis POS,
 * FIFO, aset tetap, rekonsiliasi bank, dan tutup buku tetap konsisten.
 */
class AccountController extends Controller
{
    /**
     * Kode akun inti yang dipakai langsung oleh layanan otomatis (POS, FIFO, Kas/Bank, Aset Tetap, Tutup Buku).
     */
    public const SYSTEM_ACCOUNT_CODES = [
        '1-101', '1-102', '1-103', '1-105', '1-104', '1-201', '1-202',
        '2-101', '2-102',
        '3-101', '3-102', '3-103',
        '4-101', '4-102', '4-201', '4-901', '4-902',
        '5-101', '5-102',
        '6-109', '6-110', '6-111', '6-112',
    ];

    public function index(): JsonResponse
    {
        $accounts = Account::withCount('journalItems')
            ->orderBy('account_code')
            ->get()
            ->map(fn (Account $a) => self::formatAccount($a))
            ->values();

        return response()->json([
            'success' => true,
            'data' => $accounts,
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'account_code' => [
                'required',
                'string',
                'max:20',
                'regex:/^[1-6]-\d{3}$/',
                'unique:accounts,account_code',
            ],
            'account_name' => 'required|string|max:150',
            'account_type' => ['required', Rule::in(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'])],
            'normal_balance' => ['required', Rule::in(['DEBIT', 'CREDIT'])],
            'is_active' => 'nullable|boolean',
        ], [
            'account_code.regex' => 'Format kode akun harus seperti 1-110 atau 6-120 (awalan 1–6 diikuti tanda hubung dan 3 digit angka).',
            'account_code.unique' => 'Kode akun tersebut sudah digunakan.',
        ]);

        if ($mismatch = self::validateCodePrefix($validated['account_code'], $validated['account_type'])) {
            return response()->json(['success' => false, 'message' => $mismatch], 422);
        }

        $account = Account::create([
            'account_code' => trim($validated['account_code']),
            'account_name' => trim($validated['account_name']),
            'account_type' => $validated['account_type'],
            'normal_balance' => $validated['normal_balance'],
            'is_active' => (bool) ($validated['is_active'] ?? true),
        ]);
        $account->loadCount('journalItems');

        return response()->json([
            'success' => true,
            'message' => "Akun {$account->account_code} — {$account->account_name} berhasil ditambahkan.",
            'data' => self::formatAccount($account),
        ], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            'account_code' => [
                'sometimes',
                'required',
                'string',
                'max:20',
                'regex:/^[1-6]-\d{3}$/',
                Rule::unique('accounts', 'account_code')->ignore($id),
            ],
            'account_name' => 'sometimes|required|string|max:150',
            'account_type' => ['sometimes', 'required', Rule::in(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'])],
            'normal_balance' => ['sometimes', 'required', Rule::in(['DEBIT', 'CREDIT'])],
            'is_active' => 'sometimes|boolean',
        ], [
            'account_code.regex' => 'Format kode akun harus seperti 1-110 atau 6-120.',
            'account_code.unique' => 'Kode akun tersebut sudah digunakan.',
        ]);

        $account = DB::transaction(function () use ($id, $validated) {
            $account = Account::lockForUpdate()->findOrFail($id);
            $journalCount = $account->journalItems()->count();
            $isSystem = self::isSystemAccount($account->account_code);
            $usedByExpenseCategory = ExpenseCategory::where('default_account_code', $account->account_code)->exists();
            $usedByOpeningDraft = OpeningDraftItem::where('account_code', $account->account_code)->exists();

            $nextCode = trim((string) ($validated['account_code'] ?? $account->account_code));
            $nextType = (string) ($validated['account_type'] ?? $account->account_type);
            $nextNormal = (string) ($validated['normal_balance'] ?? $account->normal_balance);
            $nextActive = array_key_exists('is_active', $validated) ? (bool) $validated['is_active'] : (bool) $account->is_active;

            $structuralChanged = $nextCode !== $account->account_code
                || $nextType !== $account->account_type
                || $nextNormal !== $account->normal_balance;

            if ($isSystem && ($structuralChanged || ! $nextActive)) {
                throw new PosRuleException("Akun inti sistem ({$account->account_code}) tidak dapat dinonaktifkan atau diubah kode/jenis/saldo normalnya. Anda tetap dapat mengubah nama akun.");
            }

            if ($usedByExpenseCategory && ($structuralChanged || ! $nextActive)) {
                throw new PosRuleException("Akun {$account->account_code} digunakan sebagai akun default kategori beban sehingga tidak dapat dinonaktifkan atau diubah struktur/kodenya.");
            }

            if ($usedByOpeningDraft && ($structuralChanged || ! $nextActive)) {
                throw new PosRuleException("Akun {$account->account_code} masih dipakai pada draft saldo awal sehingga tidak dapat dinonaktifkan atau diubah struktur/kodenya.");
            }

            if ($journalCount > 0 && $structuralChanged) {
                throw new PosRuleException("Akun {$account->account_code} sudah memiliki {$journalCount} baris jurnal sehingga kode, jenis, dan saldo normalnya tidak dapat diubah.");
            }

            if ($mismatch = self::validateCodePrefix($nextCode, $nextType)) {
                throw new PosRuleException($mismatch);
            }

            $account->update([
                'account_code' => $nextCode,
                'account_name' => trim((string) ($validated['account_name'] ?? $account->account_name)),
                'account_type' => $nextType,
                'normal_balance' => $nextNormal,
                'is_active' => $nextActive,
            ]);

            return $account->loadCount('journalItems');
        }, 3);

        return response()->json([
            'success' => true,
            'message' => "Akun {$account->account_code} berhasil diperbarui.",
            'data' => self::formatAccount($account),
        ]);
    }

    public function destroy(int $id): JsonResponse
    {
        $code = DB::transaction(function () use ($id) {
            $account = Account::lockForUpdate()->findOrFail($id);

            if (self::isSystemAccount($account->account_code)) {
                throw new PosRuleException("Akun inti sistem ({$account->account_code}) tidak dapat dihapus.");
            }

            if (ExpenseCategory::where('default_account_code', $account->account_code)->exists()) {
                throw new PosRuleException("Akun {$account->account_code} masih digunakan sebagai akun default kategori beban dan tidak dapat dihapus.");
            }

            if (OpeningDraftItem::where('account_code', $account->account_code)->exists()) {
                throw new PosRuleException("Akun {$account->account_code} masih dipakai pada draft saldo awal dan tidak dapat dihapus.");
            }

            $journalCount = $account->journalItems()->count();
            if ($journalCount > 0) {
                throw new PosRuleException("Akun {$account->account_code} sudah dipakai pada {$journalCount} baris jurnal. Nonaktifkan akun alih-alih menghapusnya.");
            }

            $code = $account->account_code;
            $account->delete();

            return $code;
        }, 3);

        return response()->json([
            'success' => true,
            'message' => "Akun {$code} berhasil dihapus.",
            'data' => ['deleted' => true],
        ]);
    }

    private static function isSystemAccount(string $code): bool
    {
        return in_array($code, self::SYSTEM_ACCOUNT_CODES, true);
    }

    private static function validateCodePrefix(string $code, string $type): ?string
    {
        $prefix = substr($code, 0, 2);
        $valid = match ($type) {
            'ASSET' => $prefix === '1-',
            'LIABILITY' => $prefix === '2-',
            'EQUITY' => $prefix === '3-',
            'REVENUE' => $prefix === '4-',
            'EXPENSE' => in_array($prefix, ['5-', '6-'], true),
            default => false,
        };

        if ($valid) {
            return null;
        }

        $expected = match ($type) {
            'ASSET' => '1-xxx (Aset)',
            'LIABILITY' => '2-xxx (Kewajiban)',
            'EQUITY' => '3-xxx (Ekuitas)',
            'REVENUE' => '4-xxx (Pendapatan)',
            'EXPENSE' => '5-xxx (HPP) atau 6-xxx (Beban)',
            default => '',
        };

        return "Kode akun {$code} tidak sesuai dengan jenis akun {$type}. Gunakan awalan {$expected}.";
    }

    private static function formatAccount(Account $account): array
    {
        return [
            'id' => $account->id,
            'account_code' => $account->account_code,
            'account_name' => $account->account_name,
            'account_type' => $account->account_type,
            'normal_balance' => $account->normal_balance,
            'is_active' => (bool) $account->is_active,
            'journal_items_count' => (int) ($account->journal_items_count ?? 0),
            'is_system' => self::isSystemAccount($account->account_code),
        ];
    }
}
