import { buildCatalogSummary } from '../src/lib/catalog-summary.ts';
import type { Fetcher } from '../src/vendor/genomewalk/io/types.ts';
import type { GenomeSource } from '../src/lib/types.ts';
import type { GenomeConfig, MatchResult, SearchPlan, ModelRequest } from '../src/lib/types.ts';
import { fixtureTokenCount, testTokenCount, fakeEngine, fakeSearch } from './helpers/inference.ts';
import { parseLocalQuery } from '../src/lib/local-query.ts';
import { compactMatch } from '../src/lib/match-reference.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { bgzfBytes } from './helpers/bgzf.ts';
import { identifyGenome } from '../src/lib/genome-source.ts';
import { LocalModelSession } from '../src/lib/local-model-session.ts';
import { ChatSession } from '../src/lib/chat-session.ts';
import { searchDocument, identifierPassage } from '../src/lib/semantic-search.ts';
import { loadCatalogKeys, hydrateGenomewalkMatches } from '../src/lib/local-catalog.ts';
import { buildAnswerContext } from '../src/lib/answer-context.ts';
import { LOCAL_MODELS, getModelProfile } from '../src/config/models/index.ts';
import { scanVcf } from '../src/lib/vcf-matcher.ts';
import { MatchCache } from '../src/lib/match-cache.ts';
import { MATCH_CACHE } from '../src/config/match-cache.ts';

const rows = [1, 2, 3, 4, 5].map((id) => ({
  citation: `C${id}`,
  rowNumber: id + 1,
  chrom: '1',
  pos: id * 10,
  ref: 'C',
  alt: 'T',
  gene: `SYNTHETIC${id}`,
  conditions: id === 1 ? 'Inherited_hearing_loss' : 'Example_condition',
  variationid: String(id),
  classification: 'Conflicting_classifications',
  conflictingclassifications: 'Uncertain_significance|Benign',
  sig: 'C',
  stars: 1,
  reviewstatus: 'criteria_provided',
  af: '0.0001',
  afmax: '0.0002',
  grp: 'sas',
  pmids: '1234,5678,9012',
  gnomadkey: `1-${id * 10}-C-T`,
  releasedate: 'PRIVATE_VERSION_SENTINEL',
  call: { gt: '0/1', alleles: ['C', 'T'], copies: 1, ploidy: 2, filter: 'PASS', dp: 30, gq: 99 },
}));
const config: GenomeConfig = {
  catalog: {
    phase: 'ready',
    build: 'GRCh38',
    sha256: 'CATALOG_HASH_SENTINEL',
    cacheKey: 'catalog-file-revision',
    rows: rows.length,
  },
  localGenome: {
    kind: 'upload',
    label: 'Synthetic file',
    available: true,
    name: 'PRIVATE_FILENAME_SENTINEL.vcf',
    bytes: 123,
    cacheKey: 'genome-file-revision',
  },
};
const result: MatchResult = {
  build: 'GRCh38',
  matches: rows,
  issues: [],
  stats: { records: rows.length, matched: rows.length, needsReview: 0 },
  limitations: 'Synthetic fixture',
};
const plan: SearchPlan = { query: 'hearing loss' };
const columns = [
  'chrom',
  'pos',
  'ref',
  'alt',
  ...Object.keys(rows[0]!).filter(
    (key) => !['citation', 'rowNumber', 'call', 'chrom', 'pos', 'ref', 'alt'].includes(key),
  ),
];
const header = '#' + columns.join('\t');
const dataLines = rows.map((row) => columns.map((key) => row[key as keyof typeof row]).join('\t'));
const catalogBytes = bgzfBytes([header, ...dataLines, ''].join('\n'), 130);
const metadata = {
  schema: 1,
  build: 'GRCh38',
  source: {
    size: catalogBytes.length,
    sha256: createHash('sha256').update(catalogBytes).digest('hex'),
  },
  n: rows.length,
  header,
  chromosomes: ['1'],
  sample: [],
  examples: [],
  byClass: { C: rows.length },
  byStars: { 1: rows.length },
};
// Genomewalk requires coordinate columns first; fixture order is explicit.
const preparedConfig = {
  ...config,
  catalog: {
    ...config.catalog,
    build: 'GRCh38',
    sha256: metadata.source.sha256,
    cacheKey: 'a'.repeat(64),
    lookupRevision: 'b'.repeat(64),
  },
};
const publicFetch: Fetcher = async (url) => {
  if (url === '/ref/GRCh38/catalog.meta.json') return Response.json(metadata);
  if (url === `/ref/GRCh38/catalog.tsv.gz?v=${metadata.source.sha256}`)
    return new Response(catalogBytes, {
      headers: { 'Content-Length': String(catalogBytes.length) },
    });
  throw new Error(`Unexpected public request: ${url}`);
};

test('the identifier passage uses public catalog identifiers and needs no sample call', () => {
  assert.equal(
    identifierPassage({ variationid: '12345', chrom: 'X', pos: 90210 }),
    'ClinVar variation 12345. chrX:90210.',
  );
  assert.equal(identifierPassage({ variationid: '12345' }), 'ClinVar variation 12345.');
  assert.equal(identifierPassage({ chrom: '1', pos: 1234 }), 'chr1:1234.');
  assert.equal(identifierPassage({ gene: 'GENE_X' }), '');
});

