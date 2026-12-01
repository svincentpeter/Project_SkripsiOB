<?php

namespace App\Services;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\JournalEntry;

/**
 * Menyusun baris jurnal berdasarkan kode akun, lalu membukukannya lewat AccountingEngine
 * (yang menolak jurnal tidak seimbang). Baris bernilai nol dilewati.
 */
class JournalDraft
{
    /** @var array<int, array{code: string, debit: float, credit: float, note: string}> */
    private array $lines = [];

    public function debit(string $code, float $amount, string $note): self
    {
        return $this->add($code, $amount, 0.0, $note);
    }

    public function credit(string $code, float $amount, string $note): self
    {
        return $this->add($code, 0.0, $amount, $note);
    }

    public function isEmpty(): bool
    {
        return $this->lines === [];
    }

    public function post(
        AccountingEngine $engine,
        string $referenceType,
        string $referenceId,
        string $description,
        ?string $date = null,
        ?int $reversalOfId = null,
    ): JournalEntry {
        return $engine->createEntry($referenceType, $referenceId, $description, $this->resolveItems(), $date, 3, $reversalOfId);
    }

    /**
     * @return list<array{account_id: int, debit: float, credit: float, note: string}>
     */
    public function resolveItems(): array
    {
        $codes = array_unique(array_column($this->lines, 'code'));
        $accountIds = Account::whereIn('account_code', $codes)->pluck('id', 'account_code');

        return array_values(array_map(function (array $line) use ($accountIds) {
            if (! isset($accountIds[$line['code']])) {
                throw new \RuntimeException("Akun {$line['code']} belum ada di bagan akun (COA).");
            }

            return [
                'account_id' => (int) $accountIds[$line['code']],
                'debit' => $line['debit'],
                'credit' => $line['credit'],
                'note' => $line['note'],
            ];
        }, $this->lines));
    }

    private function add(string $code, float $debit, float $credit, string $note): self
    {
        if ($debit < 0 || $credit < 0) {
            throw new PosRuleException('Nominal baris jurnal tidak boleh negatif.');
        }

        $debit = round($debit, 2);
        $credit = round($credit, 2);
        if ($debit > 0 || $credit > 0) {
            $this->lines[] = compact('code', 'debit', 'credit', 'note');
        }

        return $this;
    }
}
