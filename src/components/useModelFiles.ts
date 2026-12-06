import { useEffect, useRef, useState } from 'react';
import { getModelProfile, LOCAL_MODELS } from '../config/models/index.ts';
import { cachedModel, downloadModel } from '../lib/model-download.ts';
import { signInForDownload } from '../lib/huggingface-signin.ts';

interface FileState {
  saved?: File;
  canDownload?: boolean;
  error?: string;
}

export function useModelFiles(onUse: (id: string, file: File) => void) {
  const pending = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<Record<string, FileState>>({});
  const [transfer, setTransfer] = useState<{ id: string; status: string }>();
  function update(id: string, patch: FileState) {
    setFiles((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  useEffect(() => {
    let live = true;
    for (const { id, weightsFile } of LOCAL_MODELS) {
      if (!weightsFile) continue;
      void cachedModel(weightsFile)
        .then((saved) => {
          if (live) update(id, { saved, canDownload: true });
        })
        .catch((failure: Error) => {
          if (live) update(id, { error: failure.message });
        });
    }
    return () => {
      live = false;
      pending.current?.abort();
    };
  }, []);

  async function start(id: string) {
    const weights = getModelProfile(id).weightsFile;
    if (!weights || pending.current) return;
    const saved = files[id]?.saved;
    if (saved) return onUse(id, saved);
    const job = new AbortController();
    pending.current = job;
    const report = (status: string) => setTransfer({ id, status });
    update(id, { error: undefined });
    try {
      let token: string | undefined;
      if (weights.gated) {
        report('Waiting for Hugging Face sign-in…');
        token = await signInForDownload(job.signal);
      }
      report('Starting download…');
      const file = await downloadModel(weights, token, job.signal, (percent) =>
        report(`Downloading ${percent}%`),
      );
      job.signal.throwIfAborted();
      update(id, { saved: file });
      onUse(id, file);
    } catch (failure) {
      if (!job.signal.aborted) {
        const message = failure instanceof Error ? failure.message : String(failure);
        update(id, {
          error:
            failure instanceof DOMException && failure.name === 'QuotaExceededError'
              ? 'Browser storage is full. Free up space or use Open file.'
              : message,
        });
      }
    } finally {
      job.abort();
      pending.current = null;
      setTransfer(undefined);
    }
  }

  return { files, transfer, start, cancel: () => pending.current?.abort() };
}
