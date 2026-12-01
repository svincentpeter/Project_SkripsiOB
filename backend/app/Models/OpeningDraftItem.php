<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class OpeningDraftItem extends Model
{
    public const KIND_INVENTORY = 'INVENTORY';
    public const KIND_RECEIVABLE = 'RECEIVABLE';
    public const KIND_PAYABLE = 'PAYABLE';
    public const KIND_ACCOUNT = 'ACCOUNT';

    protected $fillable = [
        'kind',
        'product_id',
        'batch_code',
        'entry_date',
        'quantity',
        'unit_cost',
        'customer_id',
        'customer_name',
        'customer_phone',
        'supplier_id',
        'supplier_name',
        'invoice_number',
        'due_date',
        'account_code',
        'amount',
        'notes',
        'created_by',
    ];

    protected $casts = [
        'entry_date' => 'date',
        'due_date' => 'date',
        'quantity' => 'integer',
        'unit_cost' => 'decimal:2',
        'amount' => 'decimal:2',
    ];

    public function product(): BelongsTo
    {
        return $this->belongsTo(Product::class);
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function supplier(): BelongsTo
    {
        return $this->belongsTo(Supplier::class);
    }

    public function toApiArray(): array
    {
        return [
            'id' => $this->id,
            'kind' => $this->kind,
            'product_id' => $this->product_id,
            'product_code' => $this->product?->product_code,
            'product_name' => $this->product?->product_name,
            'product_size' => $this->product?->product_size,
            'batch_code' => $this->batch_code,
            'entry_date' => $this->entry_date?->toDateString(),
            'quantity' => $this->quantity,
            'unit_cost' => $this->unit_cost !== null ? (float) $this->unit_cost : null,
            'customer_id' => $this->customer_id,
            'customer_name' => $this->customer_name ?? $this->customer?->customer_name,
            'customer_phone' => $this->customer_phone ?? $this->customer?->phone,
            'supplier_id' => $this->supplier_id,
            'supplier_name' => $this->supplier_name ?? $this->supplier?->supplier_name,
            'invoice_number' => $this->invoice_number,
            'due_date' => $this->due_date?->toDateString(),
            'account_code' => $this->account_code,
            'amount' => (float) $this->amount,
            'notes' => $this->notes,
        ];
    }
}
