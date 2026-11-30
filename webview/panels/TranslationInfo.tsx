import { useContext } from "react";
import type { TranslationHit } from "../../src/core/i18n/translations";
import { translationOf, TranslationsContext } from "../translations";

const Origin = ({ hit }: { hit: TranslationHit }) => (
  <span className="translation-origin">
    {hit.file}:{hit.line}
  </span>
);

/** La traduction d'un état ou d'une transition, en lecture seule : elle n'est jamais écrite dans le XML. */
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
        ? `Dossiers consultés : ${localesFolders.join(", ")}`
        : "Aucun dossier « locales » trouvé près de ce fichier."}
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
            {language === null ? "Aucun fichier PO trouvé." : "Traduction introuvable."}
          </p>
          {searched}
        </>
      )}
      <p className="translation-origin">
        msgid « {found.msgid} »{found.fromId && " : le title est vide, l'identifiant est cherché"}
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
