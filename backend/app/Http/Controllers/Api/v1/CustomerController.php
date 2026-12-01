<?php

namespace App\Http\Controllers\Api\v1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class CustomerController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $q = trim((string) $request->query('search', ''));
        $rows = Customer::query()
            ->when($q !== '', fn ($query) => $query->where(fn ($sub) => $sub
                ->where('customer_name', 'like', "%{$q}%")
                ->orWhere('customer_code', 'like', "%{$q}%")
                ->orWhere('phone', 'like', "%{$q}%")))
            ->orderBy('customer_name')
            ->get()
            ->map(fn (Customer $c) => $c->toApiArray())
            ->values();

        return response()->json(['success' => true, 'data' => $rows]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'customer_name' => 'required|string|max:150',
            'phone' => 'nullable|string|max:30',
            'address' => 'nullable|string|max:500',
            'notes' => 'nullable|string|max:255',
        ]);

        $name = trim($data['customer_name']);
        $existing = Customer::whereRaw('LOWER(customer_name) = ?', [mb_strtolower($name)])->first();
        if ($existing) {
            return response()->json([
                'success' => true,
                'message' => "Pelanggan {$existing->customer_name} sudah terdaftar.",
                'data' => $existing->toApiArray(),
            ]);
        }

        $nextSeq = ((int) Customer::max('id')) + 1;
        $code = sprintf('CUST-%03d', $nextSeq);
        while (Customer::where('customer_code', $code)->exists()) {
            $nextSeq++;
            $code = sprintf('CUST-%03d', $nextSeq);
        }

        $customer = Customer::create([
            'customer_code' => $code,
            'customer_name' => $name,
            'phone' => ! empty($data['phone']) ? trim($data['phone']) : null,
            'address' => ! empty($data['address']) ? trim($data['address']) : null,
            'notes' => ! empty($data['notes']) ? trim($data['notes']) : null,
            'is_active' => true,
            'branch_id' => 3,
        ]);

        return response()->json([
            'success' => true,
            'message' => "Pelanggan {$customer->customer_name} ({$customer->customer_code}) berhasil ditambahkan.",
            'data' => $customer->toApiArray(),
        ], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $customer = Customer::findOrFail($id);
        $data = $request->validate([
            'customer_name' => 'sometimes|required|string|max:150',
            'phone' => 'nullable|string|max:30',
            'address' => 'nullable|string|max:500',
            'notes' => 'nullable|string|max:255',
            'is_active' => 'sometimes|boolean',
        ]);

        $customer->update([
            'customer_name' => isset($data['customer_name']) ? trim($data['customer_name']) : $customer->customer_name,
            'phone' => array_key_exists('phone', $data) ? ($data['phone'] ? trim($data['phone']) : null) : $customer->phone,
            'address' => array_key_exists('address', $data) ? ($data['address'] ? trim($data['address']) : null) : $customer->address,
            'notes' => array_key_exists('notes', $data) ? ($data['notes'] ? trim($data['notes']) : null) : $customer->notes,
            'is_active' => array_key_exists('is_active', $data) ? (bool) $data['is_active'] : $customer->is_active,
        ]);

        return response()->json([
            'success' => true,
            'message' => "Pelanggan {$customer->customer_name} berhasil diperbarui.",
            'data' => $customer->toApiArray(),
        ]);
    }

    public function destroy(int $id): JsonResponse
    {
        $customer = Customer::withCount('openingReceivables')->findOrFail($id);
        if ((int) $customer->opening_receivables_count > 0) {
            $customer->update(['is_active' => false]);

            return response()->json([
                'success' => true,
                'message' => "Pelanggan {$customer->customer_name} dinonaktifkan karena sudah memiliki riwayat piutang.",
                'data' => $customer->toApiArray(),
            ]);
        }

        $customer->delete();

        return response()->json([
            'success' => true,
            'message' => "Pelanggan {$customer->customer_name} dihapus.",
            'data' => ['deleted' => true],
        ]);
    }
}
