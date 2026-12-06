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
import { compactMatch } from './match-reference.ts';
import { buildCatalogSummary } from './catalog-summary.ts';
import { ANSWER_PROMPT } from '../prompts/answer.ts';
import { recordLimit, EVIDENCE_ANSWER } from '../config/evidence-answer.ts';
import { fitConversation, ContextBudgetExceeded } from './conversation-context.ts';
import type { ConversationTurn } from './conversation-context.ts';
import { buildReferenceRecord, buildAnswerReference } from './evidence-answer.ts';
import type { PublicationLabels } from '../vendor/genomewalk/catalogues/publication-format.ts';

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
  if (!Number.isInteger(maxNewRecords) || maxNewRecords < 1 || maxNewRecords > limit)
    throw new Error(`New-record limit must be an integer from 1 to ${limit}.`);
  const records: ReferenceRecord[] = [];
  const consideredRows: { citation: string; gene?: string; status: string }[] = [];
  const fit = (candidates: ReferenceRecord[], turns: ConversationTurn[]) =>
    fitConversation(countPromptTokens, turns, profile, {
      system: ANSWER_PROMPT,
      question: [
        `Matched variant records:\n${JSON.stringify(buildAnswerReference({ records: candidates }).records)}`,
        summary,
        plan.query ? `Search topic: ${plan.query}` : 'Record order: catalog review priority.',
        `Question: ${question}`,
      ].join('\n\n'),
      generation: { max_tokens: EVIDENCE_ANSWER.maxTokens, ...settings },
    });

  // Give complete records priority over conversation history.
  for (const row of rows.slice(0, maxNewRecords)) {
    let status = 'included';
    try {
      const record = buildReferenceRecord(
        compactMatch(row),
        `v${records.length + 1}`,
        publicationLabels,
      );
      await fit([...records, record], []);
      records.push(record);
    } catch (error) {
      if (!(error instanceof ContextBudgetExceeded)) throw error;
      status = 'context_budget';
    }
    consideredRows.push({ citation: row.citation, gene: row.gene, status });
  }

  const context = await fit(records, history);
  const headings = buildAnswerReference({ records }).records.flatMap((record) => {
    const links = [record.gene, ...record.variants, record.clinvar, record.gnomad]
      .filter((source) => source !== null)
      .map(({ name, link }) => {
        const label = name.replace(/[\\[\]*_`~]/g, (char) => '\\' + char);
        const url = link.replace(/[\\()]/g, (char) => '\\' + char);
        return `[${label}](${url})`;
      });
    return links.length ? [`### ${links.join(' · ')}`] : [];
  });

  // Supply copyable links only in spare space after fitting the original records and history.
  if (headings.length) {
    const latest = context.messages.at(-1)!;
    const content = [
      latest.content,
      headings.join('\n'),
      'Copy each relevant linked heading in full. Below it, use concise plain-text bullets without bracketed source labels.',
    ].join('\n\n');
    const messages = [...context.messages.slice(0, -1), { ...latest, content }];
    const inputTokens = await countPromptTokens(
      localModelRequest(profile, messages, context.generation),
    );
    if (inputTokens <= context.inputTokenLimit) {
      context.messages = messages;
      context.inputTokens = inputTokens;
    }
  }

  return {
    ...context,
    recordReference: { records },
    included: records.length,
    omitted: rows.length - records.length,
    maxNewRecords,
    consideredRows,
  };
}
