import type { ModelProfile } from '../../lib/types.ts';

export const medgemma2: ModelProfile = Object.freeze({
  id: 'medgemma-2-e4b-it',
  modelId: 'medgemma-2-e4b-it',
  label: 'MedGemma 2 E4B',
  shortLabel: 'MedGemma 2 E4B',
  maker: 'Google',
  tag: 'Experimental',
  blurb: 'One-time download from Hugging Face.',
  weightsFile: {
    gated: true,
    name: 'medgemma-2-e4b-it.litertlm',
    repo: 'litert-community/medgemma-2-e4b-it-litert-lm',
    revision: '077ef7b1dcf9f25bc846966d45fbe7f9264a3ddc',
    bytes: 4_692_606_976,
    sha256: '559f7104cf562b26d201019879ab3f122b5566817915bdb3b86099c3e6f4d793',
  },
  contextWindowTokens: 8192,
});
