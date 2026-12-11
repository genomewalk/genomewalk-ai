import { catalogReviewGroup } from './evidence-ranking.ts';
import type { MatchedRow } from './types.ts';
import { condList } from './genomewalk/conditions.ts';
import { matchForLocalModel } from './local-evidence.ts';

const readable = (value: string | null | undefined) => value?.replaceAll('_', ' ').trim() || null;
const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumSignificantDigits: 21,
  useGrouping: false,
});
const position = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function describeVariant(variant: ReturnType<typeof matchForLocalModel>['variant']) {
  // VCF POS is the first reference base in the record; indels may include an
  // anchor base. Describe the recorded location and alleles without inferring
  // a mutation direction, affected base range or protein consequence.
  return `This variant is recorded on chromosome ${variant.chromosome} at position ${position.format(variant.position)} in the ${variant.build} reference genome. The reference allele is ${variant.referenceAllele}; the matched allele in the selected file is ${variant.matchedAllele}.`;
}

export function allelePercentage(value: unknown) {
  if (
    !['number', 'string'].includes(typeof value) ||
    String(value).trim() === '' ||
    !Number.isFinite(Number(value)) ||
    Number(value) < 0 ||
    Number(value) > 1
  )
    return null;
  // Intl formats the catalog's decimal string directly. Avoid binary float
  // multiplication and the display UI's rounding, including for tiny values.
  return percent.format(value as number);
}

function describeCall(
  genotype: ReturnType<typeof matchForLocalModel>['genotype'],
  allele: string,
  gt: string,
) {
  // Keep the source order and separators for VCF calls; array calls are unphased.
  const separators = gt?.match(/[|/]/g) ?? [];
  const observed = genotype.alleles?.length
    ? `The sample genotype is ${genotype.alleles.map((base, index) => (index === 0 ? base : (separators[index - 1] ?? '/') + base)).join('')}.`
    : 'The observed alleles are not supplied.';
  const copies = genotype.matchedAlleleCopies;
  const count =
    copies !== null && Number.isInteger(copies) && copies >= 0
      ? `This call has ${copies} ${copies === 1 ? 'copy' : 'copies'} of the ClinVar ${allele} allele.`
      : `The copy count for the ClinVar ${allele} allele is not supplied.`;
  if (genotype.alleles?.length === 2) {
    const separator = separators[0] ?? '/';
    const phase =
      separator === '|'
        ? 'The | marks phased haplotype order within a phase set. Parent of origin is unspecified.'
        : 'The / marks an unphased call. Haplotype order is unspecified.';
    return `${observed} ${count} The call is ${genotype.zygosity} (${genotype.alleles.join(' and ')}). ${phase}`;
  }
  const zygosity =
    genotype.zygosity === 'haploid_call'
      ? 'This is a haploid call (one called allele).'
      : 'Zygosity is not established.';
  return `${observed} ${count} ${zygosity}`;
}

// Shared by every Local + Embeddings model and its request inspector. Each
// sentence describes explicit fields; no clinical inference, frequency tiers,
// gene-specific rules, generated summary or output rewriting is applied.
export function compactMatch(row: MatchedRow) {
  const match = matchForLocalModel(row, row.build ?? 'GRCh38');
  const { variant, genotype, clinvar, populationFrequency, sources } = match;
  const classification = readable(clinvar.classification)?.split('|').join('; ');
  const knownStars =
    clinvar.reviewStars !== null &&
    Number.isInteger(clinvar.reviewStars) &&
    clinvar.reviewStars >= 0 &&
    clinvar.reviewStars <= 4;
  const stars = knownStars
    ? `${clinvar.reviewStars} ${clinvar.reviewStars === 1 ? 'star' : 'stars'}`
    : 'Review stars not supplied';
  const overall = allelePercentage(row.af);
  const highest = allelePercentage(row.afmax);
  const population = readable(populationFrequency.maximumPopulation);
  return {
    gene: variant.gene,
    reviewGroup: catalogReviewGroup(row),
    variant: describeVariant(variant),
    yourCall: describeCall(genotype, variant.matchedAllele, row.call.gt),
    clinvar: classification
      ? `“${classification}” for the ${variant.matchedAllele} allele.`
      : `Not supplied for the ${variant.matchedAllele} allele.`,
    ...(clinvar.conflictingClassifications
      ? { conflictingClassifications: clinvar.conflictingClassifications.split('|').map(readable) }
      : {}),
    conditions: condList(readable(clinvar.conditions) ?? ''),
    // Genomewalk's prepared VCF catalog keeps CLNSIG and CLNDN separately, with no
    // per-condition mapping. Never zip the lists or infer a Cartesian product.
    review: `${stars}: ${readable(clinvar.reviewStatus) ?? 'review status not supplied'}.`,
    frequency: {
      overall:
        overall === null
          ? 'Overall allele frequency is not supplied.'
          : `The ${variant.matchedAllele} allele accounts for ${overall} of allele copies overall in the gnomAD reference data.`,
      highestPopulation:
        highest === null
          ? 'Highest-population allele frequency is not supplied.'
          : `The highest reported population frequency is ${highest} of allele copies${population ? ` in the ${population} group` : '; the population group is not supplied'}.`,
    },
    sources: {
      ...(sources.dbsnp.length ? { dbSNP: sources.dbsnp } : {}),
      ...(sources.clinvarUrl ? { ClinVar: sources.clinvarUrl } : {}),
      ...(sources.gnomadUrl ? { gnomAD: sources.gnomadUrl } : {}),
      ...(sources.publications.length
        ? { PubMed: sources.publications.map((publication) => publication.url) }
        : {}),
    },
  };
}
