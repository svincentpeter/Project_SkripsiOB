<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Menambahkan kolom audit pembatalan (void) pada `opening_receivables` dan referensi
 * dokumen saldo awal (`opening_reference`) pada `product_batches` agar daftar & void
 * saldo awal persediaan (`SA-INV-...`) terhubung secara deterministik.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('opening_receivables')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                if (! Schema::hasColumn('opening_receivables', 'void_reason')) {
                    $table->string('void_reason', 255)->nullable()->after('operator_name');
                }
                if (! Schema::hasColumn('opening_receivables', 'voided_by')) {
                    $table->string('voided_by', 100)->nullable()->after('void_reason');
                }
                if (! Schema::hasColumn('opening_receivables', 'voided_at')) {
                    $table->timestamp('voided_at')->nullable()->after('voided_by');
                }
            });
        }

        if (Schema::hasTable('product_batches')) {
            Schema::table('product_batches', function (Blueprint $table) {
                if (! Schema::hasColumn('product_batches', 'opening_reference')) {
                    $table->string('opening_reference', 50)->nullable()->index()->after('purchase_id');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('product_batches') && Schema::hasColumn('product_batches', 'opening_reference')) {
            Schema::table('product_batches', function (Blueprint $table) {
                $table->dropIndex(['opening_reference']);
                $table->dropColumn('opening_reference');
            });
        }

        if (Schema::hasTable('opening_receivables')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                $cols = array_values(array_filter(
                    ['void_reason', 'voided_by', 'voided_at'],
                    fn (string $c) => Schema::hasColumn('opening_receivables', $c)
                ));
                if ($cols !== []) {
                    $table->dropColumn($cols);
                }
            });
        }
    }
};
