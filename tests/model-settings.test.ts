import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canSetAnswerThinking,
  modelControls,
  readModelSettings,
  stageDefaults,
  stages,
} from '../src/config/model-settings.ts';
import { LOCAL_MODELS } from '../src/config/models/index.ts';

test('applying the displayed defaults leaves both requests untouched across model runtimes', () => {
  for (const profile of LOCAL_MODELS) {
    const form = new FormData();
    const fields = modelControls(profile);
    for (const stage of stages) {
      const defaults = stageDefaults(profile, stage);
      for (const field of fields)
        form.set(stage + '.' + field.key, String(defaults[field.key] ?? ''));
    }
    assert.deepEqual(readModelSettings(profile, form), {});
    assert.equal(
      fields.some((field) => field.key === 'presence_penalty'),
      !profile.weightsFile,
    );
    form.set('planner.seed', '');
    form.set('answer.temperature', '0');
    form.set('thinking', 'on');
    assert.deepEqual(readModelSettings(profile, form), {
      planner: { seed: null },
      answer: {
        temperature: 0,
        ...(canSetAnswerThinking(profile) ? { extra_body: { enable_thinking: true } } : {}),
      },
    });
    form.set('answer.max_tokens', String(profile.contextWindowTokens));
    assert.throws(() => readModelSettings(profile, form), /Output limit/);
  }
});
