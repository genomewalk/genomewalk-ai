import type {
  CountPromptTokens,
  MatchedRow,
  MatchResult,
  ModelProfile,
  ReferenceRecord,
  SearchPlan,
  SamplingEdits,
} from './types.ts';
import { localModelRequest } from './local-model-request.ts';
import { markdownLink } from './local-evidence.ts';
import { compactMatch } from './match-reference.ts';
import { buildCatalogSummary } from './catalog-summary.ts';
import { ANSWER_PROMPT, SHORT_RETRY_PROMPT } from '../prompts/answer.ts';
import { recordLimit, EVIDENCE_ANSWER, PAPER_LINK_LIMIT } from '../config/evidence-answer.ts';
import { fitConversation, ContextBudgetExceeded } from './conversation-context.ts';
import type { ConversationTurn } from './conversation-context.ts';
import { buildReferenceRecord, buildAnswerReference } from './evidence-answer.ts';
import type { PublicationLabels } from '../vendor/genomewalk/catalogues/publication-format.ts';

function recordTexts(records: ReferenceRecord[]) {
  return buildAnswerReference({ records }).records.map((record) => {
    const heading = [record.gene, ...record.variants, record.clinvar, record.gnomad]
      .filter((source) => source !== null)
      .map(({ name, link }) => markdownLink(name, link))
      .join(' · ');
    const papers = record.papers
      .slice(0, PAPER_LINK_LIMIT)
      .map(({ name, link }) => markdownLink(name, link));
    return [heading, record.description, ...papers].filter(Boolean).join('\n');
  });
}

export async function buildAnswerContext(
  countPromptTokens: CountPromptTokens,
  question: string,
  rows: MatchedRow[],
  result: Pick<MatchResult, 'matches'>,
  profile: ModelProfile,
  plan: SearchPlan,
  {
    settings,
    maxNewRecords = recordLimit(plan),
    publicationLabels,
    history = [],
    summary = buildCatalogSummary(result.matches),
  }: {
    settings?: SamplingEdits;
    maxNewRecords?: number;
    publicationLabels?: PublicationLabels;
    history?: ConversationTurn[];
    summary?: string;
  } = {},
) {
  const limit = recordLimit(plan);
  if (
    !Number.isInteger(maxNewRecords) ||
    maxNewRecords < (plan.overview ? 0 : 1) ||
    maxNewRecords > limit
  )
    throw new Error(
      `New-record limit must be an integer from ${plan.overview ? 0 : 1} to ${limit}.`,
    );
  const records: ReferenceRecord[] = [];
  const consideredRows: { citation: string; gene?: string; status: string }[] = [];
  const fit = (candidates: ReferenceRecord[], turns: ConversationTurn[]) =>
    fitConversation(countPromptTokens, turns, profile, {
      system: [ANSWER_PROMPT, summary].join('\n\n'),
      question: [
        ...recordTexts(candidates),
        candidates.length && plan.query ? `Search topic: ${plan.query}\n\n${question}` : question,
      ].join('\n\n'),
      generation: { max_tokens: EVIDENCE_ANSWER.maxTokens, ...settings },
    });

  for (const row of rows.slice(0, maxNewRecords)) {
    const record = buildReferenceRecord(
      compactMatch(row),
      `v${records.length + 1}`,
      publicationLabels,
    );
    let status = 'included';
    try {
      await fit([...records, record], []);
      records.push(record);
    } catch (error) {
      if (!(error instanceof ContextBudgetExceeded)) throw error;
      status = 'context_budget';
    }
    consideredRows.push({ citation: row.citation, gene: row.gene, status });
  }

  const context = await fit(records, history);
  return {
    ...context,
    catalogSummary: summary,
    recordReference: { records },
    included: records.length,
    omitted: rows.length - records.length,
    maxNewRecords,
    consideredRows,
  };
}

export async function fitShortRetry(
  countPromptTokens: CountPromptTokens,
  profile: ModelProfile,
  context: Awaited<ReturnType<typeof buildAnswerContext>>,
  previous?: ConversationTurn,
) {
  const messages = [...context.messages];
  messages[0] = {
    role: 'system',
    content: [SHORT_RETRY_PROMPT, context.catalogSummary].join('\n\n'),
  };
  const measure = () => countPromptTokens(localModelRequest(profile, messages, context.generation));
  // If the previous exchange supplied the only source, restore it in that exchange.
  // Keep every already-fitted question and the full output allowance.
  if (!context.included && context.historyTurns && previous?.firstRecord) {
    const index = messages.length - 3;
    messages[index] = {
      role: 'user',
      content: [recordTexts([previous.firstRecord])[0], previous.question].join('\n\n'),
    };
    const inputTokens = await measure();
    if (inputTokens <= context.inputTokenLimit) return { ...context, messages, inputTokens };
    messages[index] = context.messages[index]!;
  }
  const inputTokens = await measure();
  return inputTokens <= context.inputTokenLimit ? { ...context, messages, inputTokens } : null;
}
