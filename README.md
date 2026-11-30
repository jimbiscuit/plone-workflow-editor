# Plone Workflow Editor

Extension VS Code qui affiche un workflow Plone (DCWorkflow) sous forme de graphe éditable. Chaque modification ne change que les lignes concernées du XML : le fichier n'est jamais re-sérialisé.

## Ce qu'elle fait

- **`workflows/<id>/definition.xml`** : graphe des états et des transitions, avec recherche et réorganisation, édition dans des panneaux, matrice filtrable états × permissions avec copier-coller, grille des rôles d'un état, tableau des erreurs, chemins entre deux états, traductions PO et marques des différences avec le dernier commit.
- **`workflows.xml`** : quel workflow est lié à quel type de contenu, et création d'un workflow.
- **Validation** : onglet Problèmes de VS Code, soulignement dans le XML, corrections rapides et alertes sur le graphe, pour chaque `definition.xml` ouvert.

L'éditeur de texte reste l'éditeur par défaut. Pour ouvrir le graphe, utiliser « Ouvrir dans l'éditeur de workflow » dans le titre de l'éditeur XML.

L'extension ne sauvegarde jamais un fichier ouvert, et chaque action s'annule d'un seul coup. Seule la création d'un workflow écrit directement un nouveau `definition.xml` sur le disque.

Il lui faut VS Code 1.100 ou plus récent, et un dossier approuvé (elle lance `git`).

## Installation

```sh
pnpm install
pnpm run package
code --install-extension plone-workflow-editor-0.0.1.vsix
```

## Développement

| Commande | Rôle |
| --- | --- |
| `pnpm run build` | construit l'extension (esbuild) et la webview (Vite) |
| `pnpm run watch` | reconstruit à chaque modification |
| `pnpm run typecheck` | vérifie les types (esbuild ne le fait pas) |
| `pnpm test` | tests unitaires (vitest) |
| `pnpm run test:integration` | tests dans un vrai VS Code ; `VSCODE_TEST_VERSION` choisit la version |

Dans VS Code, F5 lance « Lancer l'extension ».

- `src/core/` : TypeScript pur, sans dépendance à `vscode` (parseur sans perte, modèle, éditions, validation).
- `src/extension/` : les éditeurs personnalisés et les échanges avec VS Code.
- `webview/` : l'interface en React.
- `test/fixtures/real/` : de vrais fichiers, comparés octet par octet. `.gitattributes` interdit à git de convertir leurs fins de ligne.

## Réglages

- `ploneWorkflow.layout.mode` : où sont mémorisées les positions des états. `workspaceState` (défaut), `auto` (disposition recalculée à chaque ouverture) ou `file` (`definition.layout.json` à côté du XML).
- `ploneWorkflow.validation.rules` : sévérité de chaque règle (`error`, `warning`, `info` ou `off`). La liste des règles est proposée par VS Code.

## Documentation

[`docs/plan.md`](docs/plan.md) décrit l'architecture, les choix de comportement et les **limites connues**.
