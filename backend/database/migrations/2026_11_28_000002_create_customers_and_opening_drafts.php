<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * 1. Membuat tabel master `customers` (pelanggan/bengkel langganan) dan mengaitkannya ke `opening_receivables`.
 * 2. Membuat tabel staging `opening_draft_items` untuk alur:
 *    Input Rincian (Batch FIFO Persediaan, Buku Pembantu Piutang, Buku Pembantu Utang, Akun Neraca)
 *    → Tombol "Sinkron ke COA" → 1 Jurnal Pembuka (Opening Balance) di Jurnal Umum.
 * 3. Menambahkan izin `accounts_receivable` (default aktif untuk role KASIR agar bisa menerima pelunasan piutang).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('customers')) {
            Schema::create('customers', function (Blueprint $table) {
                $table->id();
                $table->string('customer_code', 50)->unique();
                $table->string('customer_name', 150);
                $table->string('phone', 30)->nullable();
                $table->text('address')->nullable();
                $table->string('notes', 255)->nullable();
                $table->boolean('is_active')->default(true);
                $table->unsignedInteger('branch_id')->default(3);
                $table->timestamps();
            });
        }

        if (Schema::hasTable('opening_receivables') && ! Schema::hasColumn('opening_receivables', 'customer_id')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                $table->foreignId('customer_id')->nullable()->after('receivable_number')->constrained('customers')->nullOnDelete();
            });
        }

        if (! Schema::hasTable('opening_draft_items')) {
            Schema::create('opening_draft_items', function (Blueprint $table) {
                $table->id();
                // INVENTORY | RECEIVABLE | PAYABLE | ACCOUNT
                $table->string('kind', 20)->index();
                // INVENTORY fields
                $table->foreignId('product_id')->nullable()->constrained('products')->nullOnDelete();
                $table->string('batch_code', 50)->nullable();
                $table->date('entry_date')->nullable();
                $table->unsignedInteger('quantity')->nullable();
                $table->decimal('unit_cost', 15, 2)->nullable();
                // RECEIVABLE fields
                $table->foreignId('customer_id')->nullable()->constrained('customers')->nullOnDelete();
                $table->string('customer_name', 150)->nullable();
                $table->string('customer_phone', 30)->nullable();
                // PAYABLE fields
                $table->foreignId('supplier_id')->nullable()->constrained('suppliers')->nullOnDelete();
                $table->string('supplier_name', 150)->nullable();
                // Shared RECEIVABLE / PAYABLE fields
                $table->string('invoice_number', 100)->nullable();
                $table->date('due_date')->nullable();
                // ACCOUNT fields (Kas Laci, Bank BCA, dll.)
                $table->string('account_code', 20)->nullable();
                // Amount (total untuk RECEIVABLE / PAYABLE / ACCOUNT, atau qty * unit_cost untuk INVENTORY)
                $table->decimal('amount', 15, 2)->default(0);
                $table->string('notes', 255)->nullable();
                $table->foreignId('created_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();
            });
        }

        if (Schema::hasTable('role_permissions')) {
            $now = now();
            $exists = DB::table('role_permissions')
                ->where('role', 'KASIR')
                ->where('permission_key', 'accounts_receivable')
                ->exists();
            if (! $exists) {
                DB::table('role_permissions')->insert([
                    'role' => 'KASIR',
                    'permission_key' => 'accounts_receivable',
                    'allowed' => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('role_permissions')) {
            DB::table('role_permissions')->where('permission_key', 'accounts_receivable')->delete();
        }
        Schema::dropIfExists('opening_draft_items');
        if (Schema::hasTable('opening_receivables') && Schema::hasColumn('opening_receivables', 'customer_id')) {
            Schema::table('opening_receivables', function (Blueprint $table) {
                $table->dropConstrainedForeignId('customer_id');
            });
        }
        Schema::dropIfExists('customers');
    }
};