test('semantic documents exclude allele calls and exclude frequencies, classification and review from relevance', () => {
  assert.ok(!searchDocument(rows[0]!).includes('0/1'));
  assert.match(searchDocument(rows[0]!), /Inherited hearing loss/);
  assert.equal(
    searchDocument({ gene: 'GENE1', rsids: '123|rs456', conditions: 'Condition_1|Condition 2' }),
    'Gene: GENE1. Variant: rs123, rs456. Conditions: Condition 1; Condition 2.',
  );
  assert.equal(searchDocument({ gene: 'GENE1' }), 'Gene: GENE1.');
  assert.equal(searchDocument({ rsids: '123' }), 'Variant: rs123.');
  assert.equal(
    searchDocument({
      ...rows[0]!,
      alt: 'G',
      sig: 'P',
      classification: 'Pathogenic',
      conflictingclassifications: '',
      stars: 4,
      reviewstatus: 'reviewed_by_expert_panel',
      af: '.99',
      afmax: '.999',
      grp: 'afr',
    }),
    searchDocument(rows[0]!),
    'Changing allele calls, frequencies, classification and review must not change the embedding text',
  );
});

test('readable input preserves actual evidence and every source link without internal metadata or repeated raw fields', async () => {
  const compact = compactMatch(rows[0]!);
  assert.equal(
    compact.variant,
    'This variant is recorded on chromosome 1 at position 10 in the GRCh38 reference genome. The reference allele is C; the matched allele in the selected file is T.',
  );
  assert.equal(
    compact.frequency.overall,
    'The T allele accounts for 0.01% of allele copies overall in the gnomAD reference data.',
  );
  assert.deepEqual(compact.conflictingClassifications, ['Uncertain significance', 'Benign']);
  assert.equal(
    compact.yourCall,
    'The sample genotype is C/T. This call has 1 copy of the ClinVar T allele. The call is heterozygous (C and T). The / marks an unphased call. Haplotype order is unspecified.',
  );
  assert.equal(compact.clinvar, '“Conflicting classifications” for the T allele.');
  assert.equal(compact.sources.ClinVar, 'https://www.ncbi.nlm.nih.gov/clinvar/variation/1/');
  assert.deepEqual(
    compact.sources.PubMed,
    ['1234', '5678', '9012'].map((id) => `https://pubmed.ncbi.nlm.nih.gov/${id}/`),
  );
  for (const field of [
    'citation',
    'rowNumber',
    'schemaVersion',
    'sourceVcfFields',
    'cloudRank',
    'catalogReleaseDate',
    'bottomLine',
    'plainLanguage',
  ])
    assert.equal(field in compact, false);
  for (const profile of LOCAL_MODELS) {
    const context = await buildAnswerContext(
      fixtureTokenCount,
      'Review hearing',
      [...rows].reverse(),
      result,
      profile,
      plan,
    );
    assert.equal(context.included, 5);
    assert.equal(context.recordReference.records[0]!.gene, 'SYNTHETIC5');
    assert.ok(context.inputTokens <= context.inputTokenLimit);
    assert.ok(!JSON.stringify(context.messages).includes('SENTINEL'));
    assert.equal(
      context.messages[0]!.content,
      (
        await buildAnswerContext(
          fixtureTokenCount,
          'Review hearing',
          rows,
          result,
          LOCAL_MODELS[0]!,
          plan,
        )
      ).messages[0]!.content,
    );
  }
});

test('readable frequencies retain catalog decimal precision and keep missing distinct from zero', () => {
  const compact = compactMatch({
    ...rows[0]!,
    af: '0.019142123456789',
    afmax: '0.032405',
    grp: 'African',
  });
  assert.equal(
    compact.frequency.overall,
    'The T allele accounts for 1.9142123456789% of allele copies overall in the gnomAD reference data.',
  );
  assert.equal(
    compact.frequency.highestPopulation,
    'The highest reported population frequency is 3.2405% of allele copies in the African group.',
  );
  assert.match(
    compactMatch({ ...rows[0]!, af: '1e-25' }).frequency.overall,
    /0\.00000000000000000000001%/,
  );
  for (const value of [0, '0'])
    assert.match(compactMatch({ ...rows[0]!, af: value }).frequency.overall, / 0% /);
  assert.match(compactMatch({ ...rows[0]!, af: '1' }).frequency.overall, / 100% /);
  for (const value of [null, undefined, '', '.', 'NaN', -0.1, 1.1, false]) {
    // @ts-expect-error Malformed untyped reference values must stay unknown.
    const missing = compactMatch({ ...rows[0]!, af: value, afmax: value });
    assert.equal(missing.frequency.overall, 'Overall allele frequency is not supplied.');
    assert.equal(
      missing.frequency.highestPopulation,
      'Highest-population allele frequency is not supplied.',
    );
  }
});

test('separate source lists never become invented condition-specific classifications', () => {
  const reference = compactMatch({
    ...rows[0]!,
    classification: 'Likely_pathogenic|protective',
    conditions: 'Condition_A|Condition_B|Condition_C',
    conflictingclassifications: '',
  });
  assert.deepEqual(reference.conditions, ['Condition A', 'Condition B', 'Condition C']);
  assert.equal(reference.clinvar, '“Likely pathogenic; protective” for the T allele.');
  assert.equal(Object.hasOwn(reference, 'conflictingClassifications'), false);
});

