import {
  Engine,
  getOrLoadGlobalLiteRtLm,
  unloadLiteRtLm,
  SamplerType,
  type Conversation,
} from '@litert-lm/core';
import type { EngineOptions, ModelEngine, ModelRequest, ModelChunk } from './types.ts';

export async function createLocalEngine({
  profile,
  file,
  onProgress,
}: EngineOptions): Promise<ModelEngine> {
  if (!file || file.name !== profile.weightsFile?.name)
    throw new Error(
      `Choose ${profile.weightsFile?.name} from the ${profile.label} row in the model picker.`,
    );
  onProgress({ progress: 0, text: 'Opening the local LiteRT-LM runtime…' });
  const assets = import.meta.env.DEV ? 'node_modules/@litert-lm/core/wasm/' : 'assets/';
  await getOrLoadGlobalLiteRtLm(new URL(import.meta.env.BASE_URL + assets, location.origin).href);
  onProgress({ progress: 0.2, text: `Loading ${profile.label} from the selected model file…` });
  const engine = await Engine.create({
    model: file,
    benchmarkEnabled: true,
    mainExecutorSettings: {
      maxNumTokens: profile.contextWindowTokens,
      maxNumImages: 0,
      backendConfig: { use_autosized_ringbuffers: true },
    },
  });

  let active: Conversation | undefined;
  let unloading: Promise<void> | undefined;
  let lastCount: { key: string; tokens: number } | undefined;
  const open = (request: ModelRequest, max: number) => {
    return engine.createConversation({
      preface: {
        messages: request.messages.slice(0, -1).map((message) => ({ ...message })),
        extra_context: { enable_thinking: request.extra_body?.enable_thinking ?? false },
      },
      filterChannelContentFromKvCache: false,
      sessionConfig: {
        maxOutputTokens: max,
        samplerParams: {
          type: request.temperature === 0 ? SamplerType.GREEDY : SamplerType.TOP_P,
          temperature: request.temperature ?? undefined,
          p: request.top_p ?? undefined,
          // LiteRT validates a positive candidate count even for its top-p sampler.
          k: request.temperature === 0 ? 1 : 64,
          seed: request.seed ?? undefined,
        },
      },
    });
  };
  const unload = () => {
    active?.cancel();
    return (unloading ??= engine.delete().finally(unloadLiteRtLm));
  };
  return {
    async countPromptTokens(request) {
      const key = JSON.stringify([request.messages, request.extra_body?.enable_thinking ?? false]);
      if (key === lastCount?.key) return lastCount.tokens;
      // LiteRT exposes token counts on an evaluated conversation. Measure one decode
      // step in a disposable conversation with the same template used for generation.
      const chat = await open(request, 1);
      try {
        const result = await chat.sendMessage({ ...request.messages.at(-1)! });
        if (result.finish_reason === 'max_tokens') return Infinity;
        const { lastDecodeTokenCount } = await chat.getBenchmarkInfo();
        const tokens = (await chat.getTokenCount()) - lastDecodeTokenCount;
        lastCount = { key, tokens };
        return tokens;
      } catch (error) {
        if (error instanceof Error && /input token ids are too long/i.test(error.message))
          return Infinity;
        throw error;
      } finally {
        await chat.delete();
      }
    },
    async *complete(request) {
      const max = request.max_tokens ?? profile.contextWindowTokens;
      const chat = await open(request, max);
      active = chat;
      const reader = chat.sendMessageStreaming({ ...request.messages.at(-1)! }).getReader();
      let finish: ModelChunk['choices'][number]['finish_reason'];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.finish_reason) finish = value.finish_reason === 'stop' ? 'stop' : 'length';
          const text =
            typeof value.content === 'string'
              ? value.content
              : value.content?.map((part) => (part.type === 'text' ? part.text : '')).join('');
          if (text) yield { choices: [{ delta: { content: text } }] };
        }
        const { lastDecodeTokenCount: output } = await chat.getBenchmarkInfo();
        const total = await chat.getTokenCount();
        // The SDK reports "stop" for both EOS and exhaustion of maxOutputTokens.
        if (output >= max) finish = 'length';
        yield {
          choices: [{ delta: {}, finish_reason: finish }],
          usage: { prompt_tokens: total - output, completion_tokens: output, total_tokens: total },
        };
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
        active = undefined;
        lastCount = undefined;
        await chat.delete();
      }
    },
    // Each request owns a fresh conversation and releases it in finally.
    async reset() {},
    interrupt() {
      active?.cancel();
    },
    unload,
    dispose() {
      void unload().catch(() => {});
    },
  };
}
