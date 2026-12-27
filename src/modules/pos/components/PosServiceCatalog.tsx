import React from 'react';
import { Disc, Package, Plus, RotateCcw, SlidersHorizontal, Wrench } from 'lucide-react';
import { ServiceMasterItem } from '../../../shared/types';
import { formatRupiah } from '../../../shared/utils/formatters';
import { ServiceCategoryGroup } from './serviceGrouping';

interface PosServiceCatalogProps {
  groups: ServiceCategoryGroup[];
  serviceQtyInCart: Map<string, number>;
  onAdd: (service: ServiceMasterItem) => void;
  hasActiveFilter: boolean;
  onResetFilters: () => void;
}

function renderServiceCategoryIcon(code: string) {
  if (code.includes('SPOORING') || code.includes('BALANCING')) {
    return <Disc className="w-3.5 h-3.5 text-blue-600 shrink-0" />;
  }
  if (code.includes('GOODS') || code.includes('PENTIL') || code.includes('SPAREPART')) {
    return <Package className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
  if (code.includes('CUSTOM') || code.includes('VARIASI')) {
    return <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
  }
  return <Wrench className="w-3.5 h-3.5 text-slate-500 shrink-0" />;
}

export const PosServiceCatalog: React.FC<PosServiceCatalogProps> = ({
  groups,
  serviceQtyInCart,
  onAdd,
  hasActiveFilter,
  onResetFilters,
}) => {
  if (groups.length === 0) {
    return (
      <div className="py-16 text-center text-slate-500 space-y-3">
        <Wrench className="w-10 h-10 mx-auto text-slate-300 stroke-[1.5]" />
        <div>
          <p className="font-semibold text-slate-800 text-sm">Tidak ada layanan jasa ditemukan</p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            Ubah kata kunci pencarian atau reset filter kategori jasa.
          </p>
        </div>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={onResetFilters}
            className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 text-xs font-semibold cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Filter Jasa</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {groups.map((group) => {
        const groupCartQty = group.items.reduce(
          (sum, srv) => sum + (serviceQtyInCart.get(String(srv.id)) ?? 0),
          0,
        );

        return (
          <section
            key={group.code}
            aria-label={`Kategori jasa ${group.label}`}
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <header className="px-3.5 py-2 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {renderServiceCategoryIcon(group.code)}
                <h3 className="text-xs font-bold text-slate-900 tracking-tight truncate">
                  {group.label}
                </h3>
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-600 tabular-nums shrink-0 leading-none">
                  {group.items.length}
                </span>
                {group.description && (
                  <span className="hidden 2xl:inline text-[11px] text-slate-500 truncate">
                    · {group.description}
                  </span>
                )}
              </div>

              {groupCartQty > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 tabular-nums shrink-0 leading-none">
                  {groupCartQty} di keranjang
                </span>
              )}
            </header>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              {group.items.map((service, idx) => {
                const qtyInCart = serviceQtyInCart.get(String(service.id)) ?? 0;
                const isFree = service.standard_price <= 0;
                const isLastInSingle = idx === group.items.length - 1;
                const isSecondLastEven =
                  group.items.length % 2 === 0 && idx === group.items.length - 2;
                const showRightDivider = idx % 2 === 0 && !isLastInSingle;

                return (
                  <button
                    key={service.id}
                    type="button"
                    onClick={() => onAdd(service)}
                    title={`${service.service_name}${service.description ? ` — ${service.description}` : ''} (${service.service_code})`}
                    className={`w-full min-h-[46px] px-3.5 py-2 flex items-center justify-between gap-3 text-left transition-colors duration-150 group cursor-pointer active:bg-blue-100/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 border-slate-100 ${
                      group.items.length === 1 ? 'md:col-span-2 lg:col-span-1 xl:col-span-2' : ''
                    } ${
                      isLastInSingle ? 'border-b-0' : 'border-b'
                    } ${
                      isSecondLastEven ? 'md:border-b-0 lg:border-b xl:border-b-0' : ''
                    } ${
                      showRightDivider ? 'md:border-r lg:border-r-0 xl:border-r' : ''
                    } ${
                      qtyInCart > 0
                        ? 'bg-blue-50/55 hover:bg-blue-50'
                        : 'bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5 min-w-0">
                        <span
                          className={`text-[13px] font-semibold leading-snug truncate transition-colors ${
                            qtyInCart > 0
                              ? 'text-blue-900'
                              : 'text-slate-900 group-hover:text-blue-700'
                          }`}
                        >
                          {service.service_name}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 leading-tight mt-0.5 min-w-0">
                        <span className="font-mono tabular-nums shrink-0 text-slate-400">
                          {service.service_code}
                        </span>
                        {service.description && (
                          <>
                            <span className="text-slate-300 shrink-0">·</span>
                            <span className="truncate">{service.description}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isFree ? (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80 whitespace-nowrap">
                          Gratis
                        </span>
                      ) : (
                        <span className="text-[13px] font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                          {formatRupiah(service.standard_price)}
                        </span>
                      )}

                      {qtyInCart > 0 ? (
                        <span className="h-6 min-w-7 px-2 rounded-md bg-blue-700 text-white text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0">
                          x{qtyInCart}
                        </span>
                      ) : (
                        <span className="w-7 h-7 rounded-lg bg-slate-100 group-hover:bg-blue-700 text-slate-600 group-hover:text-white flex items-center justify-center transition-colors shrink-0">
                          <Plus className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
};
