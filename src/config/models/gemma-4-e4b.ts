import type { ModelProfile } from '../../lib/types.ts';

export const gemma4E4B: ModelProfile = Object.freeze({
  id: 'gemma-4-e4b-it',
  modelId: 'gemma-4-e4b-it',
  label: 'Gemma 4 E4B',
  shortLabel: 'Gemma 4 E4B',
  maker: 'Google',
  blurb: 'Public download from Hugging Face.',
  weightsFile: {
    gated: false,
    name: 'gemma-4-E4B-it-gpu.litertlm',
    repo: 'litert-community/gemma-4-E4B-it-litert-lm',
    revision: 'f254b5ba6e36f7d89cc7892e268e9877bc20f0a0',
    bytes: 3_310_938_740,
    sha256: 'ea168f5a601b543e02712f9381f26b06ddc7d4cbe2406410387c82d69b995a60',
  },
  contextWindowTokens: 8192,
});
