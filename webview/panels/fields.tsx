// Champs d'édition. La saisie reste locale jusqu'à sa validation (sortie du
// champ, Entrée), qui envoie une édition. Tant qu'il n'est pas modifié, le champ
// suit le XML ; Échap abandonne la saisie.

import { createContext, type KeyboardEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { ListDiff } from "../../src/core/diff/types";
import { beforeText, ChangeMark, RemovedValues } from "../ChangeMark";

export const FormContext = createContext({
  /** Vrai quand le XML est invalide. */
  disabled: false,
  /** Change à chaque modèle reçu : après un refus, les champs reprennent la valeur du XML. */
  revision: 0,
});

interface Draft<T> {
  disabled: boolean;
  draft: T;
  change: (next: T) => void;
  commit: () => void;
  revert: () => void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function useDraft<T>(value: T, onCommit: (next: T) => void, normalize: (draft: T) => T = (draft) => draft): Draft<T> {
  const { disabled, revision } = useContext(FormContext);
  const [draft, setDraft] = useState(value);
  /** La saisie en cours, lisible sans attendre un nouveau rendu. */
  const current = useRef(value);
  const dirty = useRef(false);
  const latest = useRef({ value, onCommit, disabled });
  latest.current = { value, onCommit, disabled };

  const set = (next: T) => {
    current.current = next;
    setDraft(next);
  };

  const identity = JSON.stringify(value);
  useEffect(() => {
    if (!dirty.current) {
      set(latest.current.value);
    }
  }, [identity, revision]);

  const commit = () => {
    const { value, onCommit, disabled } = latest.current;
    if (!dirty.current || disabled) {
      return;
    }
    dirty.current = false;
    const next = normalize(current.current);
    if (!same(next, value)) {
      onCommit(next);
    }
  };

  // Un clic sur le graphe peut retirer le panneau sans que le champ perde le focus.
  const commitOnRemoval = useRef(commit);
  commitOnRemoval.current = commit;
  useEffect(() => () => commitOnRemoval.current(), []);

  return {
    disabled,
    draft,
    commit,
    change: (next) => {
      dirty.current = true;
      set(next);
    },
    revert: () => {
      dirty.current = false;
      set(latest.current.value);
    },
  };
}

/**
 * Entrée valide (Ctrl+Entrée sur plusieurs lignes), Échap abandonne. Ctrl+S
 * valide aussi : sinon une saisie en cours resterait hors du document sans que
 * rien ne le montre.
 */
function keys(field: Pick<Draft<unknown>, "commit" | "revert">, multiline: boolean) {
  return (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter" && (!multiline || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      field.commit();
    } else if (event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey)) {
      // L'événement poursuit sa route : VS Code doit toujours le recevoir.
      field.commit();
    } else if (event.key === "Escape") {
      field.revert();
    }
  };
}

/** La marque d'un champ modifié ; l'infobulle donne son ancienne valeur. */
const fieldMark = (before: string | undefined) =>
  before !== undefined && <ChangeMark kind="modified" detail={beforeText(before)} />;

function Labelled({
  label,
  hint,
  before,
  children,
}: {
  label: string;
  hint?: string;
  before?: string;
  children: ReactNode;
}) {
  return (
    <label className={before === undefined ? "field" : "field change-bar modified"}>
      <span className="field-label">
        {label} {fieldMark(before)}
      </span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

interface TextProps {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  multiline?: boolean;
  hint?: string;
  /** La valeur au dernier commit, si elle a changé. */
  before?: string;
}

export function TextField({ label, value, onCommit, multiline = false, hint, before }: TextProps) {
  const field = useDraft(value, onCommit);
  const common = {
    value: field.draft,
    disabled: field.disabled,
    spellCheck: false,
    onBlur: field.commit,
    onKeyDown: keys(field, multiline),
  };
  return (
    <Labelled label={label} hint={hint} before={before}>
      {multiline ? (
        <textarea
          {...common}
          rows={Math.min(8, Math.max(2, field.draft.split("\n").length))}
          onChange={(event) => field.change(event.target.value)}
        />
      ) : (
        <input {...common} type="text" onChange={(event) => field.change(event.target.value)} />
      )}
    </Labelled>
  );
}

export interface Option {
  value: string;
  label: string;
}

/** Ajoute la valeur courante aux choix si elle n'y est pas, pour ne pas la perdre. */
export const withCurrent = (options: Option[], current: string, label: string): Option[] =>
  options.some(({ value }) => value === current) ? options : [...options, { value: current, label }];

export function SelectField({
  label,
  value,
  options,
  onCommit,
  before,
}: {
  label: string;
  value: string;
  options: Option[];
  onCommit: (value: string) => void;
  before?: string;
}) {
  const field = useDraft(value, onCommit);
  return (
    <Labelled label={label} before={before}>
      <select
        value={field.draft}
        disabled={field.disabled}
        onChange={(event) => {
          field.change(event.target.value);
          field.commit();
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Labelled>
  );
}

export function CheckboxField({
  label,
  value,
  onCommit,
  before,
}: {
  label: string;
  value: boolean;
  onCommit: (value: boolean) => void;
  before?: string;
}) {
  const field = useDraft(value, onCommit);
  return (
    <label className={before === undefined ? "field checkbox" : "field checkbox change-bar modified"}>
      <input
        type="checkbox"
        checked={field.draft}
        disabled={field.disabled}
        onChange={(event) => {
          field.change(event.target.checked);
          field.commit();
        }}
      />
      <span>{label}</span>
      {fieldMark(before)}
    </label>
  );
}

const filled = (values: string[]) => values.map((value) => value.trim()).filter(Boolean);

/** Liste de valeurs : une ligne par valeur. Une ligne vide n'est pas écrite. */
export function ListField({
  label,
  values,
  onCommit,
  diff,
}: {
  label: string;
  values: string[];
  onCommit: (values: string[]) => void;
  diff?: ListDiff;
}) {
  const field = useDraft(values, onCommit, filled);
  /** Vrai le temps de donner le focus à la ligne ajoutée. */
  const added = useRef(false);

  return (
    <div className={diff ? "field list-field change-bar modified" : "field list-field"}>
      <span className="field-label">
        {label} {diff && <ChangeMark kind="modified" />}
      </span>
      {field.draft.map((value, index) => (
        <div className="list-row" key={index}>
          <input
            type="text"
            aria-label={`${label} ${index + 1}`}
            value={value}
            disabled={field.disabled}
            spellCheck={false}
            ref={(input) => {
              if (input && added.current && index === field.draft.length - 1) {
                added.current = false;
                input.focus();
              }
            }}
            onChange={(event) => field.change(field.draft.map((old, at) => (at === index ? event.target.value : old)))}
            onBlur={field.commit}
            onKeyDown={keys(field, false)}
          />
          {diff?.added.includes(value) && <ChangeMark kind="added" />}
          <button
            type="button"
            className="icon"
            title="Retirer"
            aria-label={`Retirer ${label} ${value}`}
            disabled={field.disabled}
            onClick={() => {
              field.change(field.draft.filter((_, at) => at !== index));
              field.commit();
            }}
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="link"
        disabled={field.disabled}
        onClick={() => {
          added.current = true;
          field.change([...field.draft, ""]);
        }}
      >
        + Ajouter
      </button>
      <RemovedValues values={diff?.removed ?? []} />
    </div>
  );
}
