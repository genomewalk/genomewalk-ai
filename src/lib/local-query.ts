import type { ModelProfile, SearchPlan, CountPromptTokens, SamplingEdits } from './types.ts';
import type { ConversationTurn } from './conversation-context.ts';
import { LOCAL_QUERY_PROMPT } from '../prompts/query.ts';
import { QUERY_GENERATION, QUERY_SAMPLING } from '../config/search.ts';
import { fitConversation } from './conversation-context.ts';

export function parseLocalQuery(text: string): SearchPlan {
  const plan = JSON.parse(text);
  if (plan && !Array.isArray(plan) && Object.keys(plan).length === 1) {
    if (plan.overview === true) return plan;
    if (typeof plan.query === 'string' && plan.query.trim() && plan.query.length <= 1000)
      return plan;
  }
  throw new Error('The local model returned an invalid search plan. Please try again.');
}

export function buildLocalQueryContext(
  countPromptTokens: CountPromptTokens,
  question: string,
  previous: ConversationTurn[],
  profile: ModelProfile,
  summary: string,
  settings?: SamplingEdits,
) {
  // LiteRT needs a text request for the JSON that WebLLM enforces during decoding.
  if (profile.weightsFile)
    return fitConversation(countPromptTokens, previous, profile, {
      system: `You are a search query planner. ${LOCAL_QUERY_PROMPT}\n\n${summary}`,
      question: `Question: ${question}\nReturn the search plan immediately, without reasoning or Markdown. Use {"overview":true} or {"query":"subject"}. Search plan:`,
      generation: { ...QUERY_SAMPLING, ...settings },
    });
  return fitConversation(countPromptTokens, previous, profile, {
    system: `${summary}\n\n${LOCAL_QUERY_PROMPT}`,
    question,
    generation: { ...QUERY_GENERATION, ...settings },
  });
}
