import type { CatalogRow } from './types.ts';
// Retrieval math and public document construction are independent of inference.
const readable = (value: unknown) =>
  typeof value === 'string' ? value.replaceAll('_', ' ').trim() : '';
export function searchDocument(row: Partial<CatalogRow>) {
  const rsIds = row.rsids
    ?.split('|')
    .map((id) => id.trim().replace(/^(?:rs)?([1-9]\d*)$/i, 'rs$1'))
    .join('|');
  // Search identifies the subject. Full annotations, including frequencies,
  // classifications and review information, remain in the answer's source records.
  return [
    row.gene && `Gene: ${readable(row.gene).replaceAll('|', ', ')}.`,
    rsIds && `Variant: ${rsIds.replaceAll('|', ', ')}.`,
    row.conditions && `Conditions: ${readable(row.conditions).replaceAll('|', '; ')}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export function identifierPassage(row: Partial<CatalogRow>) {
  return [
    row.variationid && `ClinVar variation ${row.variationid}.`,
    row.chrom && row.pos && `chr${row.chrom}:${row.pos}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