test('topic and overview limits preserve rank and allow a smaller shortlist', async () => {
  const profile = getModelProfile('qwen3.5-9b');
  const topic = await buildAnswerContext(testTokenCount, 'Compare', rows, result, profile, plan);
  const overview = await buildAnswerContext(testTokenCount, 'Overview', rows, result, profile, {
    overview: true,
  });
  const two = await buildAnswerContext(testTokenCount, 'Compare', rows, result, profile, plan, {
    maxNewRecords: 2,
  });
  assert.ok(topic.messages.at(-1)?.content.endsWith(`Search topic: ${plan.query}\n\nCompare`));
  assert.equal(overview.messages.at(-1)?.content, 'Overview');
  assert.equal(topic.maxNewRecords, 5);
  assert.equal(topic.included, 5);
  assert.equal(overview.maxNewRecords, 0);
  assert.equal(overview.included, 0);
  assert.equal(two.included, 2);
  assert.deepEqual(topic.recordReference.records.slice(0, 2), two.recordReference.records);
  assert.equal(topic.omitted, rows.length - 5);
  await assert.rejects(
    () =>
      buildAnswerContext(
        testTokenCount,
        'Overview',
        rows,
        result,
        profile,
        { overview: true },
        { maxNewRecords: 4 },
      ),
    /New-record limit/,
  );
  for (const maxNewRecords of [0, 6, 10, 2.5, '2']) {
    await assert.rejects(
      () =>
        buildAnswerContext(testTokenCount, 'Compare', rows, result, profile, plan, {
          // @ts-expect-error Invalid limits from untyped input.
          maxNewRecords,
        }),
      /New-record limit/,
    );
  }
});

test('field descriptions keep calls, classification conflicts and unknown review status distinct', () => {
  const row = {
    ...rows[0]!,
    ref: 'AAC',
    alt: 'A',
    call: { ...rows[0]!.call, alleles: ['A', 'A'], copies: 2 },
    conflictingclassifications: 'Uncertain_significance_(2)|Benign_(11)|Likely_benign_(1)',
  };
  const reference = compactMatch(row);
  assert.equal(
    reference.variant,
    'This variant is recorded on chromosome 1 at position 10 in the GRCh38 reference genome. The reference allele is AAC; the matched allele in the selected file is A.',
  );
  assert.equal(
    reference.yourCall,
    'The sample genotype is A/A. This call has 2 copies of the ClinVar A allele. The call is homozygous (A and A). The / marks an unphased call. Haplotype order is unspecified.',
  );
  assert.deepEqual(reference.conflictingClassifications, [
    'Uncertain significance (2)',
    'Benign (11)',
    'Likely benign (1)',
  ]);
  assert.match(
    compactMatch({ ...row, call: { ...row.call, alleles: ['A'], copies: 1 } }).yourCall,
    /haploid call \(one called allele\)/,
  );
  assert.match(
    compactMatch({ ...row, call: { ...row.call, gt: '1|0', alleles: ['TG', 'T'] } }).yourCall,
    /sample genotype is TG\|T\..*heterozygous \(TG and T\)\. The \| marks phased haplotype order within a phase set\./,
  );
  assert.match(
    compactMatch({ ...row, call: { ...row.call, gt: '1|1' } }).yourCall,
    /sample genotype is A\|A\..*homozygous \(A and A\)\. The \| marks phased haplotype order/,
  );
  const missing = compactMatch({
    ...row,
    stars: null,
    reviewstatus: '',
    classification: '',
    call: {
      ...row.call, // @ts-expect-error An invalid genotype must not manufacture observed alleles.
      alleles: null,
      copies: null,
    },
  });
  assert.equal(missing.review, 'Review stars not supplied: review status not supplied.');
  assert.equal(missing.clinvar, 'Not supplied for the A allele.');
  assert.equal(
    missing.yourCall,
    'The observed alleles are not supplied. The copy count for the ClinVar A allele is not supplied. Zygosity is not established.',
  );
  assert.equal(compactMatch({ ...row, stars: 0 }).review, '0 stars: criteria provided.');
});

test('context reserves room for whole records before fitting complete conversation turns', async () => {
  const profile = getModelProfile('qwen3-4b');
  const huge = { ...rows[0]!, conditions: 'Condition '.repeat(5000) };
  const context = await buildAnswerContext(
    testTokenCount,
    'Review',
    [huge, ...rows.slice(1)],
    result,
    profile,
    plan,
    {
      maxNewRecords: 3,
    },
  );
  assert.equal(context.consideredRows[0]!.status, 'context_budget');
  assert.equal(context.included, 2);
  assert.ok(
    !context.recordReference.records.some((r) => r.gene === 'SYNTHETIC4'),
    'No backfill outside the three-record shortlist',
  );
  const previous = [
    { question: 'Verified earlier question', answer: 'UNVERIFIED_ANSWER', records: [] },
  ];
  const followup = await buildAnswerContext(
    testTokenCount,
    'Which one?',
    rows,
    result,
    profile,
    plan,
    {
      history: previous,
    },
  );
  assert.equal(followup.historyTurns, 1);
  assert.equal(followup.inputTokenLimit, profile.contextWindowTokens - 2048);
  assert.equal(followup.messages[1]!.content, 'Verified earlier question');
  assert.ok(JSON.stringify(followup.messages).includes('UNVERIFIED_ANSWER'));
  const hugeHistory = await buildAnswerContext(
    testTokenCount,
    'Which?',
    rows,
    result,
    profile,
    plan,
    {
      history: [{ question: 'x'.repeat(50000), answer: 'Old answer' }],
    },
  );
  assert.equal(hugeHistory.included, 5);
  assert.equal(hugeHistory.historyTurns, 0);
  assert.equal(hugeHistory.omittedHistoryTurns, 1);
});

