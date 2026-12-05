import type {
  ModelEngine,
  ModelRequest,
  SearchClient,
  SearchOperations,
} from '../../src/lib/types.ts';

// A deterministic test tokenizer: one token per character, one per role and one reply header.
export const testTokenCount = ({ messages }: Pick<ModelRequest, 'messages'>) =>
  1 + messages.reduce((total, m) => total + 1 + [...m.content].length, 0);

// For payload comparisons, keep the complete fixture inside even the smallest model window.
export const fixtureTokenCount = (request: Pick<ModelRequest, 'messages'>) =>
  Math.ceil(testTokenCount(request) / 4);

// Supply unused lifecycle methods once; individual tests override the behavior under test.
export function fakeEngine(overrides: Partial<ModelEngine> = {}): ModelEngine {
  return {
    countPromptTokens: testTokenCount,
    async *complete() {},
    async reset() {},
    async unload() {},
    interrupt() {},
    dispose() {},
    ...overrides,
  };
}
type SearchCall = (
  operation: keyof SearchOperations,
  payload: SearchOperations[keyof SearchOperations]['input'],
) => Promise<SearchOperations[keyof SearchOperations]['output']>;
export function fakeSearch(mock: {
  call: SearchCall;
  dispose?: () => void;
  hasIndex?: boolean;
}): SearchClient;
export function fakeSearch(mock: SearchCall): SearchClient;
export function fakeSearch(
  mock: SearchCall | { call: SearchCall; dispose?: () => void; hasIndex?: boolean },
): SearchClient {
  const invoke = typeof mock === 'function' ? mock : mock.call;
  return {
    hasIndex: true,
    async call(operation, payload) {
      // This adapter preserves the operation/result relationship of the worker protocol.
      return (await invoke(operation, payload)) as SearchOperations[typeof operation]['output'];
    },
    dispose: typeof mock === 'function' ? () => {} : (mock.dispose ?? (() => {})),
  };
}
