import type { TranslationsView } from "../src/core/i18n/translations";

/** The choice of the language and, on the graph, of the labels. */
export function TranslationControls({
  translations: { languages, language },
  shown,
  onShown,
  onLanguage,
}: {
  translations: TranslationsView;
  shown: boolean;
  /** Absent outside the graph: the switch has no effect there. */
  onShown?: (shown: boolean) => void;
  onLanguage: (language: string) => void;
}) {
  return (
    <div className="translation-controls">
      {language !== null && (
        <label>
          Language
          <select value={language} onChange={(event) => onLanguage(event.target.value)}>
            {languages.map((offered) => (
              <option key={offered}>{offered}</option>
            ))}
          </select>
        </label>
      )}
      {onShown && (
        <label
          title={
            language === null
              ? "No PO file found in the “locales” folders near this file."
              : "Write translations instead of ids on the graph"
          }
        >
          <input
            type="checkbox"
            role="switch"
            checked={shown && language !== null}
            disabled={language === null}
            onChange={(event) => onShown(event.target.checked)}
          />
          <span>Translations</span>
        </label>
      )}
    </div>
  );
}
