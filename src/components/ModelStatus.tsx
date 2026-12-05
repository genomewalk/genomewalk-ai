import type { LocalModelState } from '../lib/local-model-session.ts';
import { Icon } from './Icons.tsx';

export function ModelStatus({ state, onRetry }: { state: LocalModelState; onRetry: () => void }) {
  if (!state.model) return null;
  const loading =
    state.phase === 'loading' ||
    state.phase === 'checking' ||
    state.phase === 'idle' ||
    state.phase === 'switching';
  if (state.phase === 'ready') return null;
  return (
    <section
      className={`model-status ${state.phase === 'error' ? 'model-error' : ''}`}
      aria-label="Model status"
    >
      <div className="status-heading">
        <span className={loading ? 'loading-ring' : 'status-icon'}>
          {!loading && <Icon name="chip" />}
        </span>
        <div>
          <h2>{loading ? 'Making room for curiosity' : 'The model needs your attention'}</h2>
          <p>
            {loading
              ? `Loading ${state.model.label} on your device`
              : 'Local inference is unavailable'}
          </p>
        </div>
        {loading && <span className="progress-number">{Math.round(state.progress * 100)}%</span>}
      </div>
      {loading && (
        <>
          <progress max="1" value={state.progress} aria-label="Model initialization progress" />
          <p className="progress-detail" role="status">
            {state.progressText}
          </p>
          <p className="download-note">
            {state.model.weightsFile
              ? 'Reading the model file on this device.'
              : 'The first load downloads this model’s files. Your browser caches them for next time.'}
          </p>
        </>
      )}
      {state.phase === 'error' && (
        <>
          <p className="error-copy" role="alert">
            {state.error?.message}
          </p>
          {state.error?.detail && (
            <details>
              <summary>Technical details</summary>
              <pre>{state.error.detail}</pre>
            </details>
          )}
          <button className="retry-button" onClick={onRetry}>
            <Icon name="refresh" size={16} /> Retry model loading
          </button>
        </>
      )}
    </section>
  );
}
