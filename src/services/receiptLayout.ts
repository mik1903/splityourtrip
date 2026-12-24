// Coordinate data supplied by OCR engines, with y measured from the top.
export type ReceiptWord = { WordText: string; Left: number; Top: number; Height: number };
export type ReceiptPage = {
  ParsedText?: string;
  TextOverlay?: { Lines?: { Words?: ReceiptWord[] }[] };
};

// A receipt can arrive in column order (all labels, then all prices).
// Use visual rows only when a total label and a monetary value line up.
export function receiptPageText(page?: ReceiptPage): string {
  const plain = page?.ParsedText?.trim() || '';
  const lines = page?.TextOverlay?.Lines;
  if (!Array.isArray(lines)) return plain;
  const words = lines.flatMap(line => Array.isArray(line?.Words) ? line.Words : [])
    .filter(w => w && typeof w.WordText === 'string' && w.WordText.trim() &&
      Number.isFinite(w.Left) && Number.isFinite(w.Top) && Number.isFinite(w.Height) && w.Height > 0);
  const center = (word: ReceiptWord) => word.Top + word.Height / 2;
  const rows: ReceiptWord[][] = [];
  for (const word of words.sort((a,b) => center(a) - center(b))) {
    const row = rows[rows.length - 1];
    if (row && center(word) - center(row[0]) <= 0.55 * Math.max(row[0].Height, word.Height)) {
      row.push(word);
    } else {
      rows.push([word]);
    }
  }
  const ordered = rows.map(row => row.sort((a,b) => a.Left - b.Left)
    .map(w => w.WordText.trim()).join(' '));
  const hasTotal = ordered.some(line =>
    /\b(?:grand\s*total|net\s*(?:amount|payable)|amount\s*(?:paid|payable|due)|total(?:\s*(?:due|paid|amount))?)\s*[:=\-]?\s*(?:rs\.?|inr|[₹$€£•·])?\s*\d[\d,]*(?:\.\d{1,2})?\s*\.?$/i.test(line));
  return hasTotal ? ordered.join('\n') : plain;
}
