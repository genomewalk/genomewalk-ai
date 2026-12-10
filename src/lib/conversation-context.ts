import type {
  Generation,
  ReferenceRecord,
  ModelMessage,
  ModelProfile,
  CountPromptTokens,
} from './types.ts';
import { localModelRequest } from './local-model-request.ts';

export interface ConversationTurn {
  question: string;
  answer: string;
  identity?: string;
  firstRecord?: ReferenceRecord;
}

export class ContextBudgetExceeded extends Error {
  constructor() {
    super('The question and reference exceed this model’s context budget.');
  }
}

// Measure the same formatted request we send, including the assistant's reply header.
export async function fitConversation<G extends Generation & { max_tokens: number }>(
  countPromptTokens: CountPromptTokens,
  previous: ConversationTurn[],
  profile: ModelProfile,
  { system, question, generation }: { system: string; question: string; generation: G },
) {
  const systemMessage: ModelMessage = { role: 'system', content: system };
  const latest: ModelMessage = { role: 'user', content: question };
  let messages = [systemMessage, latest];
  const request = localModelRequest(profile, messages, generation);
  const responseTokenLimit = generation.max_tokens;
  const inputTokenLimit = profile.contextWindowTokens - responseTokenLimit;
  let inputTokens = await countPromptTokens(request);
  if (inputTokens > inputTokenLimit) throw new ContextBudgetExceeded();

  let firstTurn = previous.length;
  while (firstTurn > 0) {
    const turn = previous[firstTurn - 1]!;
    const candidate: ModelMessage[] = [
      systemMessage,
      { role: 'user', content: turn.question },
      { role: 'assistant', content: turn.answer },
      ...messages.slice(1),
    ];
    const tokens = await countPromptTokens({ ...request, messages: candidate });
    if (tokens > inputTokenLimit) break;
    messages = candidate;
    inputTokens = tokens;
    firstTurn--;
  }
  return {
    contextWindowTokens: profile.contextWindowTokens,
    responseTokenLimit,
    inputTokenLimit,
    inputTokens,
    messages,
    generation,
    historyTurns: previous.length - firstTurn,
    omittedHistoryTurns: firstTurn,
    submitted: false,
  };
}
