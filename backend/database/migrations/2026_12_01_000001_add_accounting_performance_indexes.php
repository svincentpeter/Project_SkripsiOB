<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('journal_entries')) {
            $existing = array_column(Schema::getIndexes('journal_entries'), 'name');

            Schema::table('journal_entries', function (Blueprint $table) use ($existing) {
                if (! in_array('idx_je_status_date', $existing, true)) {
                    $table->index(['status', 'entry_date'], 'idx_je_status_date');
                }
                if (! in_array('idx_je_ref_type_id', $existing, true)) {
                    $table->index(['reference_type', 'reference_id'], 'idx_je_ref_type_id');
                }
            });
        }

        if (Schema::hasTable('journal_items')) {
            $existing = array_column(Schema::getIndexes('journal_items'), 'name');

            Schema::table('journal_items', function (Blueprint $table) use ($existing) {
                if (! in_array('idx_ji_account_entry', $existing, true)) {
                    $table->index(['account_id', 'journal_entry_id'], 'idx_ji_account_entry');
                }
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('journal_entries')) {
            $existing = array_column(Schema::getIndexes('journal_entries'), 'name');

            Schema::table('journal_entries', function (Blueprint $table) use ($existing) {
                if (in_array('idx_je_status_date', $existing, true)) {
                    $table->dropIndex('idx_je_status_date');
                }
                if (in_array('idx_je_ref_type_id', $existing, true)) {
                    $table->dropIndex('idx_je_ref_type_id');
                }
            });
        }

        if (Schema::hasTable('journal_items')) {
            $existing = array_column(Schema::getIndexes('journal_items'), 'name');

            Schema::table('journal_items', function (Blueprint $table) use ($existing) {
                if (in_array('idx_ji_account_entry', $existing, true)) {
                    $table->dropIndex('idx_ji_account_entry');
                }
            });
        }
    }
};