test('an 8K model admits five complete records when its tokenizer says they fit', async () => {
  const profile = { ...LOCAL_MODELS[0]!, contextWindowTokens: 8192 };
  // Model a tokenizer that encodes runs of text compactly.
  const count = (request: ModelRequest) => Math.ceil(testTokenCount(request) / 4);
  const context = await buildAnswerContext(count, 'Review hearing', rows, result, profile, plan);
  const textBytes = Buffer.byteLength(context.messages.map((m) => m.content).join(''));
  assert.ok(textBytes > profile.contextWindowTokens);
  assert.equal(context.included, 5);
  assert.equal(context.inputTokenLimit, 6144);
  assert.equal(context.inputTokens, count({ messages: context.messages, stream: true }));
});

test('tokenizer failures surface instead of marking a candidate as too large', async () => {
  const error = new Error('Tokenizer unavailable');
  await assert.rejects(
    buildAnswerContext(
      () => {
        throw error;
      },
      'Review hearing',
      rows,
      result,
      LOCAL_MODELS[0]!,
      plan,
    ),
    (actual) => actual === error,
  );
});

test('local query parsing is schema validation, never heuristic repairs or keyword routing', () => {
  assert.deepEqual(parseLocalQuery(JSON.stringify(plan)), plan);
  assert.throws(() => parseLocalQuery('```json\n' + JSON.stringify(plan) + '\n```'));
  assert.throws(() => parseLocalQuery(JSON.stringify({ ...plan, cloud: true })), /invalid/);
  assert.deepEqual(parseLocalQuery('{"overview":true}'), { overview: true });
});

test('fresh search preserves supplied source facts without prior conversation', async () => {
  for (const profile of LOCAL_MODELS) {
    const c = await buildAnswerContext(
      fixtureTokenCount,
      'New topic',
      rows.slice(2),
      result,
      profile,
      plan,
    );
    assert.equal(c.historyTurns, 0);
    assert.equal(c.messages.length, 2);
    assert.deepEqual(
      c.recordReference.records.map((r) => r.gene),
      ['SYNTHETIC3', 'SYNTHETIC4', 'SYNTHETIC5'],
    );
    assert.ok(c.inputTokens <= c.inputTokenLimit);
  }
});

test('a broad answer includes full-pool totals even when retrieved candidates are a subset', async () => {
  for (const profile of LOCAL_MODELS) {
    const c = await buildAnswerContext(
      fixtureTokenCount,
      'Review',
      rows.slice(2),
      result,
      profile,
      {
        query: 'SYNTHETIC3',
      },
    );
    assert.ok(c.messages[0]!.content.includes(buildCatalogSummary(result.matches)));
    assert.equal(c.messages.length, 2);
    assert.equal(c.historyTurns, 0);
    assert.deepEqual(
      c.recordReference.records.map((r) => r.gene),
      ['SYNTHETIC3', 'SYNTHETIC4', 'SYNTHETIC5'],
    );
  }
});

test('Genomewalk catalog bytes must pass full integrity validation before matching', async () => {
  const loaded = await loadCatalogKeys(preparedConfig, { fetchImpl: publicFetch });
  assert.equal(loaded.candidates.length, rows.length);
  assert.deepEqual(
    loaded.candidates.map((r) => r.pos),
    rows.map((r) => r.pos),
  );
  const incomplete: Fetcher = async (url) =>
    String(url).includes('.meta.json')
      ? Response.json(metadata)
      : new Response(catalogBytes.subarray(0, -4));
  await assert.rejects(loadCatalogKeys(preparedConfig, { fetchImpl: incomplete }));
  const wrongHash = { ...metadata, source: { ...metadata.source, sha256: '0'.repeat(64) } };
  await assert.rejects(
    loadCatalogKeys(
      { ...config, catalog: { ...config.catalog, sha256: wrongHash.source.sha256 } },
      {
        fetchImpl: async (url) =>
          String(url).includes('.meta.json')
            ? Response.json(wrongHash)
            : new Response(catalogBytes),
      },
    ),
    /does not match/,
  );
  await assert.rejects(loadCatalogKeys(config, { fetchImpl: publicFetch }), /changed/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    loadCatalogKeys(preparedConfig, { fetchImpl: publicFetch, signal: controller.signal }),
    { name: 'AbortError' },
  );
});

test('vendored download and validation modules are byte-identical to Genomewalk provenance', async () => {
  const root = new URL('../src/vendor/genomewalk/', import.meta.url);
  const provenance = JSON.parse(await readFile(new URL('provenance.json', root), 'utf8'));
  for (const [file, sha256] of Object.entries(provenance.files)) {
    assert.equal(
      createHash('sha256')
        .update(await readFile(new URL(file, root)))
        .digest('hex'),
      sha256,
      file,
    );
  }
});

test('catalog hydration preserves missing or invalid review stars as unknown, including blank cells', async () => {
  const values = ['', '.', '5', '0', '2'];
  const catalogue = {
    header: '#chrom\tpos\tref\talt\tsig\tstars',
    async *rows() {
      for (let i = 0; i < rows.length; i++) yield `1\t${rows[i]!.pos}\tC\tT\tC\t${values[i]}`;
    },
  };
  const hydrated = await hydrateGenomewalkMatches(result, catalogue);
  const byPosition = new Map(hydrated.matches.map((r) => [r.pos, r.stars]));
  assert.deepEqual(
    rows.map((r) => byPosition.get(r.pos)),
    [null, null, null, 0, 2],
  );
});

