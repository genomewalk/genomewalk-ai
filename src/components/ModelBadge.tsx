import { useId, type ReactNode } from 'react';
import { Icon } from './Icons.tsx';

// Match the model's own family first. Fine-tunes often name their base model later in the ID.
export const families = [
  {
    name: 'Gemma',
    prefix: /^(med)?gemma/i,
    ink: '#694c9c',
    paper: '#eee8f7',
    glyph: (
      <>
        <path d="m12 3 8 7-8 11-8-11Z" />
        <path d="m4 10 8 2 8-2m-8-7v9" />
      </>
    ),
  },
  {
    name: 'Qwen',
    prefix: /^qwen/i,
    ink: '#505c9d',
    paper: '#e8ebf9',
    glyph: (
      <>
        <path d="m12 3 5 8H7Zm6 9 4 7H12ZM6 12l6 7H2Z" />
      </>
    ),
  },
  {
    name: 'Llama',
    prefix: /^(tiny)?llama/i,
    ink: '#286b75',
    paper: '#deefed',
    glyph: <path d="M12 12C9 7 7 5 5 7 1 10 1 18 5 18s7-12 11-12c5 0 8 12 3 12-3 0-5-4-7-6Z" />,
  },
  {
    name: 'DeepSeek',
    prefix: /^deepseek/i,
    ink: '#3c6498',
    paper: '#e4edf6',
    glyph: (
      <>
        <path d="M2 14c3-1 4-7 8-7 5 0 5 8 12 5M3 18c4 0 6-4 9-4 3 0 5 4 9 3" />
      </>
    ),
  },
  {
    name: 'Phi',
    prefix: /^phi/i,
    ink: '#586d3f',
    paper: '#e8eddc',
    glyph: (
      <>
        <ellipse cx="12" cy="12" rx="7" ry="6" />
        <path d="m14 2-4 20" />
      </>
    ),
  },
  {
    name: 'Mistral',
    prefix: /^(mistral|ministral)/i,
    ink: '#a95b30',
    paper: '#f7e9d9',
    glyph: (
      <>
        <path d="M3 6h12M7 10h14M3 14h13M9 18h9" strokeWidth="2.6" />
      </>
    ),
  },
  {
    name: 'Hermes',
    prefix: /^(open|neural)?hermes/i,
    ink: '#89556a',
    paper: '#f4e7ed',
    glyph: (
      <>
        <path d="M4 19 17 6m-9 9c-1-7 4-11 13-12-1 8-5 14-13 12Z" />
        <path d="m12 11 4 1" />
      </>
    ),
  },
  {
    name: 'Other families',
    prefix: /.*/,
    ink: '#626b65',
    paper: '#e9ece7',
    glyph: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>
    ),
  },
] as const satisfies readonly {
  name: string;
  prefix: RegExp;
  ink: string;
  paper: string;
  glyph: ReactNode;
}[];

export type ModelFamily = (typeof families)[number];
export function modelFamily(id: string): ModelFamily {
  return families.find((family) => family.prefix.test(id))!;
}
export const gigabytes = (megabytes: number) => `${(megabytes / 1024).toFixed(1)} GB`;
export const thousands = (tokens: number) => `${Math.round(tokens / 1024)}K`;

export function ModelBadge({ family }: { family: ModelFamily }) {
  return (
    <span
      className="model-badge"
      style={{ color: family.ink, background: family.paper }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {family.glyph}
      </svg>
    </span>
  );
}

export function ModelChoice({
  id,
  name,
  detail,
  action,
  locked,
  selected = false,
  onUse,
}: {
  id: string;
  name: string;
  detail: string;
  action: string;
  locked: boolean;
  selected?: boolean;
  onUse: () => void;
}) {
  const detailId = useId();
  return (
    <button
      type="button"
      className="model-choice"
      aria-current={selected || undefined}
      aria-label={`${action} ${name}`}
      aria-describedby={detailId}
      title={`${action} ${name}`}
      disabled={locked || selected}
      onClick={onUse}
    >
      <ModelBadge family={modelFamily(id)} />
      <span className="model-name">
        <strong>{name}</strong>
        <small id={detailId}>{detail}</small>
      </span>
      <span className="choice-action">{action}</span>
      <span className="choice-mark">
        <Icon
          size={15}
          name={selected ? 'check' : action === 'Download' ? 'download' : 'chevron'}
        />
      </span>
    </button>
  );
}
