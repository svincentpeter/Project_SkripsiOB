/**
 * Normalizes tire/rim ring values so legacy `"15"` and form-entered `"R15"` map to the same canonical key (`"15"`).
 */
export function normalizeRingCode(raw?: string | null): string {
  const cleaned = (raw ?? '').trim().toUpperCase();
  if (!cleaned) return '';
  return cleaned.replace(/^R(?=\d)/, '');
}

/**
 * Formats a canonical or raw ring value for UI display (e.g. `"15"` -> `"R15"`, `"R15"` -> `"R15"`).
 */
export function formatRingLabel(raw: string): string {
  const norm = normalizeRingCode(raw);
  if (!norm) return '';
  return /^\d/.test(norm) ? `R${norm}` : norm;
}

/**
 * Returns sorted unique canonical ring codes from mixed product ring strings.
 */
export function collectUniqueRings(rings: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  for (const r of rings) {
    const norm = normalizeRingCode(r);
    if (norm) seen.add(norm);
  }
  return Array.from(seen).sort((a, b) => {
    const numA = parseInt(a.replace(/\D/g, ''), 10) || 0;
    const numB = parseInt(b.replace(/\D/g, ''), 10) || 0;
    if (numA !== numB) return numA - numB;
    return a.localeCompare(b);
  });
}