test('local mode uses real matching, complete history and compact requests; no cloud endpoint is reachable', async () => {
  const requests: ModelRequest[] = [];
  const urls: Parameters<Fetcher>[0][] = [];
  const operations: string[] = [];
  let scans = 0;
  let malformed = false;
  let firstFailure: 'length' | 'malformed' | undefined;
  let query = plan.query;
  const engine = fakeEngine({
    dispose() {},
    async reset() {},
    async *complete(request) {
      requests.push(structuredClone(request));
      const failure = request.response_format ? firstFailure : undefined;
      if (failure) firstFailure = undefined;
      const content = !request.response_format
        ? 'These records contain the requested annotations.'
        : malformed || failure
          ? 'invalid JSON'
          : JSON.stringify({ query });
      yield {
        choices: [{ delta: { content }, finish_reason: failure === 'length' ? 'length' : 'stop' }],
      };
      yield {
        choices: [],
        usage: {
          prompt_tokens: 400,
          completion_tokens: 10,
          total_tokens: 410,
          extra: {
            prefill_tokens_per_s: 100,
            decode_tokens_per_s: 10,
            e2e_latency_s: 2,
            time_to_first_token_s: 1,
            time_per_output_token_s: 0.1,
          },
        },
      };
    },
  });
  const local = new LocalModelSession({
    modelId: 'qwen3-4b',
    checkSupport: async () => 'test',
    createEngine: async () => engine,
  });
  await local.initialize();
  const vcf =
    '##fileformat=VCFv4.2\n##reference=GRCh38\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tPRIVATE_SAMPLE\n' +
    rows.map((r) => `1\t${r.pos}\t.\tC\tT\t99\tPASS\t.\tGT\t0/1\n`).join('');
  const search = fakeSearch({
    dispose() {},
    async call(operation, payload) {
      operations.push(operation);
      if (operation === 'index') {
        assert.ok('documents' in payload);
        assert.ok(payload.documents.every((s) => !s.includes('PRIVATE') && !s.includes('0/1')));
        assert.deepEqual(payload.identifiers, rows.map(identifierPassage));
        return { count: payload.documents.length, dimensions: 384 };
      }
      if (operation === 'score')
        return rows.map((_, index) => ({ index, similarity: 1 / (index + 1) }));
      throw new Error(`Unexpected search operation: ${operation}`);
    },
  });
  const session = new ChatSession({
    local,
    search,
    matcher: async ({ candidates }) => {
      scans++;
      return scanVcf({
        candidates,
        chunks: (async function* () {
          yield Buffer.from(vcf);
        })(),
      });
    },
    fetchImpl: async (url) => {
      urls.push(url);
      if (url === '/ref/release.json')
        return Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } });
      if (String(url).startsWith('/ref/GRCh38/')) return publicFetch(url);
      if (String(url).startsWith('/ref/publications/')) return new Response(null, { status: 404 }); // Missing metadata must not block answers.
      throw new Error(`Forbidden endpoint: ${url}`);
    },
  });
  await session.initialize();
  assert.equal(session.state.phase, 'ready');
  assert.deepEqual(operations, ['index']);
  await session.send('Hearing?');
  assert.equal(session.state.error, null);
  const first = session.state.messages.at(-1)!;
  assert.equal(first!.status, 'complete');
  assert.equal(first!.context!.recordReference.records[0]!.gene, 'SYNTHETIC1');
  assert.equal(first!.context!.included, 5);
  assert.equal(first!.finishReason, 'stop');
  assert.equal(first!.question, 'Hearing?');
  assert.deepEqual(
    first!.journey!.steps.find((s) => s.id === 'query')!.data!.request,
    requests[0]!,
    'The completed planning trace retains the actual local request',
  );
  assert.deepEqual(
    first!.journey!.steps.find((s) => s.id === 'context')!.data!.request,
    requests[1]!,
    'The answer trace retains the actual submitted request',
  );
  assert.deepEqual(
    requests[0]!.extra_body,
    {},
    'Constrained JSON must not receive a runtime thinking prefix',
  );
  assert.deepEqual(requests[1]!.extra_body, { enable_thinking: false });
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.response_format, undefined);
  assert.ok(first!.evidenceAnswer);
  assert.equal(first!.content, 'These records contain the requested annotations.');
  assert.equal(first!.journey!.steps.find((s) => s.id === 'answer')!.data!.raw, first!.content);
  assert.equal(first!.journey!.steps.find((s) => s.id === 'semantic')!.data!.rows!.length, 5);
  assert.equal(
    first!.journey!.steps.some((s) => String(s.id) === 'ranking'),
    false,
  );
  assert.equal(
    first!.journey!.steps.find((s) => s.id === 'semantic')!.data!.scores!.length,
    rows.length,
  );
  assert.deepEqual(
    first!.journey!.steps.find((s) => s.id === 'semantic')!.data!.rows![0]!.priority,
    {
      sig: 'C',
      classification: 'Conflicting classifications',
      reviewStars: 1,
    },
  );
  assert.equal(first!.journey!.steps.find((s) => s.id === 'context')!.data!.submitted, true);
  assert.ok(!JSON.stringify(requests).includes('SENTINEL'));
  assert.ok(
    local.applySettings({
      planner: { temperature: 0.15, max_tokens: 120 },
      answer: { temperature: 0.6, max_tokens: 380, seed: 11 },
    }),
  );
  await session.send('Which of those?');
  assert.equal(session.state.error, null);
  assert.equal(requests[2]!.temperature, 0.15);
  assert.equal(requests[2]!.max_tokens, 120);
  assert.deepEqual(requests[2]!.response_format, requests[0]!.response_format);
  assert.equal(requests[2]!.seed, 42);
  assert.equal(requests[3]!.seed, 11);
  assert.equal(requests[3]!.temperature, 0.6);
  assert.equal(requests[3]!.max_tokens, 380);
  const budget = session.state.messages.at(-1)!.context!;
  assert.equal(budget.inputTokenLimit, local.state.model!.contextWindowTokens - 380);
  assert.equal(scans, 1);
  assert.equal(session.state.messages.at(-1)!.context!.historyTurns, 1);
  assert.deepEqual(
    operations,
    ['index', 'score', 'score'],
    'Search uses only embedding/index operations; catalog ordering runs in the session',
  );
  assert.ok(
    urls.every(
      (url) =>
        url === '/ref/release.json' ||
        String(url).startsWith('/ref/GRCh38/') ||
        url === '/ref/publications/index.json',
    ),
  );
  assert.equal(local.state.reserved, false);
  assert.equal('history' in local, false);
  malformed = true;
  await session.send('A failed plan');
  assert.equal(session.state.messages.at(-1)!.status, 'error');
  assert.equal(session.history.length, 2);
  assert.equal(session.state.indexReady, true);
  assert.equal(local.state.reserved, false);
  malformed = false;
  await session.send('Try again');
  assert.equal(session.state.messages.at(-1)!.status, 'complete');
  assert.equal(scans, 1);
  const operationCount = operations.length;
  query = 'SYNTHETIC1';
  await session.send('Overview');
  assert.equal(session.state.error, null);
  assert.equal(scans, 1);
  assert.equal(operations.length, operationCount + 1);
  assert.equal(
    session.state.messages.at(-1)!.journey!.steps.find((s) => s.id === 'semantic')!.data!.query,
    query,
  );
  assert.deepEqual(
    session.state.messages.at(-1)!.context!.recordReference.records.map((r) => r.gene),
    rows.slice(0, 5).map((r) => r.gene),
  );
  for (const failure of ['length', 'malformed'] as const) {
    firstFailure = failure;
    const start: number = requests.length;
    const previousCount: number = session.history.length;
    await session.send('And what do the records say about that?');
    assert.equal(session.state.messages.at(-1)!.status, 'complete');
    assert.equal(session.history.length, previousCount + 1);
    const [firstPlan, secondPlan] = requests.slice(start);
    assert.equal(requests.length - start, 3);
    assert.deepEqual(firstPlan!.messages.slice(1), secondPlan!.messages.slice(1));
    const trace = session.state.messages
      .at(-1)!
      .journey!.steps.find((s) => s.id === 'query')!.data!;
    assert.equal(trace.firstAttempt?.raw, 'invalid JSON');
    assert.deepEqual(trace.response, { query });
  }
  session.forget();
  assert.equal(session.state.indexReady, false);
  assert.equal(session.history.length, 0);
});

