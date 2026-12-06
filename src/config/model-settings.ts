import { answerGeneration, EVIDENCE_ANSWER } from './evidence-answer.ts';
import { QUERY_SAMPLING } from './search.ts';
import type { ModelProfile, ModelSettings, SamplingEdits } from '../lib/types.ts';

export const stages = ['planner', 'answer'] as const;
type Stage = (typeof stages)[number];
interface Control {
  key: Exclude<keyof SamplingEdits, 'extra_body'>;
  name: string;
  hint: string;
  min: number;
  max: number;
  integer?: boolean;
}

export function modelControls(profile: ModelProfile): Control[] {
  const controls: Control[] = [
    {
      key: 'temperature',
      name: 'Temperature',
      hint: 'Zero picks the most likely token.',
      min: 0,
      max: 2,
    },
    {
      key: 'top_p',
      name: 'Top-p',
      hint: 'Limits token choices when sampling.',
      min: 0.001,
      max: 1,
    },
    {
      key: 'max_tokens',
      name: 'Output limit',
      hint: 'Tokens reserved within the context window.',
      min: 1,
      max: profile.contextWindowTokens - 1,
      integer: true,
    },
    {
      key: 'seed',
      name: 'Seed',
      hint: 'Leave blank for a fresh seed.',
      min: 0,
      max: 2147483647,
      integer: true,
    },
  ];
  if (!profile.weightsFile)
    controls.push(
      {
        key: 'presence_penalty',
        name: 'Presence penalty',
        hint: 'Positive values favor unused tokens.',
        min: -2,
        max: 2,
      },
      {
        key: 'frequency_penalty',
        name: 'Frequency penalty',
        hint: 'Positive values discourage frequent tokens.',
        min: -2,
        max: 2,
      },
      {
        key: 'repetition_penalty',
        name: 'Repetition penalty',
        hint: 'Values above one discourage repetition.',
        min: 0.01,
        max: 2,
      },
    );
  return controls;
}

export function settingRange({ min, max, integer }: Control) {
  const bounds = `${min.toLocaleString()} to ${max.toLocaleString()}`;
  return integer ? `${bounds} (whole numbers)` : bounds;
}

export function stageDefaults(profile: ModelProfile, stage: Stage) {
  return stage === 'planner'
    ? QUERY_SAMPLING
    : { ...answerGeneration(profile), max_tokens: EVIDENCE_ANSWER.maxTokens };
}

export function canSetAnswerThinking(profile: ModelProfile) {
  return Boolean(
    profile.weightsFile || answerGeneration(profile).extra_body?.enable_thinking === false,
  );
}

// Store only departures from the app policy. A blank answer seed stays absent in the request.
export function readModelSettings(profile: ModelProfile, form: FormData): ModelSettings {
  const settings: ModelSettings = {};
  for (const stage of stages) {
    const edits: SamplingEdits = {};
    const defaults = stageDefaults(profile, stage);
    for (const field of modelControls(profile)) {
      const raw = form.get(stage + '.' + field.key);
      if (typeof raw !== 'string') throw new Error('Missing setting: ' + field.name);
      if (field.key === 'seed' && raw === '') {
        if (defaults.seed != null) edits.seed = null;
        continue;
      }
      const value = Number(raw);
      if (
        raw.trim() === '' ||
        !Number.isFinite(value) ||
        value < field.min ||
        value > field.max ||
        (field.integer && !Number.isInteger(value))
      )
        throw new Error(`${field.name} must be within ${settingRange(field)}.`);
      if (value !== defaults[field.key]) edits[field.key] = value;
    }
    if (stage === 'answer' && canSetAnswerThinking(profile) && form.has('thinking'))
      edits.extra_body = { enable_thinking: true };
    if (Object.keys(edits).length) settings[stage] = edits;
  }
  return settings;
}
