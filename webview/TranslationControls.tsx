import type { TranslationsView } from "../src/core/i18n/translations";

/** Le choix de la langue et, sur le graphe, des libellés. */
export function TranslationControls({
  translations: { languages, language },
  shown,
  onShown,
  onLanguage,
}: {
  translations: TranslationsView;
  shown: boolean;
  /** Absent hors du graphe : l'interrupteur n'y a pas d'effet. */
  onShown?: (shown: boolean) => void;
  onLanguage: (language: string) => void;
}) {
  return (
    <div className="translation-controls">
      {language !== null && (
        <label>
          Langue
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
              ? "Aucun fichier PO trouvé dans les dossiers « locales » proches de ce fichier."
              : "Écrire les traductions à la place des identifiants sur le graphe"
          }
        >
          <input
            type="checkbox"
            role="switch"
            checked={shown && language !== null}
            disabled={language === null}
            onChange={(event) => onShown(event.target.checked)}
          />
          <span>Traductions</span>
        </label>
      )}
    </div>
  );
}
