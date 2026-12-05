import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';
import type { ChatConfig, Role } from '@mlc-ai/web-llm/lib/config';
import type { Conversation } from '@mlc-ai/web-llm/lib/conversation';
import type { ModelRequest } from './types.ts';

const handler = new WebWorkerMLCEngineHandler();

// WebLLM 0.2.87 has no public count API. Keep this adapter beside the pinned
// worker: reuse the loaded tokenizer and a fresh copy of its chat template.
interface LoadedChat {
  config: ChatConfig;
  artifact?: unknown;
  tokenizer: { encode(text: string): Uint32Array };
  getConversationObject(): Conversation;
}
function countPromptTokens(request: ModelRequest) {
  const { loadedModelIdToPipeline } = handler.engine as unknown as {
    loadedModelIdToPipeline: Map<string, LoadedChat>;
  };
  const pipeline = loadedModelIdToPipeline.get(request.model!);
  if (!pipeline) throw new Error('The selected model’s tokenizer is unavailable.');
  const current = pipeline.getConversationObject();
  const Template = current.constructor as typeof Conversation;
  const chat = new Template(current.config);
  for (const { role, content } of request.messages) {
    if (role === 'system') chat.override_system_message = content;
    else chat.appendMessage(role as Role, content);
  }
  if (request.extra_body?.enable_thinking === false)
    chat.appendEmptyThinkingReplyHeader('assistant' as Role, '<think>\n\n</think>\n\n');
  else chat.appendReplyHeader('assistant' as Role);

  const segments = pipeline.artifact
    ? chat.getArtifactPromptSegments()
    : chat.getPromptArray(pipeline.config);
  let tokens = chat.config.system_prefix_token_ids?.length ?? 0;
  for (const segment of segments.flat()) {
    if (typeof segment !== 'string') throw new Error('Expected text in the local chat prompt.');
    tokens += pipeline.tokenizer.encode(segment).length;
  }
  return tokens;
}

self.onmessage = (event) => {
  const { kind, uuid, content } = event.data;
  if (kind === 'customRequest' && content.requestName === 'countPromptTokens') {
    return handler.handleTask(uuid, async () =>
      countPromptTokens(JSON.parse(content.requestMessage)),
    );
  }
  return handler.onmessage(event);
};
