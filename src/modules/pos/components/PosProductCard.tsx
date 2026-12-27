import React from 'react';
import { Plus, Wrench } from 'lucide-react';
import { ProductItem, ServiceMasterItem } from '../../../shared/types';
import { categoryKind } from '../../../shared/utils/categoryKind';
import { formatRupiah } from '../../../shared/utils/formatters';
import { formatTireDisplaySize } from '../../../shared/utils/productMatcher';
import { formatRingLabel } from '../../../shared/utils/ringFormat';
import { getShortCategoryName } from './PosCatalogToolbar';

interface PosProductCardProps {
  product: ProductItem;
  qtyInCart: number;
  onAdd: (product: ProductItem) => void;
}

export const PosProductCard: React.FC<PosProductCardProps> = ({ product, qtyInCart, onAdd }) => {
  const stockQty = product.stock || product.product_quantity || 0;
  const lowThreshold = product.product_stock_alert ?? product.min_stock ?? 3;
  const isOutOfStock = stockQty <= 0;
  const isLowStock = stockQty > 0 && stockQty <= lowThreshold;
  const pKind = categoryKind(product.category);
  const price = product.product_price || product.price || 0;
  const ringLabel = product.ring ? formatRingLabel(product.ring) : null;
  const shortCat = getShortCategoryName(product.category || 'BAN_BARU', product.category || 'Ban');
  const displaySize = formatTireDisplaySize(product);
  const sizeHasRing = Boolean(displaySize && (/r\s*\d+/i.test(displaySize) || /-\s*\d+(?:\.\d+)?$/.test(displaySize)));
  const hasMotif = Boolean(product.motif && product.motif.trim() && product.motif.trim() !== '-');
  const hasYear = Boolean(product.product_year && String(product.product_year).trim());
  const isOldYear = Boolean(product.is_old_stock);
  const isTire = pKind === 'BAN_BARU' || pKind === 'BAN_DALAM';

  const productName = product.product_name || product.name || '';
  const plyMatch = isTire ? productName.match(/\b(\d{1,2}PR)\b/i) : null;
  const plyLabel = plyMatch ? plyMatch[1].toUpperCase() : null;
  const motifLabel = hasMotif ? product.motif!.trim() : pKind === 'BAN_DALAM' ? product.valve_type || '-' : '-';
  const yearLabel = hasYear ? `Th ${product.product_year}` : '';
  const cardTitle = isTire
    ? [productName, displaySize, product.brand, hasMotif ? product.motif!.trim() : null, yearLabel || null]
        .filter(Boolean)
        .join(' · ')
    : productName;

  const fallbackSpecParts: string[] = [];
  if (product.brand) fallbackSpecParts.push(product.brand);
  if (pKind === 'VELG') {
    if (product.pcd) fallbackSpecParts.push(`PCD ${product.pcd}`);
    if (product.color_finish) fallbackSpecParts.push(product.color_finish);
  } else {
    if (product.product_size) fallbackSpecParts.push(product.product_size);
    if (hasMotif) fallbackSpecParts.push(product.motif!.trim());
    else if (product.product_code) fallbackSpecParts.push(product.product_code);
  }

  return (
    <button
      type="button"
      disabled={isOutOfStock}
      onClick={() => !isOutOfStock && onAdd(product)}
      title={cardTitle}
      style={{ contentVisibility: 'auto', containIntrinsicSize: '108px' }}
      className={`text-left w-full bg-white border rounded-xl px-3 py-2.5 flex flex-col justify-between min-h-[104px] transition-[border-color,box-shadow,transform,background-color] duration-150 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
        isOutOfStock
          ? 'opacity-50 bg-slate-100/70 border-slate-200 cursor-not-allowed'
          : qtyInCart > 0
          ? 'border-blue-600 ring-1 ring-blue-600/20 bg-blue-50/30 hover:shadow-xs cursor-pointer active:scale-[0.985]'
          : isLowStock
          ? 'border-amber-300/90 hover:border-amber-500 hover:shadow-xs cursor-pointer active:scale-[0.985]'
          : 'border-slate-200/90 hover:border-blue-400 hover:shadow-xs cursor-pointer active:scale-[0.985]'
      }`}
    >
      <div className="w-full">
        {/* Baris 1: Meta tenang (tanpa pill hitam berulang bila Ring sudah ada di Ukuran) */}
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-1.5 min-w-0 text-[11px] leading-none">
            {ringLabel && (!isTire || !sizeHasRing) && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold tracking-tight bg-slate-900 text-white tabular-nums shrink-0 leading-none">
                {ringLabel}
              </span>
            )}
            <span className="font-medium text-slate-500 truncate">{shortCat}</span>
            {plyLabel && (
              <span className="font-semibold text-slate-600 tabular-nums shrink-0">· {plyLabel}</span>
            )}
            {isOldYear && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 shrink-0 leading-none">
                Lama
              </span>
            )}
          </div>

          <span
            className={`text-[10.5px] tabular-nums shrink-0 leading-none ${
              isOutOfStock
                ? 'px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold'
                : isLowStock
                ? 'px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 font-semibold'
                : 'text-slate-500 font-medium'
            }`}
          >
            {isOutOfStock ? 'Habis' : isLowStock ? `Sisa ${stockQty}` : `Stok ${stockQty}`}
          </span>
        </div>

        {/* Baris 2–3: Khusus Ban — tanpa pengulangan nama katalog, tenang & langsung terbaca */}
        {isTire ? (
          <div className="space-y-0.5">
            <div className="flex items-baseline gap-1.5 min-w-0 leading-snug">
              <span className="text-[14px] font-bold text-blue-700 group-hover:text-blue-800 tabular-nums shrink-0">
                {displaySize || '-'}
              </span>
              <span className="text-[13px] font-semibold text-slate-900 truncate">
                {product.brand || '-'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 min-w-0 leading-tight">
              <span className="text-[11.5px] font-medium text-teal-700 truncate">
                {motifLabel}
              </span>
              {yearLabel && (
                <span
                  className={`text-[11px] tabular-nums shrink-0 ${
                    isOldYear ? 'font-semibold text-amber-800' : 'font-medium text-slate-500'
                  }`}
                >
                  {yearLabel}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div>
            <h3 className="text-[13px] font-bold text-slate-900 group-hover:text-blue-700 transition-colors line-clamp-1 leading-snug">
              {productName}
            </h3>
            {fallbackSpecParts.length > 0 && (
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">{fallbackSpecParts.join(' · ')}</p>
            )}
          </div>
        )}
      </div>

      {/* Baris Footer: Harga tenang tanpa border-t & tanpa kotak [+] berulang (badge xN hanya saat di keranjang) */}
      <div className="w-full mt-2.5 flex items-center justify-between gap-2 min-h-[22px]">
        {price > 0 ? (
          <span className="text-[14px] font-bold text-emerald-700 tabular-nums tracking-tight leading-none">
            {formatRupiah(price)}
          </span>
        ) : (
          <span className="text-[10.5px] font-semibold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded leading-none">
            Atur Harga (+15%)
          </span>
        )}

        {qtyInCart > 0 && (
          <span className="h-[22px] px-2 rounded-md bg-blue-700 text-white text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0 leading-none">
            x{qtyInCart}
          </span>
        )}
      </div>
    </button>
  );
};

interface PosServiceCardProps {
  service: ServiceMasterItem;
  qtyInCart: number;
  onAdd: (service: ServiceMasterItem) => void;
}

export const PosServiceCard: React.FC<PosServiceCardProps> = ({ service, qtyInCart, onAdd }) => {
  return (
    <button
      type="button"
      onClick={() => onAdd(service)}
      title={`${service.service_name}${service.description ? ` - ${service.description}` : ''}`}
      className={`text-left w-full bg-white border rounded-xl p-3.5 flex flex-col justify-between min-h-[132px] transition-[border-color,box-shadow,transform,background-color] duration-150 group cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
        qtyInCart > 0
          ? 'border-blue-600 ring-1 ring-blue-600/20 bg-blue-50/20 hover:shadow-sm'
          : 'border-slate-200 hover:border-blue-500 hover:shadow-sm'
      }`}
    >
      <div className="w-full">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
            <Wrench className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>{service.category ? service.category.replace(/_/g, ' ') : 'Jasa Pit'}</span>
          </span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">{service.service_code}</span>
        </div>

        <h3 className="text-[13px] font-semibold text-slate-900 group-hover:text-blue-700 transition-colors line-clamp-2 leading-snug">
          {service.service_name}
        </h3>

        {service.description && (
          <p className="text-[11px] text-slate-500 mt-1 truncate">{service.description}</p>
        )}
      </div>

      <div className="w-full mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
        <span className="text-[15px] font-bold text-emerald-700 tabular-nums tracking-tight">
          {formatRupiah(service.standard_price)}
        </span>

        {qtyInCart > 0 ? (
          <span className="h-7 px-2.5 rounded-lg bg-blue-700 text-white text-xs font-bold tabular-nums inline-flex items-center justify-center shrink-0">
            x{qtyInCart}
          </span>
        ) : (
          <span className="w-8 h-8 rounded-lg bg-slate-100 group-hover:bg-blue-700 text-slate-700 group-hover:text-white flex items-center justify-center transition-colors shrink-0">
            <Plus className="w-4 h-4" />
          </span>
        )}
      </div>
    </button>
  );
};
