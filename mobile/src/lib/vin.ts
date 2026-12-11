/** Pulls a valid 17-character VIN out of a scanned barcode (Code 39 labels often add a leading "I"). */
export function extractVin(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const candidates = [s, s.startsWith('I') ? s.slice(1) : s, s.slice(0, 17), s.slice(-17)];
  for (const c of candidates) if (/^[A-HJ-NPR-Z0-9]{17}$/.test(c)) return c;
  const m = s.match(/[A-HJ-NPR-Z0-9]{17}/);
  return m ? m[0] : null;
}

export const isVin = (v: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(v);
