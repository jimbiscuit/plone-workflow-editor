// Search for a state or a transition, on top of the graph.

import { useContext, useEffect, useRef, useState } from "react";
import { searchGraph } from "../src/core/view/graphSearch";
import type { EntityRef, WorkflowView } from "../src/core/view/workflowView";
import { TranslationsContext } from "./translations";

const KIND_LABELS = { state: "State", transition: "Transition" } as const;

interface Props {
  view: WorkflowView;
  onChoose: (ref: EntityRef) => void;
}

/** Ctrl+F leads there, the arrows browse the results, Enter shows one. */
export function GraphSearch({ view, onChoose }: Props) {
  // When loaded, they are searched even when the graph writes ids.
  const translations = useContext(TranslationsContext);
  const [text, setText] = useState("");
  /** False after a choice or when the field loses focus: the graph is cleared. */
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const matches = searchGraph(view, translations, text);
  // The list may have become shorter since the last move.
  const current = Math.min(active, matches.length - 1);
  const shown = open && text.trim() !== "";

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === "f" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        // The hidden graph stays mounted: the shortcut only applies on its tab.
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
        aria-label="Search for a state or a transition"
        aria-expanded={shown}
        aria-controls="graph-search-results"
        aria-activedescendant={shown && current >= 0 ? `graph-search-${current}` : undefined}
        placeholder="Search (Ctrl+F)"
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
            // First clears the field, then leaves it.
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
            No results.
          </p>
        ) : (
          <ul ref={list} id="graph-search-results" role="listbox" aria-label="Results">
            {matches.map(({ ref, id, title, translation }, index) => (
              <li
                key={`${ref.kind}:${ref.key}`}
                id={`graph-search-${index}`}
                role="option"
                aria-selected={index === current}
                // The field keeps the focus, otherwise the list would close before the click.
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
