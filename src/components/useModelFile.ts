import { useEffect, useRef, useState } from 'react';
import type { ModelWeights } from '../lib/types.ts';
import { cachedModel, downloadModel } from '../lib/model-download.ts';
import { signInForDownload } from '../lib/huggingface-signin.ts';

export function useModelFile(weights: ModelWeights, onUse: (file: File) => void) {
  const pending = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File>();
  const [canDownload, setCanDownload] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const scope = new AbortController();
    void cachedModel(weights)
      .then((saved) => {
        if (scope.signal.aborted) return;
        setFile(saved);
        setCanDownload(true);
      })
      .catch((failure: Error) => {
        if (!scope.signal.aborted) setError(failure.message);
      });
    return () => {
      scope.abort();
      pending.current?.abort();
    };
  }, [weights]);

  async function start() {
    if (file) return onUse(file);
    if (pending.current) return;
    const job = new AbortController();
    pending.current = job;
    setError('');
    setStatus('Waiting for Hugging Face sign-in…');
    try {
      const token = await signInForDownload(job.signal);
      setStatus('Starting download…');
      const saved = await downloadModel(weights, token, job.signal, (percent) =>
        setStatus(`Downloading ${percent}%`),
      );
      job.signal.throwIfAborted();
      setFile(saved);
      onUse(saved);
    } catch (failure) {
      if (!job.signal.aborted) {
        const message = failure instanceof Error ? failure.message : String(failure);
        setError(
          failure instanceof DOMException && failure.name === 'QuotaExceededError'
            ? 'Browser storage is full. Free up space or use Open file.'
            : message,
        );
      }
    } finally {
      job.abort();
      pending.current = null;
      setStatus('');
    }
  }

  return {
    cached: Boolean(file),
    canDownload,
    status,
    error,
    start,
    cancel: () => pending.current?.abort(),
  };
}