test('cancellation discards provisional matching and frees the UI without creating private history', async () => {
  let started!: () => void;
  const scanning = new Promise<void>((resolve) => {
    started = resolve;
  });
  const session = new ChatSession({
    local: new LocalModelSession(),
    fetchImpl: (url) =>
      url === '/ref/release.json'
        ? Promise.resolve(
            Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } }),
          )
        : publicFetch(url),
    matcher: ({ signal }) =>
      new Promise<MatchResult>((_resolve, reject) => {
        started();
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
      }),
    search: fakeSearch({
      dispose() {},
      call() {
        throw new Error('Must not embed an incomplete scan');
      },
    }),
  });
  const pending = session.initialize();
  await scanning;
  session.stop();
  await pending;
  assert.equal(session.state.busy, false);
  assert.equal(session.state.error, null);
  assert.equal(session.state.indexReady, false);
  assert.equal(session.history.length, 0);
});

test('a fresh session does no work until a genome is selected', async () => {
  let requests = 0;
  let scans = 0;
  let indexes = 0;
  const local = new LocalModelSession();
  const session = new ChatSession({
    local,
    fetchImpl: (url) => {
      requests++;
      return url === '/ref/release.json'
        ? Promise.resolve(
            Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } }),
          )
        : publicFetch(url);
    },
    matcher: async () => {
      scans++;
      return structuredClone(result);
    },
    search: fakeSearch({
      dispose() {},
      async call(op, payload) {
        assert.equal(op, 'index');
        assert.ok('documents' in payload);
        indexes++;
        return { count: payload.documents.length, dimensions: 384 };
      },
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.getSnapshot().phase, 'idle');
  assert.equal(session.getSnapshot().indexReady, false);
  assert.deepEqual([requests, scans, indexes], [0, 0, 0]);
  await session.selectGenome(null);
  assert.equal(session.getSnapshot().indexReady, true);
  assert.equal(scans, 1);
  assert.equal(indexes, 1);
  assert.equal(local.getSnapshot().phase, 'unselected');
  session.dispose();
});

