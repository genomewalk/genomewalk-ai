import type { ReactNode } from 'react';
import type { ModelProfile } from '../lib/types.ts';
import type { ModelFacts, SupportedModel } from '../lib/webllm.ts';
import { useEffect, useRef, useState } from 'react';
import { LOCAL_MODELS } from '../config/models/index.ts';
import {
  loadCustomModels,
  modelIdFromLink,
  resolveCustomModel,
  saveCustomModels,
} from '../lib/custom-models.ts';
import { Icon } from './Icons.tsx';
import {
  families,
  gigabytes,
  ModelBadge,
  ModelChoice,
  modelFamily,
  thousands,
  type ModelFamily,
} from './ModelBadge.tsx';

function CatalogChoice({
  entry,
  locked,
  onChoose,
}: {
  entry: SupportedModel;
  locked: boolean;
  onChoose: () => void;
}) {
  const detail = [
    entry.memoryMB && `~${gigabytes(entry.memoryMB)} memory`,
    `${thousands(entry.context)} context`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <ModelChoice
      id={entry.id}
      name={entry.id.replace(/-q4f16_1-MLC$/, '')}
      detail={detail}
      action="Use"
      locked={locked}
      onUse={onChoose}
    />
  );
}

export function ModelPicker({
  current,
  locked,
  onSelect,
  onClose,
  renderProfile,
}: {
  current: ModelProfile | null;
  locked: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
  renderProfile: (model: ModelProfile, detail?: string) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const lastFamily = useRef<ModelFamily | undefined>(undefined);
  const [family, setFamily] = useState<ModelFamily>();
  const [custom, setCustom] = useState(loadCustomModels);
  const [catalog, setCatalog] = useState<{ facts: ModelFacts; supported: SupportedModel[] }>();
  const [catalogError, setCatalogError] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    const node = dialog.current!;
    mounted.current = true;
    node.showModal();
    return () => {
      mounted.current = false;
      node.close();
    };
  }, []);
  const profiles = [
    ...LOCAL_MODELS.filter((model) => model.weightsFile),
    ...custom,
    ...LOCAL_MODELS.filter((model) => !model.weightsFile),
  ];
  const ids = profiles
    .filter((model) => !model.weightsFile)
    .map((model) => model.modelId)
    .join(',');
  useEffect(() => {
    let live = true;
    void import('../lib/webllm.ts')
      .then(({ modelFacts }) => modelFacts(ids.split(',')))
      .then((result) => {
        if (live) {
          setCatalog(result);
          setCatalogError('');
        }
      })
      .catch(() => {
        if (live) setCatalogError('Could not open the WebLLM catalog. Close and reopen to retry.');
      });
    return () => {
      live = false;
    };
  }, [ids]);
  useEffect(() => {
    if (family) back.current?.focus();
    else if (lastFamily.current)
      dialog.current
        ?.querySelector<HTMLButtonElement>('[data-family="' + lastFamily.current.name + '"]')
        ?.focus();
  }, [family]);

  const known = new Set(profiles.map((model) => model.modelId));
  const available = (catalog?.supported ?? []).filter((entry) => !known.has(entry.id));
  const inFamily = (id: string) => modelFamily(id) === family;
  const save = (next: ModelProfile[]) => {
    saveCustomModels(next);
    setCustom(next);
  };
  async function useEntry(id: string) {
    if (adding || locked) return;
    setAdding(true);
    setError('');
    try {
      const modelId = modelIdFromLink(id);
      const existing = profiles.find((item) => !item.weightsFile && item.modelId === modelId);
      const model = existing ?? (await resolveCustomModel(modelId));
      if (!mounted.current || !dialog.current?.open) return;
      if (!existing) save([model, ...loadCustomModels()]);
      onSelect(model.id);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mounted.current) setAdding(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="model-picker"
      aria-labelledby="model-picker-title"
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
            {family && (
              <button
                ref={back}
                className="library-back"
                disabled={adding}
                onClick={() => {
                  setFamily(undefined);
                  setError('');
                }}
              >
                <Icon name="chevron" size={13} /> All families
              </button>
            )}
            <h2 id="model-picker-title">{family?.name ?? 'Model families'}</h2>
          </div>
          <button
            className="step-panel-close"
            aria-label="Close model browser"
            onClick={() => dialog.current?.close()}
          >
            <Icon name="close" />
          </button>
        </header>
        {catalogError && <p role="alert">{catalogError}</p>}
        {!catalog && !catalogError && <p role="status">Loading model catalog…</p>}
        {family ? (
          <fieldset className="family-list-field" disabled={adding}>
            <ul className="family-models" aria-label={`${family.name} models`}>
              {profiles
                .filter((model) => inFamily(model.modelId))
                .map((model) => {
                  const fact = catalog?.facts[model.modelId];
                  const detail = [
                    model.weightsFile ? 'LiteRT-LM' : null,
                    fact?.memoryMB && `~${gigabytes(fact.memoryMB)} memory`,
                    `${thousands(model.contextWindowTokens)} context`,
                    fact?.cached && 'Downloaded',
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li key={model.id}>
                      {renderProfile(model, detail)}
                      {model.custom && model.id !== current?.id && (
                        <button
                          className="forget-model"
                          disabled={adding || locked}
                          aria-label={`Remove saved ${model.label}`}
                          onClick={() => save(custom.filter((item) => item.id !== model.id))}
                        >
                          <Icon name="trash" size={14} /> Remove saved model
                        </button>
                      )}
                    </li>
                  );
                })}
              {available
                .filter((entry) => inFamily(entry.id))
                .map((entry) => (
                  <li key={entry.id}>
                    <CatalogChoice
                      entry={entry}
                      locked={locked || adding}
                      onChoose={() => void useEntry(entry.id)}
                    />
                  </li>
                ))}
            </ul>
          </fieldset>
        ) : (
          <>
            <div className="family-grid">
              {families.map((group) => {
                const count =
                  profiles.filter((model) => modelFamily(model.modelId) === group).length +
                  available.filter((entry) => modelFamily(entry.id) === group).length;
                return (
                  count > 0 && (
                    <button
                      key={group.name}
                      className="family-tile"
                      data-family={group.name}
                      disabled={adding}
                      onClick={() => {
                        lastFamily.current = group;
                        setError('');
                        setFamily(group);
                      }}
                    >
                      <ModelBadge family={group} />
                      <span>
                        <strong>{group.name}</strong>
                        <small>
                          {count} {count === 1 ? 'model' : 'models'}
                        </small>
                      </span>
                      <Icon name="chevron" size={15} />
                    </button>
                  )
                );
              })}
            </div>
            <details className="model-link-entry">
              <summary>Use a WebLLM model link</summary>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void useEntry(link.trim());
                }}
              >
                <input
                  type="text"
                  aria-label="WebLLM model name or Hugging Face link"
                  value={link}
                  placeholder="Model name or Hugging Face link"
                  onChange={(event) => setLink(event.target.value)}
                />
                <button className="model-use" disabled={locked || adding || !link.trim()}>
                  Use
                </button>
              </form>
            </details>
          </>
        )}
        {adding && <p role="status">Checking model…</p>}
        {error && (
          <p className="model-picker-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}
