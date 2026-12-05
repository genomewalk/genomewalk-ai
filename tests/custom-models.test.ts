import test from 'node:test';
import assert from 'node:assert/strict';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import { LOCAL_MODELS } from '../src/config/models/index.ts';
import { localModelRequest } from '../src/lib/local-model-request.ts';
import { QUERY_GENERATION } from '../src/config/search.ts';
import {
  findModel,
  loadCustomModels,
  modelIdFromLink,
  resolveCustomModel,
  saveCustomModels,
} from '../src/lib/custom-models.ts';

const id = 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC';
const settings = (context: unknown) => async (url: RequestInfo | URL) => {
  assert.equal(
    String(url),
    `https://huggingface.co/mlc-ai/${id}/resolve/main/mlc-chat-config.json`,
  );
  return Response.json({ context_window_size: context });
};

test('a model link must name a WebLLM-compiled Hugging Face repository', () => {
  for (const link of [id, `mlc-ai/${id}`, ` https://huggingface.co/mlc-ai/${id}/tree/main `])
    assert.equal(modelIdFromLink(link), id);
  assert.throws(() => modelIdFromLink('https://example.com/mlc-ai/' + id), /huggingface\.co/);
  assert.throws(() => modelIdFromLink('https://huggingface.co/someone/model-GGUF'), /WebLLM/);
  assert.throws(() => modelIdFromLink('  '), /WebLLM/);
});

test('an added model uses the pinned catalog and a capped context that fits the app budget', async () => {
  const profile = await resolveCustomModel(id, { fetchImpl: settings(131072) });
  assert.deepEqual(profile, {
    id,
    modelId: id,
    label: 'Hermes-3-Llama-3.2-3B',
    shortLabel: 'Hermes-3-Llama-3.2-3B',
    contextWindowTokens: 32768,
    custom: true,
  });
  assert.ok(prebuiltAppConfig.model_list.some((record) => record.model_id === profile.modelId));
  saveCustomModels([profile]);
  assert.deepEqual(loadCustomModels(), [profile]);
  assert.equal(findModel(id), profile);
  assert.equal(findModel('qwen3-4b').modelId, 'Qwen3-4B-q4f16_1-MLC');
  await assert.rejects(resolveCustomModel(id, { fetchImpl: settings(131072) }), /already/);
  saveCustomModels([]);
  assert.throws(() => findModel(id), /Unknown local model/);
});

test('unsupported, built-in, non-chat and small-context models are refused', async () => {
  const never = async () => assert.fail('No request expected');
  await assert.rejects(resolveCustomModel('Not-A-Model-MLC', { fetchImpl: never }), /can run/);
  await assert.rejects(
    resolveCustomModel('Qwen3-4B-q4f16_1-MLC', { fetchImpl: never }),
    /already in your list/,
  );
  await assert.rejects(
    resolveCustomModel('snowflake-arctic-embed-m-q0f32-MLC-b4', { fetchImpl: never }),
    /text chat/,
  );
  await assert.rejects(resolveCustomModel(id, { fetchImpl: settings(4096) }), /4,096 tokens/);
  await assert.rejects(resolveCustomModel(id, { fetchImpl: settings('x') }), /unknown number/);
  await assert.rejects(
    resolveCustomModel(id, { fetchImpl: async () => new Response('', { status: 404 }) }),
    /Could not read/,
  );
});

test('the family catalog hides builds below the minimum and only lists checked WebLLM builds', async () => {
  const { modelFacts } = await import('../src/lib/webllm.ts');
  const { supported } = await modelFacts([]);
  assert.ok(supported.every((model) => model.context >= 8192));
  for (const profile of LOCAL_MODELS) {
    assert.ok(profile.contextWindowTokens >= 8192);
    if (!profile.weightsFile) assert.ok(supported.some((model) => model.id === profile.modelId));
  }
  assert.ok(!supported.some((model) => model.id === 'Phi-3-mini-4k-instruct-q4f16_1-MLC'));
  assert.ok(!supported.some((model) => model.id === 'Hermes-2-Pro-Mistral-7B-q4f16_1-MLC'));
});

test('a failed build stays out of the picker when previously saved or pasted as a link', async () => {
  const failedIds = ['Phi-4-mini-instruct-q4f16_1-MLC', 'Mistral-7B-Instruct-v0.3-q4f16_1-MLC'];
  const profile = await resolveCustomModel(id, { fetchImpl: settings(131072) });
  saveCustomModels([
    ...failedIds.map((modelId) => ({ ...profile, id: modelId, modelId })),
    { ...profile, id: 'small', modelId: 'small', contextWindowTokens: 4096 },
    profile,
  ]);
  try {
    assert.deepEqual(loadCustomModels(), [profile]);
    const { modelFacts } = await import('../src/lib/webllm.ts');
    const { supported } = await modelFacts([]);
    for (const failed of failedIds) {
      assert.ok(!supported.some((model) => model.id === failed));
      assert.throws(() => findModel(failed), /Unknown local model/);
      await assert.rejects(
        resolveCustomModel('https://huggingface.co/mlc-ai/' + failed, {
          fetchImpl: async () => assert.fail('No download expected'),
        }),
        /failed repeated answer checks/,
      );
    }
  } finally {
    saveCustomModels([]);
  }
});

test('each picker entry uses shared answer sampling and isolated planner settings, including previously saved builds', async () => {
  const { modelFacts } = await import('../src/lib/webllm.ts');
  const { supported } = await modelFacts([]);
  const messages = [{ role: 'user' as const, content: 'Explain the record.' }];
  // Earlier versions saved these sampler fields inside custom profiles.
  const legacy = supported.map(({ id, context }) => ({
    id,
    modelId: id,
    label: id,
    shortLabel: id,
    custom: true,
    contextWindowTokens: Math.min(context, 32768),
    generation: { temperature: 1.9, seed: 42 },
    extraBody: { enable_thinking: true },
  }));
  const hybrids = new Set([
    'Qwen3-0.6B',
    'Qwen3-1.7B',
    'Qwen3-4B',
    'Qwen3-8B',
    'Qwen3.5-4B',
    'Qwen3.5-9B',
  ]);
  saveCustomModels(legacy);
  try {
    for (const entry of supported) {
      const profile = LOCAL_MODELS.find((m) => m.modelId === entry.id) ?? findModel(entry.id);
      const answer = localModelRequest(profile, messages, { max_tokens: 2048 });
      const hybrid = hybrids.has(entry.id.replace(/-q4f16_1-MLC$/, ''));
      assert.equal(answer.temperature, 0.7, entry.id);
      assert.equal(answer.top_p, 0.8, entry.id);
      assert.equal(answer.presence_penalty, hybrid ? 1.5 : 0, entry.id);
      assert.equal(answer.frequency_penalty, 0, entry.id);
      assert.equal(answer.repetition_penalty, 1, entry.id);
      assert.deepEqual(
        answer.extra_body,
        hybrid ? { enable_thinking: false } : undefined,
        entry.id,
      );
      assert.equal(answer.seed, undefined);
      const planner = localModelRequest(profile, messages, QUERY_GENERATION);
      assert.equal(planner.temperature, 0);
      assert.equal(planner.top_p, 1);
      assert.equal(planner.seed, 42);
      assert.equal(planner.max_tokens, 512);
      assert.equal(planner.presence_penalty, 0);
      assert.deepEqual(planner.extra_body, {});
      assert.deepEqual(planner.response_format, QUERY_GENERATION.response_format);
    }
  } finally {
    saveCustomModels([]);
  }
});
