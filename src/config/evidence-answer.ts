import type { Generation, ModelProfile, SearchPlan } from '../lib/types.ts';

export const PAPER_LINK_LIMIT = 5;
export const RECORD_LIMIT = { overview: 0, topic: 5 } as const;
export const recordLimit = (plan?: SearchPlan) =>
  plan?.overview ? RECORD_LIMIT.overview : RECORD_LIMIT.topic;
export const EVIDENCE_ANSWER = Object.freeze({ maxTokens: 2048 });

// One sampling policy for built-in, saved and newly added models. Answer seeds
// are intentionally unset. LiteRT supports temperature and top-p but no penalties.
const answerSampling = Object.freeze({ temperature: 0.7, top_p: 0.8 });

export function answerGeneration(profile: ModelProfile): Generation {
  if (profile.weightsFile) return answerSampling;
  // Only the pinned hybrid Qwen3/3.5 chat templates support this answer prefix.
  const hybridQwen = /^Qwen3(?:\.5)?-\d+(?:\.\d+)?B-q/.test(profile.modelId);
  return {
    ...answerSampling,
    presence_penalty: hybridQwen ? 1.5 : 0,
    frequency_penalty: 0,
    repetition_penalty: 1,
    ...(hybridQwen ? { extra_body: { enable_thinking: false } } : {}),
  };
}
