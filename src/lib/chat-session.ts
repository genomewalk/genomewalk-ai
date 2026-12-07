import type {
  GenomeSource,
  GenomeConfig,
  SearchClient,
  SearchPlan,
  ModelLease,
  ModelRequest,
  MatchedRow,
} from './types.ts';
import type {
  ChatState,
  ChatMessage,
  JourneyStep,
  StepStatus,
  PreparedIndex,
} from './session-types.ts';
import type { ConversationTurn } from './conversation-context.ts';
import type { Fetcher } from '../vendor/genomewalk/io/types.ts';
import type { LocalModelSession } from './local-model-session.ts';

import { readCompletion } from './local-model-request.ts';
import { localModelSession } from './local-model-session.ts';
import { SearchWorkerClient } from './search-client.ts';
import { matchLocalGenome, identifyLocalGenome } from './genome-client.ts';
import { chooseGenomeFile } from './genome-source.ts';
import { EXAMPLE_GENOME } from '../config/example-genome.ts';
import { loadCatalogKeys, hydrateGenomewalkMatches } from './local-catalog.ts';
import { searchDocument } from './semantic-search.ts';
import { buildAnswerContext } from './answer-context.ts';
import { compactMatch } from './match-reference.ts';
import { rankSemantic, rankCatalogForReview } from './evidence-ranking.ts';
import { createJourney, updateJourney, finishJourney } from './request-journey.ts';
import { EMBEDDING_MODEL } from '../config/search.ts';
import { buildCatalogSummary } from './catalog-summary.ts';
import { parseLocalQuery, buildLocalQueryContext } from './local-query.ts';
import { PREVIEW_LIMIT } from '../config/evidence-ranking.ts';
import { MatchCache, matchCacheIdentity } from './match-cache.ts';
import { loadReferenceConfig, referenceFetcher } from './public-files.ts';
import { PublicationCatalogue } from '../vendor/genomewalk/catalogues/publications.ts';
import { recordLimit } from '../config/evidence-answer.ts';

interface SessionOptions {
  fetchImpl?: Fetcher;
  local?: Pick<
    LocalModelSession,
    'state' | 'reserve' | 'release' | 'completePrivate' | 'countPromptTokens'
  >;
  matcher?: typeof matchLocalGenome;
  identify?: typeof identifyLocalGenome;
  genomeSource?: GenomeSource;
  search?: SearchClient;
  matchCache?: MatchCache;
}

interface QuestionTurn {
  id: number;
  question: string;
  signal: AbortSignal;
  lease: ModelLease;
}

const identity = (config: GenomeConfig) =>
  JSON.stringify([
    config.catalog.sha256,
    config.catalog.cacheKey,
    config.catalog.lookupRevision,
    config.localGenome,
  ]);

