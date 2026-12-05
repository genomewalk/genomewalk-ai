import type { EngineOptions, ModelEngine, ModelRequest } from './types.ts';
import { WebWorkerMLCEngine, hasModelInCache, prebuiltAppConfig } from '@mlc-ai/web-llm';
import { browserModelChecks, MIN_CONTEXT_TOKENS } from '../config/models/browser-checks.ts';

export type ModelFacts = Record<string, { memoryMB?: number; cached: boolean }>;
export interface SupportedModel {
  id: string;
  context: number;
  memoryMB?: number;
}

// Picker details from the installed release: the chat models it can run (standard
// 4-bit builds), plus memory need and cached state for the models already listed.
export async function modelFacts(modelIds: string[]) {
  const supported: SupportedModel[] = prebuiltAppConfig.model_list.flatMap((entry) => {
    const context = browserModelChecks[entry.model_id];
    return typeof context === 'number' && context >= MIN_CONTEXT_TOKENS
      ? [{ id: entry.model_id, context, memoryMB: entry.vram_required_MB }]
      : [];
  });
  const facts: ModelFacts = {};
  for (const id of modelIds) {
    const record = prebuiltAppConfig.model_list.find((entry) => entry.model_id === id);
    const cached = await hasModelInCache(id, prebuiltAppConfig).catch(() => false);
    facts[id] = { memoryMB: record?.vram_required_MB, cached };
  }
  return { facts, supported };
}

class LocalWorkerEngine extends WebWorkerMLCEngine {
  countPromptTokens(request: ModelRequest) {
    return this.getPromise<number>({
      kind: 'customRequest',
      uuid: crypto.randomUUID(),
      content: { requestName: 'countPromptTokens', requestMessage: JSON.stringify(request) },
    });
  }
}

// Use the weights AND compiled WASM paired by the installed WebLLM release.
export async function createLocalEngine({
  profile,
  onProgress,
  onFatal,
}: EngineOptions): Promise<ModelEngine> {
  const model = prebuiltAppConfig.model_list.find((entry) => entry.model_id === profile.modelId);
  if (!model) throw new Error(`The installed WebLLM release does not support ${profile.modelId}.`);

  const worker = new Worker(new URL('webllm.worker.ts', import.meta.url), { type: 'module' });
  let rejectFailure!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => {
    rejectFailure = reject;
  });
  // Also handle an idle worker failing when there is no RPC waiting on it.
  failure.catch(() => {});
  const fail = (event: Event) => {
    const error = new Error(
      ('message' in event && String(event.message)) ||
        'The local model worker stopped unexpectedly. Reload the model to continue.',
    );
    rejectFailure(error);
    onFatal(error);
    worker.terminate();
  };
  worker.addEventListener('error', fail);
  worker.addEventListener('messageerror', fail);
  const guard = <T>(operation: Promise<T>): Promise<T> => Promise.race([operation, failure]);
  const dispose = () => {
    worker.removeEventListener('error', fail);
    worker.removeEventListener('messageerror', fail);
    rejectFailure(new Error('The local model was unloaded.'));
    worker.terminate();
  };

  try {
    const engine = new LocalWorkerEngine(worker, {
      initProgressCallback: onProgress,
      appConfig: { ...prebuiltAppConfig, model_list: [model] },
      logLevel: 'WARN',
    });
    await guard(
      engine.reload(profile.modelId, { context_window_size: profile.contextWindowTokens }),
    );
    return {
      countPromptTokens: (request) => guard(engine.countPromptTokens(request)),
      async *complete(request: ModelRequest) {
        const stream = await guard(engine.chat.completions.create(request));
        const iterator = stream[Symbol.asyncIterator]();
        try {
          while (true) {
            const result = await guard(iterator.next());
            if (result.done) break;
            yield result.value;
          }
        } finally {
          if (iterator.return) await guard(iterator.return());
        }
      },
      reset: () => guard(engine.resetChat()),
      interrupt: () => engine.interruptGenerate(),
      unload: () => guard(engine.unload()),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
