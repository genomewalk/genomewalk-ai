import type { Generation, ModelProfile, ModelMessage, ModelRequest, ModelChunk } from './types.ts';
import { answerGeneration } from '../config/evidence-answer.ts';

// A fresh standard WebLLM request for both ordinary chat and private inference.
// Model-specific options never carry over from the previously selected model.
export function localModelRequest(
  profile: ModelProfile,
  messages: ModelMessage[],
  generation: Generation = {},
): ModelRequest {
  return {
    model: profile.modelId,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...answerGeneration(profile),
    max_tokens: profile.contextWindowTokens,
    ...generation,
  };
}

export async function readCompletion(
  chunks: AsyncIterable<ModelChunk>,
  onProgress?: (progress: {
    content: string;
    finishReason: ModelChunk['choices'][number]['finish_reason'];
    usage: ModelChunk['usage'];
  }) => void,
) {
  let raw = '';
  let finishReason;
  let usage;
  for await (const chunk of chunks) {
    const choice = chunk.choices?.[0];
    raw += choice?.delta?.content ?? '';
    finishReason = choice?.finish_reason ?? finishReason;
    usage = chunk.usage ?? usage;
    onProgress?.({ content: raw, finishReason, usage });
  }
  return { raw, finishReason, usage };
}
