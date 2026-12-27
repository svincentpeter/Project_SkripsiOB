<?php

namespace App\Http\Requests;

use App\Services\Pos\PosAccounts;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

/**
 * Checkout POS: klien hanya mengirim baris keranjang & pembayaran; seluruh total dihitung server.
 * Mendukung mode transaksi `regular` (lunas penuh: Tunai, Transfer, QRIS, atau split),
 * `bon` (piutang penuh ke 1-103), dan `dp` (uang muka sebagian + sisa piutang ke 1-103) via `transaction_tag`.
 */
class PosCheckoutRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
            'customer_id' => 'nullable|integer|exists:customers,id',
            'customer_name' => 'nullable|string|max:100',
            'customer_phone' => 'nullable|string|max:30',
            'vehicle_plate' => 'nullable|string|max:30',
            'vehicle_model' => 'nullable|string|max:60',
            'notes' => 'nullable|string|max:500',
            'transaction_tag' => ['nullable', Rule::in(['regular', 'bon', 'dp'])],
            'due_date' => 'nullable|date',
            'items' => 'required|array|min:1',
            'items.*.type' => ['required', Rule::in(['PRODUCT', 'SERVICE'])],
            'items.*.product_id' => 'nullable|integer',
            'items.*.service_id' => 'nullable|integer',
            'items.*.name' => 'required|string|max:200',
            'items.*.quantity' => 'required|integer|min:1',
            'items.*.unit_price' => 'required|numeric|min:0',
            'items.*.discount_per_item' => 'nullable|numeric|min:0',
            'items.*.override_reason' => 'nullable|string|max:255',
            'items.*.is_manual' => 'nullable|boolean',
            'items.*.cost_price' => 'nullable|numeric|min:0',
            'discount_amount' => 'nullable|numeric|min:0',
            // Field format lama `booking_id` dan `bon` ditolak agar klien memakai `transaction_tag` ('bon' / 'dp').
            'booking_id' => 'prohibited',
            'bon' => 'prohibited',
            'payments' => 'nullable|array',
            'payments.*.method' => ['required', Rule::in(PosAccounts::CHECKOUT_METHODS)],
            'payments.*.amount' => 'required|numeric|min:0.01',
            'payments.*.tendered' => 'nullable|numeric|min:0',
            // Fee MDR dan nama provider dihitung server dari payment_provider_settings; klien hanya memilih provider.
            'payments.*.provider_id' => 'nullable|integer',
            'payments.*.fee_percentage' => 'prohibited',
            'payments.*.reference' => 'nullable|string|max:100',
        ];
    }

    public function messages(): array
    {
        return [
            'booking_id.prohibited' => 'Field booking_id (format lama) tidak didukung lagi. Gunakan transaction_tag="dp" dengan pembayaran uang muka untuk transaksi DP.',
            'bon.prohibited' => 'Field bon (format lama) tidak didukung lagi. Gunakan transaction_tag="bon" dengan data pelanggan untuk transaksi BON (piutang).',
            'payments.*.method.in' => 'Metode pembayaran tidak dikenal. Gunakan Tunai, Transfer, atau QRIS.',
            'payments.*.fee_percentage.prohibited' => 'Persentase fee dihitung server dari pengaturan provider pembayaran. Muat ulang aplikasi kasir.',
        ];
    }
}
