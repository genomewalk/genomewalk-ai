import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ModelWeights } from './types.ts';

async function modelHandle(weights: ModelWeights, create: boolean) {
  if (!navigator.storage?.getDirectory)
    throw new Error('This browser cannot save model downloads. Use Open file instead.');
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('model-' + weights.sha256, { create });
  return dir.getFileHandle(weights.name, { create });
}

export async function cachedModel(weights: ModelWeights) {
  try {
    const file = await (await modelHandle(weights, false)).getFile();
    return file.size === weights.bytes ? file : undefined;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined;
    throw error;
  }
}

export function verifyModelStream(
  weights: Pick<ModelWeights, 'bytes' | 'sha256'>,
  progress: (percent: number) => void,
) {
  const hash = sha256.create();
  let bytes = 0;
  let percent = -1;
  // OPFS commits on close. An abort, short response or wrong digest discards
  // the temporary write and never marks incomplete weights as ready.
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, stream) {
      bytes += chunk.byteLength;
      if (bytes > weights.bytes) throw new Error('The download exceeds the expected model size.');
      hash.update(chunk);
      stream.enqueue(chunk);
      const next = Math.floor((bytes / weights.bytes) * 100);
      if (next !== percent) {
        percent = next;
        progress(next);
      }
    },
    flush() {
      if (bytes !== weights.bytes || bytesToHex(hash.digest()) !== weights.sha256)
        throw new Error('The model download failed verification. Please try again.');
    },
  });
}

export async function downloadModel(
  weights: ModelWeights,
  token: string | undefined,
  signal: AbortSignal,
  progress: (percent: number) => void,
): Promise<File> {
  return navigator.locks.request('model-' + weights.sha256, { signal }, async () => {
    const saved = await cachedModel(weights);
    if (saved) return saved;
    const { quota, usage } = await navigator.storage.estimate();
    if (quota !== undefined && usage !== undefined && quota - usage < weights.bytes)
      throw new Error(
        'There is not enough browser storage for this model. Free up space or use Open file.',
      );
    const response = await fetch(
      `https://huggingface.co/${weights.repo}/resolve/${weights.revision}/${weights.name}`,
      {
        headers: token ? { Authorization: 'Bearer ' + token } : undefined,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      },
    );
    if (weights.gated && (response.status === 401 || response.status === 403))
      throw new Error(
        'Open Model terms, sign in and accept access on Hugging Face, then retry the download.',
      );
    if (!response.ok || !response.body)
      throw new Error(
        `Hugging Face could not deliver the model (HTTP ${response.status}). Try again.`,
      );
    const handle = await modelHandle(weights, true);
    const writer = await handle.createWritable();
    await response.body
      .pipeThrough(verifyModelStream(weights, progress))
      .pipeTo(writer, { signal });
    return handle.getFile();
  });
}