test('explicit preparation is idempotent and does not select or load an answer model', async () => {
  const local = new LocalModelSession();
  let scans = 0;
  let indexes = 0;
  const session = new ChatSession({
    local,
    fetchImpl: (url) =>
      url === '/ref/release.json'
        ? Promise.resolve(
            Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } }),
          )
        : publicFetch(url),
    matcher: async () => {
      scans++;
      return structuredClone(result);
    },
    search: fakeSearch({
      dispose() {},
      async call(op, payload) {
        assert.equal(op, 'index');
        assert.ok('documents' in payload);
        indexes++;
        return { count: payload.documents.length, dimensions: 384 };
      },
    }),
  });
  await Promise.all([session.initialize(), session.initialize()]);
  assert.equal(session.state.error, null);
  assert.equal(session.state.indexReady, true);
  assert.equal(local.state.phase, 'unselected');
  assert.equal(await session.send('Before choosing'), false);
  assert.equal(scans, 1);
  assert.equal(indexes, 1);
  assert.ok(
    session.state.preparationJourney.steps.slice(0, 3).every((step) => step.status === 'complete'),
  );
  session.clear();
  await session.initialize();
  assert.equal(scans, 1);
  assert.equal(indexes, 1);
});

test('refresh restores verified matches without catalog downloads or genome scanning; forgetting removes saved data', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  };
  const cache = new MatchCache(() => storage);
  const ops: string[] = [];
  let scans = 0;
  let embeddingFails = true;
  const search = fakeSearch({
    dispose() {},
    async call(op, payload) {
      ops.push(op);
      assert.ok('documents' in payload);
      if (embeddingFails) throw new Error('Synthetic embedding failure');
      return { count: payload.documents.length, dimensions: 384 };
    },
  });
  const local = new LocalModelSession();
  const cold = new ChatSession({
    local,
    search,
    matchCache: cache,
    fetchImpl: (url) =>
      url === '/ref/release.json'
        ? Promise.resolve(
            Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } }),
          )
        : publicFetch(url),
    matcher: async () => {
      scans++;
      return { ...structuredClone(result), limitations: 'Synthetic exact matching.' };
    },
  });
  await cold.initialize();
  assert.equal(cold.state.indexReady, false);
  assert.match(cold.state.error!.message, /embedding failure/);
  assert.equal(
    cold.state.matchCacheInfo!.status,
    'saved',
    'Complete matching remains reusable even if embedding fails',
  );
  assert.equal(scans, 1);
  assert.ok(storage.getItem(MATCH_CACHE.key));
  cold.dispose();
  embeddingFails = false;
  const restored = new ChatSession({
    local: new LocalModelSession(),
    search,
    matchCache: new MatchCache(() => storage),
    fetchImpl: async (url) => {
      assert.equal(
        url,
        '/ref/release.json',
        'A cache hit cannot request catalog, genome or cloud endpoints',
      );
      return Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } });
    },
    matcher: () => {
      throw new Error('Unexpected genome scan');
    },
  });
  await restored.initialize();
  assert.equal(restored.state.matchCacheInfo!.count, rows.length);
  assert.equal(restored.local.state.phase, 'unselected');
  assert.equal(ops.length, 2, 'Explicit preparation rebuilds embeddings, but no answer model');
  await restored.prepare();
  assert.equal(restored.state.error, null);
  assert.equal(restored.state.indexReady, true);
  assert.equal(restored.state.matchCacheInfo!.status, 'restored');
  assert.equal(scans, 1);
  assert.deepEqual(
    restored.prepared!.result.matches.map((r) => r.call),
    rows.map((r) => r.call),
  );
  assert.deepEqual(ops, ['index', 'index'], 'Only embeddings rebuild after refresh');
  assert.ok(!storage.getItem(MATCH_CACHE.key)!.includes('PRIVATE_FILENAME_SENTINEL'));
  restored.clear();
  assert.ok(storage.getItem(MATCH_CACHE.key), 'Clear chat keeps reusable matches');
  restored.forget();
  assert.equal(storage.getItem(MATCH_CACHE.key), null);
  assert.equal(restored.state.indexReady, false);
});

test('failed or canceled matching and source changes never publish a saved result', async () => {
  for (const outcome of ['fail', 'abort', 'changed']) {
    const values = new Map<string, string>();
    const cache = new MatchCache(() => ({
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => values.delete(k),
    }));
    let configReads = 0;
    const session = new ChatSession({
      local: new LocalModelSession(),
      matchCache: cache,
      fetchImpl: async (url) => {
        if (url !== '/ref/release.json') return publicFetch(url);
        configReads++;
        return Response.json({
          schema: 1,
          catalogs: {
            GRCh38: {
              ...preparedConfig.catalog,
              ...(outcome === 'changed' && configReads > 1 ? { cacheKey: 'c'.repeat(64) } : {}),
            },
          },
        });
      },
      matcher: async () => {
        if (outcome === 'fail') throw new Error('Synthetic scan failed');
        if (outcome === 'abort') session.stop();
        return { ...structuredClone(result), limitations: 'Synthetic exact matching.' };
      },
      search: fakeSearch({
        dispose() {},
        call() {
          throw new Error('Embedding must not start');
        },
      }),
    });
    await session.initialize();
    assert.equal(values.size, 0, outcome);
    assert.equal(session.state.indexReady, false);
    if (outcome === 'changed')
      assert.match(session.state.error!.message, /changed during matching/);
  }
});

