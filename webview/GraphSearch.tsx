// La recherche d'un état ou d'une transition, par-dessus le graphe.

import { useContext, useEffect, useRef, useState } from "react";
import { searchGraph } from "../src/core/view/graphSearch";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { TranslationsContext } from "./translations";

const KIND_LABELS = { state: "État", transition: "Transition" } as const;

interface Props {
  view: WorkflowView;
  onChoose: (ref: EntityRef) => void;
}

/** Ctrl+F y mène, les flèches parcourent les résultats, Entrée en montre un. */
export function GraphSearch({ view, onChoose }: Props) {
  // Chargées, elles sont cherchées même quand le graphe écrit les identifiants.
  const translations = useContext(TranslationsContext);
  const [text, setText] = useState("");
  /** Faux après un choix ou quand le champ perd le focus : le graphe se dégage. */
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const matches = searchGraph(view, translations, text);
  // La liste a pu raccourcir depuis le dernier déplacement.
  const current = Math.min(active, matches.length - 1);
  const shown = open && text.trim() !== "";

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === "f" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        // Le graphe masqué reste monté : le raccourci ne vaut que sur son onglet.
        !input.current?.closest("[inert]")
      ) {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current, shown]);

  const choose = (ref: EntityRef) => {
    setOpen(false);
    onChoose(ref);
  };

  return (
    <div className="graph-search">
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label="Rechercher un état ou une transition"
        aria-expanded={shown}
        aria-controls="graph-search-results"
        aria-activedescendant={shown && current >= 0 ? `graph-search-${current}` : undefined}
        placeholder="Rechercher (Ctrl+F)"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Escape") {
            // Vide d'abord le champ, puis le quitte.
            event.preventDefault();
            if (text) {
              setText("");
            } else {
              input.current?.blur();
            }
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) {
              setOpen(true);
            } else if (matches.length > 0) {
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((current + step + matches.length) % matches.length);
            }
          } else if (event.key === "Enter" && matches[current]) {
            event.preventDefault();
            choose(matches[current].ref);
          }
        }}
      />
      {shown &&
        (matches.length === 0 ? (
          <p className="graph-search-empty" role="status">
            Aucun résultat.
          </p>
        ) : (
          <ul ref={list} id="graph-search-results" role="listbox" aria-label="Résultats">
            {matches.map(({ ref, id, title, translation }, index) => (
              <li
                key={`${ref.kind}:${ref.key}`}
                id={`graph-search-${index}`}
                role="option"
                aria-selected={index === current}
                // Le champ garde le focus, sinon la liste se fermerait avant le clic.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setActive(index);
                  choose(ref);
                }}
              >
                <span className="graph-search-kind">{KIND_LABELS[ref.kind]}</span> <strong>{ref.key}</strong>
                {[title, translation]
                  .filter((label, at, all) => label && label !== id && all.indexOf(label) === at)
                  .map((label) => (
                    <span key={label} className="graph-search-title">
                      {label}
                    </span>
                  ))}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
