<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('sales') && ! Schema::hasColumn('sales', 'transaction_tag')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->string('transaction_tag', 20)->default('regular')->after('status');
            });
        }

        if (Schema::hasTable('opening_receivables')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                if (! Schema::hasColumn('opening_receivables', 'sale_id')) {
                    $table->foreignId('sale_id')->nullable()->after('customer_id')->constrained('sales')->nullOnDelete();
                }
                if (! Schema::hasColumn('opening_receivables', 'source_type')) {
                    $table->string('source_type', 20)->default('OPENING')->after('sale_id');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('opening_receivables')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                if (Schema::hasColumn('opening_receivables', 'sale_id')) {
                    $table->dropConstrainedForeignId('sale_id');
                }
                if (Schema::hasColumn('opening_receivables', 'source_type')) {
                    $table->dropColumn('source_type');
                }
            });
        }

        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'transaction_tag')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->dropColumn('transaction_tag');
            });
        }
    }
};