const inputFile = (name = 'synthetic.vcf') =>
  new File(
    [
      '##fileformat=VCFv4.2\n##reference=GRCh38\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSYNTHETIC\n1\t10\t.\tC\tT\t99\tPASS\t.\tGT\t0/1\n',
    ],
    name,
  );
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const preparationFetch: Fetcher = (url) =>
  url === '/ref/release.json'
    ? Promise.resolve(Response.json({ schema: 1, catalogs: { GRCh38: preparedConfig.catalog } }))
    : publicFetch(url);

test('changing genome cancels in-flight preparation, rejects late results and clears previous conversation evidence', async () => {
  const firstStarted = deferred<AbortSignal>();
  const firstResult = deferred<MatchResult>();
  const indexed: string[][] = [];
  const writes = [];
  let scans = 0;
  const session = new ChatSession({
    identify: identifyGenome,
    fetchImpl: preparationFetch,
    matchCache: Object.assign(new MatchCache(() => undefined), {
      write(_key: string | null, value: Parameters<MatchCache['write']>[1]) {
        writes.push(value);
        return { status: 'unavailable', message: 'Synthetic storage', hasSaved: false };
      },
    }),
    matcher: async ({ file, signal }) => {
      scans++;
      if (!file) {
        firstStarted.resolve(signal!);
        return firstResult.promise;
      } // Deliberately ignores cancellation.
      return {
        ...structuredClone(result),
        matches: rows.slice(0, 1),
        stats: { records: 1, matched: 1, needsReview: 0 },
      };
    },
    search: fakeSearch({
      dispose() {},
      async call(_op, payload) {
        assert.ok('documents' in payload);
        indexed.push(payload.documents);
        return { count: payload.documents.length, dimensions: 384 };
      },
    }),
  });
  const initial = session.initialize();
  const signal = await firstStarted.promise;
  session.history = [{ question: 'Old genome question', answer: 'Old answer' }];
  session.update({ messages: [{ id: 1, role: 'assistant', content: 'Old genome answer' }] });
  const switched = session.selectGenome(inputFile());
  assert.equal(signal.aborted, true);
  firstResult.resolve(structuredClone(result));
  await initial;
  await switched;
  assert.equal(session.state.error, null);
  assert.equal(session.state.genome.kind, 'upload');
  assert.equal(session.state.matchCount, 1);
  assert.equal(scans, 2);
  assert.equal(writes.length, 1, 'Canceled sample matching cannot publish into the cache');
  assert.equal(indexed.length, 1, 'Canceled sample matching cannot enter the search index');
  assert.equal(indexed[0]!.length, 1);
  assert.deepEqual(session.history, []);
  assert.deepEqual(session.state.messages, []);
  assert.equal(session.local.state.phase, 'unselected');
});

test('rapid file selections keep only the last choice, and choosing the public example removes the File reference', async () => {
  const started = deferred<AbortSignal>();
  const late = deferred<GenomeSource>();
  const seen: string[] = [];
  const session = new ChatSession({
    fetchImpl: preparationFetch,
    identify: async (file, options) => {
      if (file.name === 'first.vcf') {
        started.resolve(options!.signal!);
        return late.promise;
      }
      return identifyGenome(file, options);
    },
    matcher: async ({ file }) => {
      seen.push(file?.name ?? 'example');
      return structuredClone(result);
    },
    search: fakeSearch({
      dispose() {},
      async call(_op, payload) {
        assert.ok('documents' in payload);
        return { count: payload.documents.length, dimensions: 384 };
      },
    }),
  });
  const firstFile = inputFile('first.vcf');
  const first = session.selectGenome(firstFile);
  const signal = await started.promise;
  const second = session.selectGenome(inputFile('second.vcf'));
  const third = session.selectGenome(inputFile('third.vcf'));
  assert.equal(signal.aborted, true);
  late.resolve(await identifyGenome(firstFile));
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, true]);
  assert.equal(session.state.genome.name, 'third.vcf');
  assert.deepEqual(seen, ['third.vcf']);
  await session.selectGenome();
  assert.equal(session.file, null);
  assert.equal(session.state.genome.kind, 'example');
  assert.deepEqual(seen, ['third.vcf', 'example']);
});

test('a failed public example can be replaced with a valid upload; invalid files never retain earlier evidence', async () => {
  const session = new ChatSession({
    identify: identifyGenome,
    fetchImpl: preparationFetch,
    matcher: async ({ file }) => {
      if (!file) throw new Error('Example unavailable');
      return structuredClone(result);
    },
    search: fakeSearch({
      dispose() {},
      async call(_op, payload) {
        assert.ok('documents' in payload);
        return { count: payload.documents.length, dimensions: 384 };
      },
    }),
  });
  await session.initialize();
  assert.match(session.state.error!.message, /Example unavailable/);
  await session.selectGenome(inputFile());
  assert.equal(session.state.error, null);
  assert.equal(session.state.indexReady, true);
  session.history = [{ question: 'Old', answer: 'Old' }];
  session.update({ messages: [{ id: 1, role: 'assistant', content: 'Earlier evidence' }] });
  await session.selectGenome(new File(['not a VCF'], 'invalid.vcf'));
  assert.equal(session.state.indexReady, false);
  assert.equal(session.prepared, null);
  assert.equal(session.state.phase, 'error');
  assert.deepEqual(session.history, []);
  assert.deepEqual(session.state.messages, []);
});
