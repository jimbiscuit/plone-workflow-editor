import { useContext } from "react";
import type { TranslationHit } from "../../src/core/i18n/translations";
import { translationOf, TranslationsContext } from "../translations";

const Origin = ({ hit }: { hit: TranslationHit }) => (
  <span className="translation-origin">
    {hit.file}:{hit.line}
  </span>
);

/** The translation of a state or a transition, read-only: it is never written in the XML. */
export function TranslationInfo({ kind, entityKey }: { kind: "state" | "transition"; entityKey: string }) {
  const translations = useContext(TranslationsContext);
  const found = translationOf(translations, kind, entityKey);
  if (!translations || !found) {
    return null;
  }
  const { language, localesFolders } = translations;
  const [used, ...others] = found.hits;
  const searched = (
    <p className="translation-origin">
      {localesFolders.length > 0
        ? `Folders searched: ${localesFolders.join(", ")}`
        : "No “locales” folder found near this file."}
    </p>
  );
  return (
    <div className="translation">
      <span className="field-label">Traduction{language !== null && ` (${language})`}</span>
      {used ? (
        <>
          <p className="translation-text">{used.text}</p>
          <Origin hit={used} />
        </>
      ) : (
        <>
          <p className="translation-missing">
            {language === null ? "No PO file found." : "Translation not found."}
          </p>
          {searched}
        </>
      )}
      <p className="translation-origin">
        msgid “{found.msgid}”{found.fromId && ": the title is empty, the id is looked up"}
      </p>
      {others.length > 0 && (
        <details>
          <summary>Autres traductions ({others.length})</summary>
          <ul>
            {others.map((hit) => (
              <li key={`${hit.file}:${hit.line}`}>
                {hit.text} <Origin hit={hit} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
