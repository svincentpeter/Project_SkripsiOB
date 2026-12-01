<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Customer extends Model
{
    protected $fillable = [
        'customer_code',
        'customer_name',
        'phone',
        'address',
        'notes',
        'is_active',
        'branch_id',
    ];

    protected $casts = [
        'is_active' => 'boolean',
        'branch_id' => 'integer',
    ];

    public function openingReceivables(): HasMany
    {
        return $this->hasMany(OpeningReceivable::class);
    }

    public function toApiArray(): array
    {
        return [
            'id' => $this->id,
            'customer_code' => $this->customer_code,
            'customer_name' => $this->customer_name,
            'phone' => $this->phone,
            'address' => $this->address,
            'notes' => $this->notes,
            'is_active' => (bool) $this->is_active,
        ];
    }
}
