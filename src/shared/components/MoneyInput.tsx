import React, { useState, useEffect } from 'react';

// "AutoNumeric-style" — format tampilan pakai pemisah ribuan otomatis (id-ID: titik ribuan, koma desimal)
// secara real-time, simpan angka murni (number) ke state onChange.

export interface AutoNumericOptions {
  allowNegative?: boolean;
  allowDecimal?: boolean;
  maxDecimals?: number;
}

export interface AutoNumericResult {
  display: string;
  numeric: number;
  hasValue: boolean;
}

const idFormatter = new Intl.NumberFormat('id-ID');

export function formatAutoNumeric(raw: string, options: AutoNumericOptions = {}): AutoNumericResult {
  const { allowNegative = false, allowDecimal = false, maxDecimals = 2 } = options;
  const trimmed = raw.trim();
  if (!trimmed) {
    return { display: '', numeric: 0, hasValue: false };
  }

  const isNegative = allowNegative && trimmed.startsWith('-');
  const unsigned = isNegative ? trimmed.slice(1) : trimmed;

  if (!allowDecimal) {
    const digits = unsigned.replace(/[^\d]/g, '');
    if (!digits) {
      return { display: isNegative ? '-' : '', numeric: 0, hasValue: false };
    }
    const parsed = parseInt(digits, 10) || 0;
    const signed = isNegative && parsed > 0 ? -parsed : parsed;
    const formatted = `${isNegative ? '-' : ''}${idFormatter.format(parsed)}`;
    return { display: formatted, numeric: signed, hasValue: true };
  }

  // Mode desimal Indonesia: titik = pemisah ribuan, koma = pemisah desimal.
  // Jika user mengetik hanya 1 koma, bagian setelah koma adalah desimal (maks maxDecimals digit).
  const commaIdx = unsigned.indexOf(',');
  let intRaw = commaIdx >= 0 ? unsigned.slice(0, commaIdx) : unsigned;
  let decRaw = commaIdx >= 0 ? unsigned.slice(commaIdx + 1) : '';
  let hasDecimalSep = commaIdx >= 0;

  // Juga dukung paste angka format internasional tanpa koma seperti "123456.78" (1 titik diikuti 1-2 digit di akhir).
  if (!hasDecimalSep) {
    const dotDecimalMatch = unsigned.match(/^([\d]+)\.(\d{1,2})$/);
    if (dotDecimalMatch) {
      intRaw = dotDecimalMatch[1];
      decRaw = dotDecimalMatch[2];
      hasDecimalSep = true;
    }
  }

  const intDigits = intRaw.replace(/[^\d]/g, '');
  const decDigits = decRaw.replace(/[^\d]/g, '').slice(0, maxDecimals);

  if (!intDigits && !decDigits) {
    if (hasDecimalSep) {
      return { display: `${isNegative ? '-' : ''}0,`, numeric: 0, hasValue: true };
    }
    return { display: isNegative ? '-' : '', numeric: 0, hasValue: false };
  }

  const intNum = intDigits ? parseInt(intDigits, 10) : 0;
  const formattedInt = idFormatter.format(intNum);
  const display = `${isNegative ? '-' : ''}${formattedInt}${hasDecimalSep ? `,${decDigits}` : ''}`;
  const rawFloat = parseFloat(`${intNum}.${decDigits || '0'}`);
  const numeric = Number.isFinite(rawFloat) ? (isNegative && rawFloat > 0 ? -rawFloat : rawFloat) : 0;

  return { display, numeric, hasValue: true };
}

export function formatMoneyNumber(
  value: number,
  options: { allowDecimal?: boolean; maxDecimals?: number; showZero?: boolean } = {},
): string {
  const { allowDecimal = false, maxDecimals = 2, showZero = false } = options;
  if (!Number.isFinite(value)) return '';
  if (value === 0) return showZero ? '0' : '';
  if (!allowDecimal) {
    return idFormatter.format(Math.trunc(value));
  }
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: maxDecimals }).format(value);
}

interface MoneyInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: number | string;
  onChange: (value: number) => void;
  prefix?: string;
  allowNegative?: boolean;
  allowDecimal?: boolean;
  maxDecimals?: number;
  showZero?: boolean;
  className?: string;
  placeholder?: string;
}

export const MoneyInput: React.FC<MoneyInputProps> = ({
  value,
  onChange,
  prefix,
  allowNegative = false,
  allowDecimal = false,
  maxDecimals = 2,
  showZero = false,
  className = '',
  placeholder = '0',
  ...rest
}) => {
  const numValue =
    typeof value === 'string'
      ? formatAutoNumeric(value, { allowNegative, allowDecimal, maxDecimals }).numeric
      : Number.isFinite(value)
        ? value
        : 0;

  const [display, setDisplay] = useState<string>(() =>
    formatMoneyNumber(numValue, { allowDecimal, maxDecimals, showZero }),
  );

  useEffect(() => {
    // Jangan ganggu user saat sedang mengetik '-' saja atau koma desimal di akhir (mis. "1.500," atau "1.500,0").
    const currentParsed = formatAutoNumeric(display, { allowNegative, allowDecimal, maxDecimals });
    if (display === '-' && allowNegative && numValue === 0) return;
    if (allowDecimal && display.includes(',') && Math.abs(currentParsed.numeric - numValue) < 1e-9) return;
    if (numValue === 0 && display === '0' && !showZero) return;
    setDisplay(formatMoneyNumber(numValue, { allowDecimal, maxDecimals, showZero }));
  }, [numValue, allowNegative, allowDecimal, maxDecimals, showZero]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const res = formatAutoNumeric(e.target.value, { allowNegative, allowDecimal, maxDecimals });
    setDisplay(res.display);
    onChange(res.numeric);
  };

  const inputMode = allowDecimal ? 'decimal' : 'numeric';

  if (prefix) {
    return (
      <div className="relative flex items-center w-full">
        <span className="absolute left-3 font-bold text-slate-400 text-xs pointer-events-none select-none">
          {prefix}
        </span>
        <input
          type="text"
          inputMode={inputMode}
          value={display}
          placeholder={placeholder}
          onChange={handleInputChange}
          className={`pl-9 tabular-nums ${className}`}
          {...rest}
        />
      </div>
    );
  }

  return (
    <input
      type="text"
      inputMode={inputMode}
      value={display}
      placeholder={placeholder}
      onChange={handleInputChange}
      className={`tabular-nums ${className}`}
      {...rest}
    />
  );
};

export const AutoNumericInput = MoneyInput;