export class ChatSession {
  fetch: Fetcher;
  publications: PublicationCatalogue;
  local: NonNullable<SessionOptions['local']>;
  matcher: typeof matchLocalGenome;
  search: SearchClient;
  matchCache: MatchCache;
  identify: typeof identifyLocalGenome;
  genome: GenomeSource;
  file: File | null;
  selection: number;
  initialized: boolean;
  disposed: boolean;
  listeners: Set<() => void>;
  nextId: number;
  history: ConversationTurn[];
  prepared: PreparedIndex | null;
  state: ChatState;
  controller: AbortController | null = null;
  preparation: Promise<void> | null = null;
  constructor({
    fetchImpl = (...args) => fetch(...args),
    local = localModelSession,
    matcher = matchLocalGenome,
    identify = identifyLocalGenome,
    genomeSource = EXAMPLE_GENOME,
    search = new SearchWorkerClient(),
    matchCache = new MatchCache(),
  }: SessionOptions = {}) {
    this.fetch = fetchImpl;
    this.publications = new PublicationCatalogue(referenceFetcher(fetchImpl));
    this.local = local;
    this.matcher = matcher;
    this.search = search;
    this.matchCache = matchCache;
    this.identify = identify;
    this.genome = genomeSource;
    this.file = null;
    this.selection = 0;
    this.initialized = false;
    this.disposed = false;
    this.listeners = new Set();
    this.nextId = 0;
    this.history = [];
    this.prepared = null;
    this.state = {
      phase: 'idle',
      busy: false,
      activity: null,
      switching: false,
      stopping: false,
      genome: genomeSource,
      preparationJourney: createJourney(),
      messages: [],
      error: null,
      progressText: '',
      indexReady: false,
      matchCount: 0,
      matchCacheInfo: null,
    };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  update(patch: Partial<ChatState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  updateMessage(id: number | null | undefined, patch: Partial<ChatMessage>) {
    this.update({
      messages: this.state.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    });
  }
  step(id: number | null | undefined, step: string, patch: Partial<JourneyStep>) {
    if (id == null) {
      this.update({
        preparationJourney: updateJourney(this.state.preparationJourney, step, patch),
      });
      return;
    }
    const m = this.state.messages.find((m) => m.id === id);
    this.updateMessage(id, { journey: updateJourney(m!.journey!, step, patch) });
  }
  async readConfig(signal?: AbortSignal) {
    const catalog = await loadReferenceConfig(this.genome.build, { signal, fetchImpl: this.fetch });
    return { catalog, localGenome: this.genome };
  }
  initialize() {
    // Explicit initialization is idempotent for programmatic callers.
    if (this.initialized) return this.preparation ?? Promise.resolve();
    this.initialized = true;
    return this.prepare();
  }
  async selectGenome(file: File | null = null) {
    if (this.disposed || this.state.activity === 'answering') return false;
    if (file) chooseGenomeFile([file]);
    const selection = ++this.selection;
    this.controller?.abort();
    this.update({ switching: true });
    await this.preparation;
    if (selection !== this.selection || this.disposed) return false;
    this.file = file;
    this.genome = file
      ? { kind: 'upload', available: false, name: file.name, label: file.name, bytes: file.size }
      : EXAMPLE_GENOME;
    this.history = [];
    this.prepared = null;
    this.search.dispose();
    this.update({
      genome: this.genome,
      switching: false,
      messages: [],
      error: null,
      indexReady: false,
      matchCount: 0,
      matchCacheInfo: null,
    });
    await this.prepare();
    return selection === this.selection && !this.disposed;
  }
  // Matches the genome, indexes its records for search and summarizes them. Reuses
  // the in-memory result, then matches saved in this browser, before scanning again.
  async prepareIndex(signal?: AbortSignal, id?: number) {
    const config = await this.readConfig(signal);
    if (config.catalog.phase !== 'ready')
      throw new Error(config.catalog.message || 'The prepared Genomewalk catalog is unavailable.');
    if (!config.localGenome?.available)
      throw new Error('Choose a supported genome file or use the public example.');
    const key = identity(config);
    const priorEvidence = this.history.findLast((turn) => turn.identity);
    if (priorEvidence && priorEvidence.identity !== key)
      throw new Error(
        'The genome or catalog changed. Start a new conversation before combining evidence.',
      );
    if (this.prepared?.identity === key) {
      const { source, total, result } = this.prepared;
      for (const step of ['catalog', 'matching', 'index'])
        this.step(id, step, {
          status: 'complete',
          summary: `Reused the complete in-memory index · ${result.matches.length.toLocaleString()} matches`,
          data: { source, total, counts: result.stats },
        });
      return this.prepared;
    }
    this.prepared = null;
    this.update({ indexReady: false });
    const report = (message: string) => {
      if (!signal?.aborted) this.update({ progressText: message });
    };
    const { source, total, result } =
      this.restoreSavedMatches(config, id) ??
      (await this.matchGenome(config, key, report, signal, id));
    const documents = result.matches.map(searchDocument);
    this.updateMessage(id, { result });
    this.step(id, 'index', {
      status: 'running',
      summary: 'Loading the embedding model and indexing matched annotations locally…',
    });
    const index = await this.search.call('index', { documents }, { signal, onProgress: report });
    signal?.throwIfAborted();
    this.step(id, 'index', {
      status: 'complete',
      summary: `${index.count.toLocaleString()} records indexed · ${index.dimensions} dimensions per token · cached in memory`,
      data: { model: EMBEDDING_MODEL, ...index },
    });
    this.prepared = {
      identity: key,
      source,
      total,
      result,
      documents,
      summary: buildCatalogSummary(result.matches),
    };
    this.update({
      indexReady: true,
      matchCount: result.matches.length,
    });
    return this.prepared;
  }
  // Matches saved in this browser for the same genome, reference and matcher version.
  private restoreSavedMatches(config: GenomeConfig, id?: number) {
    const cached = this.matchCache.read(matchCacheIdentity(config));
    this.update({ matchCacheInfo: cached.info });
    if (!cached.entry) return null;
    const { source, total, result } = cached.entry;
    this.update({
      matchCacheInfo: {
        ...cached.info,
        status: 'restored',
        message: `${result.matches.length.toLocaleString()} saved matches restored from this browser. Catalog download and genome scan skipped.`,
      },
    });
    this.step(id, 'catalog', {
      status: 'complete',
      summary: 'Reference data reused from this browser',
      data: { source, total },
    });
    this.step(id, 'matching', {
      status: 'complete',
      summary: 'Saved matches reused · no new scan needed',
      data: { counts: result.stats },
    });
    return cached.entry;
  }
  // Loads the reference, scans the genome for exact matches, reads their annotations
  // and saves the verified result in this browser.
  private async matchGenome(
    config: GenomeConfig,
    key: string,
    report: (message: string) => void,
    signal?: AbortSignal,
    id?: number,
  ) {
    this.step(id, 'catalog', { status: 'running', summary: 'Loading the ClinVar reference…' });
    const loaded = await loadCatalogKeys(config, {
      signal,
      fetchImpl: this.fetch,
      onProgress: report,
    });
    signal?.throwIfAborted();
    const { source, total } = loaded;
    this.step(id, 'catalog', {
      status: 'complete',
      summary: 'ClinVar reference ready',
      data: { source, total },
    });
    this.step(id, 'matching', {
      status: 'running',
      summary: 'Comparing your genome with ClinVar…',
    });
    report(
      this.genome.kind === 'example'
        ? 'Loading the public GIAB example (42 MB on first use), then matching locally…'
        : 'Matching the full catalog against your selected file…',
    );
    const matched = await this.matcher({
      config,
      file: this.file,
      candidates: loaded.candidates,
      lookup: loaded.lookup,
      signal,
      onProgress: ({ bytes, records }) =>
        report(
          `Matching locally · ${Math.min(100, Math.round((100 * bytes) / config.localGenome.bytes))}% read · ${records.toLocaleString()} records`,
        ),
    });
    signal?.throwIfAborted();
    report('Reading matched annotations through Genomewalk’s verified catalog stream…');
    const result = await hydrateGenomewalkMatches(matched, loaded.catalogue, signal, (p) =>
      report(`Reading matched annotations · ${Math.round(p * 100)}%`),
    );
    signal?.throwIfAborted();
    // Publish only a complete verified result for files that stayed unchanged.
    const current = await this.readConfig(signal);
    signal?.throwIfAborted();
    if (identity(current) !== key)
      throw new Error(
        'The genome or catalog changed during matching. Refresh local files and prepare again.',
      );
    this.update({
      matchCacheInfo: this.matchCache.write(matchCacheIdentity(config), { source, total, result }),
    });
    this.step(id, 'matching', {
      status: 'complete',
      summary: 'Genome comparison complete',
      data: { counts: result.stats },
    });
    return { source, total, result };
  }
  prepare() {
    if (this.preparation) return this.preparation;
    if (this.disposed || this.state.busy || this.state.switching) return Promise.resolve();
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    this.update({
      busy: true,
      activity: 'preparing',
      phase: 'checking',
      error: null,
      preparationJourney: createJourney(),
      progressText: 'Preparing local search…',
    });
    this.preparation = (async () => {
      try {
        if (this.file && !this.genome.cacheKey) {
          this.update({
            progressText: 'Checking your genome file and identifying its contents locally…',
          });
          const genome = await this.identify(this.file, {
            signal,
            onProgress: ({ bytes }) => {
              if (!signal.aborted)
                this.update({
                  progressText: `Identifying file locally · ${Math.round((100 * bytes) / this.file!.size)}%`,
                });
            },
          });
          signal.throwIfAborted();
          this.genome = genome;
          this.update({ genome });
        }
        await this.prepareIndex(signal);
        signal.throwIfAborted();
        this.update({ phase: 'ready' });
      } catch (error) {
        this.prepared = null;
        this.search.dispose();
        this.update({
          phase: signal.aborted ? 'stopped' : 'error',
          indexReady: false,
          preparationJourney: finishJourney(
            this.state.preparationJourney,
            signal.aborted ? 'stopped' : 'error',
            signal.aborted
              ? 'Preparation stopped'
              : error instanceof Error
                ? error.message
                : String(error),
          ),
          error: signal.aborted
            ? null
            : { message: error instanceof Error ? error.message : String(error) },
        });
      } finally {
        this.controller = null;
        this.preparation = null;
        this.update({ busy: false, activity: null, stopping: false, progressText: '' });
      }
    })();
    return this.preparation;
  }
  async send(text: string) {
    const question = text.trim();
    if (
      !question ||
      this.disposed ||
      this.state.busy ||
      this.state.switching ||
      this.local.state.phase !== 'ready' ||
      this.local.state.busy ||
      this.local.state.reserved
    )
      return false;
    const lease = this.local.reserve();
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    const userId = ++this.nextId;
    const id = ++this.nextId;
    this.update({
      busy: true,
      activity: 'answering',
      error: null,
      messages: [
        ...this.state.messages,
        { id: userId, role: 'user', content: question },
        {
          id,
          role: 'assistant',
          question,
          content: '',
          status: 'streaming',
          model: lease.model,
          journey: createJourney(),
        },
      ],
    });
    try {
      const prepared = await this.prepareIndex(signal, id);
      this.updateMessage(id, { result: prepared.result });
      signal.throwIfAborted();
      const turn = { id, question, signal, lease };
      // The summary's first paragraph holds the totals. Named examples follow it.
      const [catalogTotals = ''] = prepared.summary.split('\n\n', 1);
      const plan = await this.planQuestion(turn, catalogTotals);
      const ranked = await this.retrieve(prepared, plan, signal, id);
      await this.answerQuestion(turn, prepared, plan, ranked);
      this.end(id, 'complete');
    } catch (error) {
      const message =
        this.local.state.error?.message ||
        (error instanceof Error ? error.message : String(error)) ||
        String(error);
      this.updateMessage(id, { status: signal.aborted ? 'stopped' : 'error' });
      this.end(
        id,
        signal.aborted ? 'stopped' : 'error',
        signal.aborted ? 'Stopped by you' : message,
      );
      if (!signal.aborted) this.update({ error: { message } });
      // Worker cancellation terminates its private index. Rebuild explicitly.
      if (signal.aborted || !this.prepared || this.search.hasIndex === false) {
        this.prepared = null;
        this.search.dispose();
        this.update({ indexReady: false });
      }
    } finally {
      this.local.release(lease);
      this.controller = null;
      this.update({ busy: false, activity: null, stopping: false, progressText: '' });
    }
    return true;
  }
  private async planQuestion({ id, question, signal, lease }: QuestionTurn, summary: string) {
    this.step(id, 'query', {
      status: 'running',
      summary: 'Resolving the latest question and any references locally…',
    });
    const planning = await buildLocalQueryContext(
      this.local.countPromptTokens,
      question,
      this.history,
      lease.model,
      summary,
      lease.settings.planner,
    );
    const { messages: queryMessages, generation, ...historyBudget } = planning;
    let queryRequest: ModelRequest | undefined;
    const { raw, finishReason, usage } = await readCompletion(
      this.local.completePrivate(queryMessages, {
        signal,
        lease,
        generation,
        onRequest: (request) => {
          queryRequest = structuredClone(request);
          this.step(id, 'query', { data: { request: queryRequest, ...historyBudget } });
        },
      }),
    );
    const data = { request: queryRequest, raw, finishReason, usage, ...historyBudget };
    if (finishReason !== 'stop') {
      this.step(id, 'query', { data });
      if (finishReason === 'length')
        throw new Error(
          `${lease.model.shortLabel} reached a token limit while writing the search plan. Try another local model.`,
        );
      throw new Error('Local search planning did not finish normally. Please try again.');
    }
    const plan = parseLocalQuery(raw);
    this.step(id, 'query', {
      status: 'complete',
      summary: plan.query || 'Catalog overview',
      data: { ...data, response: plan, catalogSummary: summary },
    });
    return plan;
  }
  async retrieve(prepared: PreparedIndex, plan: SearchPlan, signal: AbortSignal, id: number) {
    const matches = prepared.result.matches;
    this.step(id, 'semantic', {
      status: 'running',
      summary: `Considering all ${matches.length.toLocaleString()} usable matches…`,
    });
    this.update({ progressText: 'Finding relevant matches locally…' });
    const ordered = plan.query
      ? rankSemantic(await this.search.call('score', { query: plan.query }, { signal }), matches)
      : rankCatalogForReview(matches);
    signal.throwIfAborted();
    const ordering = plan.query ? 'Semantic similarity' : 'Catalog review priority';
    const rows = ordered.slice(0, PREVIEW_LIMIT).map((hit) => ({
      ...hit,
      record: compactMatch(matches[hit.index]!),
      searchText: prepared.documents[hit.index]!,
    }));
    this.step(id, 'semantic', {
      status: 'complete',
      summary: `${matches.length.toLocaleString()} matches considered · ${ordering}`,
      data: {
        query: plan.query,
        total: matches.length,
        rows,
        scores: ordered,
      },
    });
    return ordered.map((hit) => matches[hit.index]!);
  }
  private async answerQuestion(
    { id, question, signal, lease }: QuestionTurn,
    prepared: PreparedIndex,
    plan: SearchPlan,
    ranked: MatchedRow[],
  ) {
    this.step(id, 'context', {
      status: 'running',
      summary: 'Preparing compact records within the selected model’s context budget…',
    });
    // Public metadata comes from Genomewalk's static shards, never a PubMed API.
    // Missing labels leave the original PMID links usable.
    const publicationLabels = await this.publications
      .load(ranked.slice(0, recordLimit(plan)).flatMap((row) => (row.pmids ?? '').split(',')))
      .catch(() => ({}));
    signal.throwIfAborted();
    const context = await buildAnswerContext(
      this.local.countPromptTokens,
      question,
      ranked,
      prepared.result,
      lease.model,
      plan,
      {
        publicationLabels,
        history: this.history,
        summary: prepared.summary,
        settings: lease.settings.answer,
      },
    );
    signal.throwIfAborted();
    const { messages, ...details } = context;
    this.updateMessage(id, { context: details });
    this.step(id, 'context', { data: { messages, ...details } });
    this.update({
      progressText: `${lease.model.shortLabel} is answering from the matched records…`,
    });
    const reply = this.local.completePrivate(messages, {
      signal,
      lease,
      generation: context.generation,
      onRequest: (request) => {
        this.updateMessage(id, { context: { ...details, submitted: true }, evidenceAnswer: true });
        this.step(id, 'context', {
          status: 'complete',
          summary: `${context.included} current records sent · ${context.historyTurns} earlier turns · ${context.inputTokens.toLocaleString()} input tokens`,
          data: { ...details, submitted: true, request: structuredClone(request) },
        });
        this.step(id, 'answer', {
          status: 'running',
          summary: 'Answering from relevant candidates…',
        });
      },
    });
    // Show progress while streaming; only complete answers enter the conversation.
    const { raw, finishReason, usage } = await readCompletion(reply, (progress) =>
      this.updateMessage(id, progress),
    );
    signal.throwIfAborted();
    this.step(id, 'answer', { data: { raw, finishReason, usage } });
    if (finishReason !== 'stop' || !raw.trim())
      throw new Error('The local answer did not finish normally. Please try again.');
    // Store complete generated exchanges; source records are fetched for each new question.
    this.history.push({
      identity: prepared.identity,
      question,
      answer: raw,
    });
    this.updateMessage(id, {
      status: 'complete',
      content: raw,
      usage,
      finishReason,
    });
    this.step(id, 'answer', {
      status: 'complete',
      summary: 'Answered directly from the supplied candidates',
      data: { raw, finishReason, usage },
    });
  }
  end(id: number, status: StepStatus, reason?: string) {
    const m = this.state.messages.find((m) => m.id === id);
    this.updateMessage(id, { journey: finishJourney(m!.journey!, status, reason) });
  }
  stop() {
    this.update({ stopping: true });
    this.controller?.abort();
  }
  clear() {
    if (!this.state.busy) {
      this.history = [];
      this.update({ messages: [], error: null });
    }
  }
  forget() {
    if (!this.state.busy && !this.state.switching) {
      this.clear();
      this.prepared = null;
      this.search.dispose();
      this.update({
        phase: 'stopped',
        indexReady: false,
        matchCount: 0,
        preparationJourney: createJourney(),
        matchCacheInfo: this.matchCache.clear(),
      });
    }
  }
  dispose() {
    this.disposed = true;
    ++this.selection;
    this.controller?.abort();
    this.search.dispose();
    this.history = [];
    this.prepared = null;
    this.file = null;
    this.listeners.clear();
  }
}
export const chatSession = new ChatSession();
if (import.meta.hot) import.meta.hot.dispose(() => chatSession.dispose());
