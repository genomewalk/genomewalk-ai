import type { LocalModelState } from '../lib/local-model-session.ts';
import type { ModelProfile, ModelSettings } from '../lib/types.ts';
import { useState } from 'react';
import { FEATURED_MODELS } from '../config/models/index.ts';
import { medgemma2 } from '../config/models/medgemma-2.ts';
import { Icon } from './Icons.tsx';
import { ModelChoice, thousands } from './ModelBadge.tsx';
import { useModelFile } from './useModelFile.ts';
import { ModelSettingsDialog } from './ModelSettingsDialog.tsx';
import { ModelPicker } from './ModelPicker.tsx';

export function ModelSelector({
  state,
  onSelect,
  onApplySettings,
  disabled = false,
}: {
  state: LocalModelState;
  onApplySettings: (settings: ModelSettings) => boolean;
  onSelect: (id: string | null, file?: File) => void | Promise<boolean>;
  disabled?: boolean;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const select = (id: string, file?: File) => {
    setOpen(false);
    void onSelect(id, file);
  };
  const weights = medgemma2.weightsFile!;
  const file = useModelFile(weights, (chosen) => select(medgemma2.id, chosen));
  const locked =
    disabled ||
    state.busy ||
    state.reserved ||
    Boolean(file.status) ||
    ['switching', 'checking', 'loading'].includes(state.phase);
  const current = state.model;
  const shortcuts =
    current && !FEATURED_MODELS.some((model) => model.id === current.id)
      ? [...FEATURED_MODELS, current]
      : FEATURED_MODELS;

  function renderProfile(model: ModelProfile, info?: string) {
    const selected = model.id === current?.id;
    const isFile = Boolean(model.weightsFile);
    const action = selected ? 'Selected' : isFile && !file.cached ? 'Download' : 'Use';
    const detail =
      info ??
      [model.maker, `${thousands(model.contextWindowTokens)} context`].filter(Boolean).join(' · ');
    return (
      <div className="profile-choice">
        <ModelChoice
          id={model.modelId}
          name={model.shortLabel}
          detail={detail}
          action={action}
          selected={selected}
          locked={locked || (isFile && !file.canDownload)}
          onUse={isFile ? () => void file.start() : () => select(model.id)}
        />
        {isFile && (
          <div className="file-options">
            {file.status ? (
              <>
                <span role="status">{file.status}</span>
                <button onClick={file.cancel}>Cancel</button>
              </>
            ) : (
              <>
                {file.cached ? (
                  <span>Downloaded</span>
                ) : (
                  <a
                    href={`https://huggingface.co/${weights.repo}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Model terms
                  </a>
                )}
                <span>{(weights.bytes / 1e9).toFixed(2)} GB</span>
                <label className="open-weights">
                  Open file…
                  <input
                    type="file"
                    accept=".litertlm"
                    disabled={locked}
                    aria-label={`Choose ${medgemma2.label} file`}
                    onChange={(event) => {
                      const chosen = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (chosen) select(medgemma2.id, chosen);
                    }}
                  />
                </label>
              </>
            )}
            {file.error && <small role="alert">{file.error}</small>}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="model-selector" aria-label="Local models">
      <div className="model-selector-heading">
        <h2 className="model-selector-label">Local models</h2>
        {state.phase === 'ready' && (
          <button
            type="button"
            className="text-button"
            disabled={locked}
            title="Free this tab’s model memory. Your chat and downloaded files stay available."
            onClick={() => void onSelect(null)}
          >
            Unload model
          </button>
        )}
      </div>
      <ul className="model-shortcuts">
        {shortcuts.map((model) => (
          <li key={model.id}>{renderProfile(model)}</li>
        ))}
      </ul>
      <button className="browse-models" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="folder" size={16} /> Browse model families <Icon name="chevron" size={13} />
      </button>
      <button
        type="button"
        className="browse-models"
        aria-haspopup="dialog"
        disabled={!current || state.phase !== 'ready'}
        onClick={() => setSettingsOpen(true)}
      >
        <Icon name="settings" size={16} /> Model settings <Icon name="chevron" size={13} />
      </button>
      {settingsOpen && current && state.phase === 'ready' && (
        <ModelSettingsDialog
          key={current.id}
          model={current}
          settings={state.settings}
          locked={locked}
          onApply={onApplySettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {open && (
        <ModelPicker
          current={current}
          locked={locked}
          onSelect={select}
          renderProfile={renderProfile}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  );
}
