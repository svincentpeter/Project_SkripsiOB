<?php

namespace App\Services\Pos;

/**
 * Kode akun COA SAK EMKM yang dipakai siklus POS.
 */
final class PosAccounts
{
    public const CASH = '1-101';
    public const BANK = '1-102';
    public const RECEIVABLE = '1-103';
    public const INVENTORY = '1-104';
    public const REVENUE_GOODS = '4-101';
    public const REVENUE_SERVICE = '4-102';
    public const SALES_DISCOUNT = '4-901';
    public const COGS = '5-101';
    public const MDR_EXPENSE = '6-109';

    /** Metode pembayaran tunai/non-tunai di kasir (dipakai pada mode Lunas maupun DP). */
    public const CHECKOUT_METHODS = ['TUNAI', 'TRANSFER', 'TRANSFER_BCA', 'QRIS'];

    public static function forMethod(string $method): string
    {
        return $method === 'TUNAI' ? self::CASH : self::BANK;
    }
}
