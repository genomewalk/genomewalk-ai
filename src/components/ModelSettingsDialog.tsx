import { useEffect, useRef, useState } from 'react';
import {
  canSetAnswerThinking,
  modelControls,
  readModelSettings,
  settingRange,
  stageDefaults,
  stages,
} from '../config/model-settings.ts';
import type { ModelProfile, ModelSettings } from '../lib/types.ts';
import { Icon } from './Icons.tsx';

export function ModelSettingsDialog({
  model,
  settings,
  locked,
  onApply,
  onClose,
}: {
  model: ModelProfile;
  settings: ModelSettings;
  locked: boolean;
  onApply: (edits: ModelSettings) => boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reset, setReset] = useState(0);
  const [error, setError] = useState('');
  const initial = reset ? {} : settings;
  const lite = Boolean(model.weightsFile);
  const defaults = {
    planner: stageDefaults(model, 'planner'),
    answer: stageDefaults(model, 'answer'),
  };
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="model-picker model-settings"
      aria-labelledby="settings-title"
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div className="library-sheet">
        <header className="library-header">
          <div>
            <h2 id="settings-title">Model settings</h2>
            <p className="settings-model">
              {model.shortLabel} · {lite ? 'LiteRT-LM' : 'WebLLM'} ·{' '}
              {model.contextWindowTokens.toLocaleString()}-token context
            </p>
          </div>
          <button
            type="button"
            className="step-panel-close"
            aria-label="Close model settings"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const edits = readModelSettings(model, new FormData(event.currentTarget));
              if (onApply(edits)) dialog.current?.close();
            } catch (failure) {
              setError(failure instanceof Error ? failure.message : String(failure));
            }
          }}
        >
          <table className="settings-grid" key={reset}>
            <thead>
              <tr>
                <th scope="col">Setting</th>
                <th scope="col">
                  Planner<small>Finds records</small>
                </th>
                <th scope="col">
                  Answer<small>Writes the reply</small>
                </th>
              </tr>
            </thead>
            <tbody>
              {modelControls(model).map((field) => {
                const range = settingRange(field);
                const hintId = 'setting-hint-' + field.key;
                return (
                  <tr key={field.key}>
                    <th scope="row">
                      {field.name}
                      <small id={hintId}>
                        {field.hint} Range {range}.
                      </small>
                    </th>
                    {stages.map((stage) => {
                      const values = { ...defaults[stage], ...initial[stage] };
                      return (
                        <td key={stage}>
                          <input
                            type="number"
                            name={stage + '.' + field.key}
                            aria-label={stage + ' ' + field.name}
                            aria-describedby={hintId}
                            title={`Range ${range}. App default: ${defaults[stage][field.key] ?? 'Random'}.`}
                            min={field.min}
                            max={field.max}
                            step={field.integer ? 1 : 'any'}
                            required={field.key !== 'seed'}
                            placeholder={field.key === 'seed' ? 'Random' : range}
                            defaultValue={values[field.key] ?? ''}
                            disabled={locked}
                          />
                          <small className="setting-invalid">Enter {range}.</small>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {canSetAnswerThinking(model) && (
                <tr>
                  <th scope="row">Thinking mode</th>
                  <td>{lite ? 'Off' : 'JSON only'}</td>
                  <td>
                    <label>
                      <input
                        type="checkbox"
                        name="thinking"
                        aria-label="Answer thinking mode"
                        defaultChecked={initial.answer?.extra_body?.enable_thinking ?? false}
                        disabled={locked}
                      />{' '}
                      Enable
                    </label>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {lite && (
            <p className="settings-note">
              LiteRT uses top-k 1 for greedy decoding and 64 for sampling.
            </p>
          )}
          <p className="settings-note">
            Changes apply to your next question in this tab. Loading a model restores its defaults.
          </p>
          {error && (
            <p role="alert" className="model-picker-error">
              {error}
            </p>
          )}
          <div className="settings-actions">
            <button
              type="button"
              className="text-button"
              disabled={locked}
              onClick={() => {
                setReset((id) => id + 1);
                setError('');
              }}
            >
              Restore defaults
            </button>
            <button className="model-use" disabled={locked}>
              Apply settings
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
