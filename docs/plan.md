# Plan : éditeur nodal de workflows Plone (extension VS Code)

## Contexte

La spec `docs/Éditeur nodal de workflows Plone (extension VS Code).md` (issue du brainstorming du 27/11/2026) décrit une extension VS Code qui affiche un `definition.xml` DCWorkflow sous forme de graphe éditable. Chaque modification ne doit changer que les lignes concernées. Le dépôt ne contient que cette spec : le projet part de zéro.

Décisions prises pour ce plan :
- **Portée** : tout le projet, découpé en jalons livrables.
- **Parseur** : tokenizer maison sans perte (pas de `@xml-tools/parser`).
- **Fixtures** : les vrais fichiers (quatre `definition.xml`, dont `article127_workflow`, et un `workflows.xml`) sont dans `test/fixtures/real/`, copiés de `docs/exemple/`. Une petite fixture écrite à la main couvre ce qu'ils ne contiennent pas.

Principe d'architecture (tiré de la spec) : `CustomTextEditorProvider`. Le texte du `TextDocument` est la **seule source de vérité**. Chaque action dans le graphe produit des `TextEdit` ciblés, appliqués via un seul `WorkspaceEdit`. On obtient ainsi sans effort supplémentaire l'annuler/rétablir, l'indicateur « non sauvegardé », le diff git et l'ouverture du XML brut à côté. Le XML n'est jamais re-sérialisé.

## Structure du dépôt

```
package.json            # manifeste de l'extension (customEditors, commandes, réglages)
tsconfig.json, esbuild.mjs, vitest.config.ts
src/
  core/                 # TypeScript pur, aucune dépendance à vscode : testable avec vitest
    xml/tokenizer.ts    # texte → jetons avec offsets
    xml/tree.ts         # jetons → arbre sans perte
    model/dcworkflow.ts # arbre → modèle Workflow (états, transitions, permissions…)
    model/workflows.ts  # arbre → modèle de workflows.xml (types ↔ workflows)
    edit/primitives.ts  # setAttr, setText, insertChild, removeElement → TextEdit[]
    edit/operations.ts  # opérations métier → TextEdit[] (via les primitives)
    edit/permissions.ts # permission-maps et permissions gérées
    edit/shared.ts      # utilitaires communs aux opérations
    edit/workflowsOperations.ts # éditions de workflows.xml (types et déclarations)
    edit/newWorkflow.ts # definition.xml d'un nouveau workflow : squelette ou copie
    validate/rules.ts   # règles → Problem[] (avec plages de texte et corrections)
    view/workflowView.ts # modèle → vue envoyée à la webview (clés, flèches, fantômes)
    view/permissions.ts # matrice, presse-papiers et règles de collage
    view/paths.ts       # chemins entre deux états
    view/problemsTable.ts # filtres et regroupement du tableau des erreurs
    view/workflowsView.ts # workflows.xml → vue envoyée à la webview, classée par workflow
    view/graphSearch.ts   # recherche dans le graphe et nœuds à cadrer
    view/text.ts          # comparaison de textes sans casse ni accents
    i18n/               # lecture des .po et recherche des traductions
    diff/               # différences avec le dernier commit, et leur fusion pour l'affichage
    layout/             # placement, definition.layout.json et géométrie des flèches
    protocol.ts         # messages webview ↔ extension (types partagés)
  extension/
    extension.ts        # activate : enregistre les providers, les commandes et les diagnostics
    workflowEditor.ts   # CustomTextEditorProvider pour definition.xml
    workflowsEditor.ts  # CustomTextEditorProvider pour workflows.xml
    layoutStore.ts      # modes A/B/C pour la position des nœuds
    applyOperation.ts   # saisies, confirmations et WorkspaceEdit d'une édition
    applyWorkflowsOperation.ts # les mêmes, pour workflows.xml
    createWorkflow.ts   # écriture d'un nouveau definition.xml et sa déclaration
    definitionLocator.ts # recherche et ouverture des definition.xml
    permissionClipboard.ts # presse-papiers partagé entre les éditeurs
    translationStore.ts # dossiers locales des documents ouverts : lecture et surveillance
    gitBaseline.ts      # version du fichier au dernier commit, et surveillance du dépôt
    changeFeed.ts       # différences à envoyer à une webview, quand elles changent
    revealInXml.ts      # « Voir dans le XML »
    diagnostics.ts      # DiagnosticCollection, rafraîchissement et corrections rapides
webview/                # React + @xyflow/react + elkjs, bundle Vite → dist/webview
  App.tsx, Graph.tsx, graphElements.tsx, layoutWithElk.ts, editing.ts, ContextMenu.tsx,
  panels/{Details,StatePanel,StatePermissions,CellPanel,TransitionPanel,WorkflowPanel,VariableFields,fields,common}.tsx,
  MatrixTab.tsx, Matrix.tsx, RoleGrid.tsx, OrphanList.tsx, InvalidBanner.tsx, Alert.tsx, problems.ts,
  AddPermissionRow.tsx, ChangeMark.tsx, clipboard.ts, marks.ts, showRoles.ts, vscodeApi.ts,
  ProblemsTab.tsx, GraphSearch.tsx, showInGraph.ts,
  WorkflowsApp.tsx, WorkflowBlock.tsx  # workflows.xml
test/
  fixtures/synthetic.xml         # constructions absentes des vrais fichiers
  fixtures/real/                 # vrais fichiers
  core/*.test.ts                 # vitest
  integration/                   # @vscode/test-electron (smoke tests)
```

## Jalons

### J0 : squelette du projet
- `package.json` : `engines.vscode`, scripts `build` (esbuild pour l'extension, Vite pour la webview), `test` (vitest) et `test:integration`.
- Dépendances : `typescript`, `esbuild`, `vite`, `@vitejs/plugin-react`, `react`, `@xyflow/react`, `elkjs`, `vitest`, `@vscode/test-electron`, `@types/vscode`.
- Contribution `customEditors` :
  - `ploneWorkflow.definition`, selector `**/workflows/*/definition.xml` ;
  - `ploneWorkflow.workflows`, selector `**/workflows.xml`.
  - Les deux en `priority: "option"`. Une commande « Ouvrir dans l'éditeur de workflow » apparaît dans le titre de l'éditeur XML, et l'action inverse dans la webview.

### J1 : parseur sans perte et modèle (risque principal, à faire en premier)
- **`tokenizer.ts`** : balises ouvrantes, fermantes et auto-fermantes, attributs (nom, valeur, plage de la valeur, type de guillemet), texte, commentaires, `<?xml?>`, DOCTYPE, CDATA. Chaque jeton garde `[start, end)`. En cas d'erreur, on lève `{offset, line, message}`.
- **`tree.ts`** : `Element { name, attrs, start, end, openTag: Range, closeTag: Range|null, selfClosing, lineIndent, children, textRanges }`. `lineIndent` contient les espaces en début de ligne de la balise ouvrante. Les vrais fichiers n'ont pas de pas d'indentation unique (contenu d'`obsolete` décalé d'un espace, `<guard>` à +2 dans `ticket_workflow`) : `usualIndent` le déduit par couple parent-enfant.
- **`dcworkflow.ts`** : construit un modèle typé qui garde une référence à l'`Element` source de chaque entité :
  - Workflow : `workflow_id`, `title`, `description`, `state_variable`, `initial_state`, `manager_bypass`, permissions gérées, variables ;
  - State : id, title, exit-transitions, permission-maps (`acquired`, rôles) ;
  - Transition : id, `new_state`, `title`, `trigger`, `before_script`/`after_script`, action, guard complet ;
  - `<worklist>`, `<script>` et tout élément inconnu sont conservés en `raw` (lecture seule).
- **Primitives d'édition** (`primitives.ts`) :
  - `setAttr` remplace uniquement la plage de la valeur et ajoute l'attribut avant `>` s'il n'existe pas ;
  - `setText` ;
  - `insertChild(parent, xml, position)` prend l'indentation la plus fréquente des frères de même nom, ou à défaut celle du parent plus l'écart habituel pour ce couple parent-enfant. Les commentaires voisins ne bougent pas ;
  - `removeElement` supprime les lignes entières, retour à la ligne compris, si l'élément est seul sur ses lignes.
  - Si une édition ne change rien, la primitive renvoie `[]`.
- **Tests** :
  - aller-retour : `parse(text)` puis reconstitution à partir des jetons doit redonner le texte à l'octet près, sur chaque fichier de `fixtures/**` (CRLF, BOM, lignes ne contenant que des espaces dans `<default>`, `<guard>` vide sur deux lignes) ;
  - chaque primitive : le diff produit ne touche que les lignes attendues.
- **Fixture `synthetic.xml`** : `<worklist>`, `<script>`, élément inconnu, commentaires, CDATA, entités, apostrophes, balise sur plusieurs lignes et `<guard/>`. Les variantes CRLF et BOM sont générées par les tests.

### J2 : extension et graphe en lecture seule
- **`workflowEditor.ts`** :
  - `resolveCustomTextEditor` parse le document et envoie `layout`, puis `model` à la webview ;
  - écoute `onDidChangeTextDocument` (avec un debounce de 150 ms) et renvoie le modèle à chaque changement ;
  - si le XML est invalide, envoie `{type:"parseError", line, message}`. La webview garde alors le dernier modèle valide et affiche le bandeau « XML invalide ligne X ». Une webview recréée reçoit à nouveau ce dernier modèle.
- **`core/view/workflowView.ts`** : la webview reçoit une vue dédiée, sans les `source` du modèle, qui enverraient plusieurs fois l'arbre XML. `revealInXml` désigne une entité par sa clé, pas par des offsets qui pourraient être périmés.
- **Clés** : les identifiants ne sont pas forcément uniques (`envclassone_workflow` a deux états `abandoned`). La clé est `id`, puis `id#2`. Une cible ou une transition en double est lue à sa première occurrence.
- **Webview** :
  - nœuds = états, avec un badge pour l'état initial, disposés par ELK de haut en bas (nettement plus lisible que de gauche à droite sur les vrais fichiers) ;
  - flèches = couples (état source, transition), donc une transition partagée comme `abandon` produit plusieurs flèches ;
  - une transition ou un `new_state` introuvable mène à un **nœud fantôme** en pointillés ;
  - un `new_state` vide donne une boucle ;
  - icône sur la flèche quand le guard contient une expression ;
  - liste latérale des transitions qu'aucune flèche ne montre ;
  - panneaux en lecture seule.
- **`layoutStore.ts`**, réglage `ploneWorkflow.layout.mode` = `workspaceState` (défaut) | `auto` | `file` :
  - `auto` : ELK à chaque ouverture ;
  - `file` : `definition.layout.json` à côté du XML, écrit au premier déplacement avec tous les nœuds. Un fichier illisible n'est jamais écrasé ;
  - `workspaceState` : `context.workspaceState`, avec l'URI comme clé.
  - Dans les modes `file` et `workspaceState`, les nœuds sans position sont placés par ELK.
- **Protocole** (`protocol.ts`) :
  - de la webview vers l'extension : `ready`, `openAsXml`, `moveNodes`, `revealInXml`, `rendered` (pour les tests) ;
  - de l'extension vers la webview : `init`, `model`, `parseError`, `layout`.
  - `op` a été ajouté en J3, `diagnostics` en J4, `copy` et `clipboard` en J5.
- **BOM et fins de ligne**, vérifié avec VS Code 1.147.0 et 1.100.0 (`test/integration/encoding.ts`) :
  - en LF ou CRLF, avec ou sans BOM, une édition des primitives puis une sauvegarde ne changent que la valeur visée. `getText()` retire le BOM, que la sauvegarde conserve ;
  - **des fins de ligne mélangées sont uniformisées** (observé avec une majorité de CRLF).

### J3 : édition
- **`edit/operations.ts`** : `planOperation(document, workflow, operation)` est pure et renvoie des `TextEdit` ciblés (`coalesce`), les clés de nœuds qui changent et l'entité à sélectionner. `impact` donne le texte des confirmations. Le résultat est relu avant d'être rendu. Les opérations composées (guard) s'appliquent étape par étape, puis se réduisent à un remplacement (`diffEdit`) qui ne coupe jamais un `\r\n`.
- **Portée** : J3 initiale, plus la modification de `new_state` et des descriptions, la suppression d'une `<transition>` et l'édition des `<variable>` existantes (leur création et leur suppression sont venues après J6 : voir « Variables »).
  - Propriétés : seuls les champs modifiés sont envoyés. Un attribut absent vaut `""` et un booléen équivalent n'est pas réécrit.
  - Description : mise à jour là où elle est écrite (attribut ou élément), sinon un `<description>` est créé.
  - Guard : seules les valeurs modifiées, ajoutées ou retirées bougent. Ordre : permission, role, group, expression.
  - `<default>` : les lignes de blancs sont gardées. Un contenu inconnu reste en lecture seule et un commentaire n'est jamais effacé.
- **États** :
  - un état créé est vide, après le dernier `<state>` ;
  - une copie y va aussi, commentaires compris. Son `title` suit le nouvel id s'il était égal à l'ancien ;
  - la suppression retire le seul `<state>`, après confirmation si des `new_state` le ciblent ou s'il est initial.
- **Flèches** : en supprimer une retire l'`<exit-transition>`. En tirer une de A vers B (ou A vers A) propose les transitions qui mènent à B, ou d'en créer une ; s'il n'y en a aucune, seul l'identifiant est demandé. Une transition créée suit le modèle des exports (`trigger="USER"`, action de catégorie `workflow`, guard vide).
- **Renommage** : toutes les références changent en une seule annulation, y compris les `<match>` des worklists sur la variable d'état. Le `title` ne change pas. Les expressions, URL, scripts et fichiers `.py` restent hors périmètre.
- **Doublons** : une opération vise l'élément désigné par sa clé ; les références désignent la première occurrence. Seule celle-ci entraîne ses références (renommage). En supprimant une transition qui a un homonyme, les `<exit-transition>` sont gardés. Relier vers un état en double non premier est refusé.
- **Extension** (`applyOperation.ts`) :
  - les saisies et confirmations sont natives (injectées dans les tests) ;
  - puis un seul `WorkspaceEdit` est calculé sur le texte du moment. **Jamais de sauvegarde** ;
  - les éditions d'un éditeur passent une à une ;
  - un XML invalide ou une cible disparue donnent un message, sans modification.
- **Fins de ligne mélangées** : VS Code les uniformise dès l'ouverture. Décision : comparer avec les octets du fichier et **avertir une fois** par document et par session, avant la première édition.
- **Positions** : au renommage d'un état, la position est copiée vers la nouvelle clé et l'ancienne est gardée pour l'annulation. Un nouvel état se place au clic droit, une copie dans une place libre à côté de la source. Une édition ne crée jamais `definition.layout.json`.
- **Webview** :
  - panneaux en formulaires (`panels/fields.tsx`) : validation à la sortie du champ, avec Entrée (Ctrl+Entrée sur plusieurs lignes) ou Ctrl+S ; Échap annule ;
  - menus du clic droit (`ContextMenu.tsx`) sur un état, une flèche et le fond ;
  - poignée au survol d'un état ; la touche Suppr reste désactivée ;
  - sur un XML invalide, tout est désactivé.
- **Protocole** : `op`, puis `nodePositions` (avant le modèle) et `select` (après).
- La copie et le collage des permissions ont rejoint le menu des états en J5.
- **Limites connues** :
  - après le renommage du premier de deux états homonymes, le second change de clé. Si l'on annule, les deux nœuds peuvent se superposer ;
  - un `<guard/>` ou un état écrit sur une ligne est développé au premier ajout et ne se referme pas ensuite.

### J4 : validation
- **`validate/rules.ts`** : `validate(document, workflow, settings)` est pure. Chaque anomalie a un id, une sévérité, un message, la plage à souligner, l'entité concernée (`ref`, et `edgeKey` si une seule flèche est en cause) et parfois une correction (`fix`) :
  - `unknown-transition` (erreur) : une `<exit-transition>` référence une transition inexistante ;
  - `unknown-state` (erreur) : `new_state` ou `initial_state` désigne un état inexistant. Un `new_state` vide est valide, pas un `initial_state` vide ;
  - `undeclared-permission` (erreur) : une map porte sur une permission non déclarée ;
  - `missing-permission-map` (avertissement) : une permission gérée n'a pas de map dans un état ;
  - `isolated-state` (avertissement) : aucune `<exit-transition>`, et aucune flèche d'un autre état n'y mène. Ignoré s'il n'y a qu'un état ;
  - `orphan-transition` (avertissement) : transition utilisée par aucun état ;
  - `duplicate-role` (avertissement) : même rôle deux fois dans une map ;
  - `duplicate-id` (erreur) : deux états ou deux transitions de même identifiant, signalés à partir du second. Les références désignent le premier.
  - `duplicate-permission-map` (erreur) : deux maps d'un état pour la même permission, signalées à partir de la deuxième. Une correction retire la map seulement si elle répète la première (`acquired` et ensemble des rôles) et ne contient ni commentaire ni élément non géré. Entre deux maps différentes, aucune : celle que Plone applique n'a pas été vérifiée.
- **Maps manquantes** : une permission mappée dans **aucun** état (`Manage portal` dans codt et envclassone) donne un seul avertissement, sur sa ligne `<permission>`. Sinon, un avertissement par état concerné.
- **Suggestion de permission** : la plus proche (Levenshtein), si elle est seule à cette distance et à 20 % au plus de la longueur du nom écrit. Au-delà, les fixtures donnent de mauvaises propositions. Si l'état a déjà une map pour elle, il n'y a pas de correction.
- Réglage `ploneWorkflow.validation.rules` : `{ "<ruleId>": "error" | "warning" | "info" | "off" }`. Une valeur inconnue est ignorée.
- **`extension/diagnostics.ts`** :
  - tout `definition.xml` du disque ouvert, avec ou sans graphe (`activationEvents: onLanguage:xml`). Les fichiers jamais ouverts ne sont pas validés ;
  - sur un XML invalide, une seule erreur à la ligne fautive ;
  - corrections rapides (retirer le rôle en double, corriger le nom de la permission), sans sauvegarde ni avertissement sur les fins de ligne mélangées : toute frappe dans l'éditeur de texte a le même effet.
- **Webview** : message `diagnostics` après chaque `model`, et seul quand le réglage change. Alertes sur les nœuds, les flèches, les transitions orphelines et « Workflow » ; les messages sont dans l'infobulle et en tête du panneau. Les anomalies ne relancent pas la disposition.

### J5 : permissions et vue matrice
- **Opérations** (`edit/permissions.ts`) :
  - `setPermissionMaps` donne leur contenu à des cases (`null` retire la map) : tous les collages ;
  - `changePermissionMaps` est relative (rôles ajoutés ou retirés, `acquired`) et calculée sur le texte courant : deux clics rapides ne s'écrasent pas ;
  - `addPermission` et `removePermission`, avec ou sans les permission-maps ;
  - tout est calculé sur le document d'origine, sans le relire entre deux cases. Les insertions au même endroit sont groupées.
- **Écriture** :
  - une case identique (`acquired` et ensemble des rôles, sans tenir compte de l'ordre ni des doublons) ne produit aucun diff ;
  - les rôles gardés ne bougent pas. Un ajout prend sa place dans une liste triée, sinon va à la fin ;
  - une nouvelle map suit celle de la permission déclarée précédente, sinon précède la suivante ;
  - sans map, DCWorkflow acquiert la permission sans rôle : une map créée par un ajout de rôle ou de permission est en `acquired="True"` ;
  - aucune map n'est créée pour une permission non déclarée (message), mais celles qui existent sont modifiables ;
  - refus : deux maps pour la permission visée, ou un commentaire qui serait perdu.
- **Copier-coller sur trois niveaux** (`view/permissions.ts`, pur) :
  1. état complet : la cible devient identique, les maps en trop sont retirées. Entre deux workflows, les permissions que la source ne gère pas sont gardées ;
  2. une permission, collable sur une sélection multiple d'états ;
  3. un rôle : deux actions, l'ajouter ou le retirer sur les permissions où la source l'a.
- Le **presse-papiers** est gardé par l'extension (`permissionClipboard.ts`) et partagé entre les éditeurs ouverts : on copie dans un workflow et on colle dans un autre. Messages `copy` et `clipboard`.
- **Permissions gérées** : à l'ajout, une modale propose de créer les maps manquantes ; à la suppression, de retirer les maps (les `guard-permission` sont conservés et cités). Un seul `WorkspaceEdit`.
- **Sélection multiple d'états** : Ctrl/Cmd/Maj+clic sur les nœuds ou les en-têtes de la matrice.
- **Vue matrice** (onglet de la webview ; le graphe reste monté, masqué) :
  - états en colonnes, permissions en lignes (déclarées, puis seulement mappées) ;
  - un clic sur une case ouvre l'éditeur de rôles **dans le panneau de droite** : le focus reste utilisable pour la sélection et le clavier. Le même éditeur sert dans le panneau d'un état ;
  - sélection rectangulaire à la souris ou avec Maj+flèches, Ctrl/Cmd+C et V entre plages de même taille ou d'une case vers N cases. Coller une case sans map retire la map ;
  - les cases et les en-têtes sont marqués à partir des diagnostics (`permission` ajoutée à `Problem`).
  - Ces raccourcis sont une proposition par défaut ; la spec laisse ce point ouvert.
- **Grille des rôles** d'un seul état (`RoleGrid.tsx`), dans le même onglet : un sélecteur « Tous les états » / « Un état » (`MatrixTab.tsx`) :
  - permissions en lignes (celles de l'état), `acquired` puis les rôles en colonnes, une case à cocher par croisement. Une ligne sans map est hachurée, avec `acquired` coché ;
  - les colonnes sont les rôles du fichier, triés, puis ceux ajoutés par « + », dans leur ordre d'ajout. Une colonne reste affichée après le retrait de son dernier usage, tant que la webview vit ;
  - menu d'un en-tête de rôle : le copier, le cocher ou le décocher partout ; d'`acquired` : cocher ou décocher partout ; d'une permission : la copier, coller ici une permission copiée. Chaque action fait une seule édition ;
  - pas de sélection rectangulaire ;
  - elle montre le dernier état sélectionné et suit ses renommages. « Voir les permissions par rôle » l'ouvre depuis le menu d'un état, un en-tête de la matrice ou le panneau d'un état. Le mode et l'état sont gardés dans l'état de la webview.
- **Boutons « + »** :
  - après la dernière ligne des deux vues (`AddPermissionRow.tsx`) : ajouter une permission, avec la demande `addPermission` ;
  - après la dernière colonne de la grille des rôles : un champ ouvre une colonne pour un rôle. Le XML ne change qu'à la première case cochée. Un rôle déjà affiché est seulement amené dans la vue.
- Sur un XML invalide, seules la copie et la consultation restent possibles.
- **Limite connue** : quand un état a deux maps pour la même permission, les panneaux et la matrice ne montrent que la première, avec un avertissement dans l'éditeur de rôles. La règle `duplicate-permission-map` le signale.

### J6 : workflows.xml
- **Un `portal_type` n'a qu'un seul workflow**, partagé ou non avec d'autres types (règle donnée par l'utilisateur ; le vrai fichier la respecte : 32 types, 8 workflows partagés). Un premier tableau « type → chaîne de workflows » a été abandonné pour cette raison.
- **`model/workflows.ts`** : les `<object>` déclarés, le premier `<bindings>`, son `<default>` et les `<type type_id>` avec leurs `<bound-workflow>`. Il lit le fichier tel qu'il est, même s'il y en a plusieurs. Une autre racine qu'`<object>` est une erreur ; l'inconnu reste en `raw`.
- Observé dans les vrais fichiers :
  - le dossier `codt_uniquelicence_workflow` contient `workflow_id="buildlicence_workflow"` : les deux noms peuvent différer, et `workflows.xml` emploie celui du **dossier** ;
  - `activation_workflow` est lié à des types sans être déclaré dans `workflows.xml` : un workflow peut venir d'ailleurs ;
  - `<default>` est facultatif, et le fichier contient des commentaires `##code-section`.
- **Exigence : `git diff` ne montre que les modifications demandées.** Rien n'est re-sérialisé, et **le classement n'existe qu'à l'écran** : aucun élément n'est trié ni déplacé dans le fichier.
  - Changer le workflow d'un type ou de `<default>` ne modifie que la valeur de `workflow_id` (une ligne). Retirer ou remettre un workflow retire ou ajoute une ligne.
  - **Aller-retour sans diff** : retirer ou ajouter un `<bound-workflow>` change la forme d'un `<type>` (`/>` ou ` />`, `<type/>`, une ligne). L'éditeur mémorise le texte avant et après (`Shapes`) ; au changement inverse, il repart du texte d'origine, si le `<type>` n'a pas été retouché.
  - Un élément nouveau prend l'indentation de ses voisins, et les guillemets et la fermeture les plus fréquents pour son nom. Une déclaration suit la dernière, donc reste dans sa section `##code-section`.
- **Édition** (`edit/workflowsOperations.ts`) : `assignType`, `setDefault`, `addType`, `removeType`, `declareWorkflow`. Les changements portent le workflow attendu : si le XML a changé, ils sont refusés. Une suppression n'efface jamais un commentaire placé dans l'élément. Un `type_id` ne se renomme pas, et une déclaration ne se supprime pas.
  - Un `<type>` ou `<default>` avec **d'autres attributs** (`remove`, `default_chain`…) est verrouillé, car leur effet n'est pas interprété. Un type à **plusieurs workflows** se corrige dans le XML. Les deux restent supprimables.
  - Comme pour `definition.xml` : saisies et confirmations natives, un seul `WorkspaceEdit`, jamais de sauvegarde, avertissement sur les fins de ligne mélangées.
- **Vue** (`WorkflowsApp.tsx`) : un bloc par workflow, déclaré ou lié, par ordre alphabétique, même sans type ; puis « Sans workflow ». Un bloc à part réunit les types à plusieurs workflows, s'il y en a.
  - Un type se **glisse** d'un bloc à l'autre (HTML natif ; la liste défile près des bords). « Changer de workflow… » fait la même chose par une liste, au clavier ou quand le filtre masque la cible.
  - Menu d'un bloc : ouvrir, nouveau type ici, définir ou retirer comme workflow par défaut, voir la déclaration.
  - Marques, pour information et sans diagnostic VS Code : « par défaut », « en double » (`type_id`), « non déclaré », « autre profil » (définition ailleurs dans le dossier ouvert), « introuvable ».
  - Le filtre et le défilement sont gardés quand la webview est recréée.
- **Nouveau workflow** (`createWorkflow.ts`, `edit/newWorkflow.ts`) : l'identifiant, puis le modèle.
  - Squelette au format des exports : état `creation`, `state_variable="review_state"`, les cinq variables standard, sans permission ni transition.
  - Ou copie d'un `definition.xml` trouvé (le texte de l'éditeur s'il n'est pas sauvegardé) : seul `workflow_id` change, et `title` s'il le répétait. Les autres fichiers du dossier source (scripts) ne sont pas copiés ; un message les cite.
  - **`definition.xml` est écrit sur le disque** à côté de `workflows.xml`, sans jamais écraser ; la déclaration `<object>` est ajoutée sans sauvegarder. Si cet ajout échoue, ce qui vient d'être créé est retiré. **Annuler retire la déclaration, pas le fichier.**
- **Ouverture** (`definitionLocator.ts`) : un clic sur un workflow cherche `workflows/<id>/definition.xml` (espaces → `_`) à côté du fichier, sinon avec `workspace.findFiles` (choix s'il y en a plusieurs), puis l'ouvre dans l'éditeur nodal. La recherche est gardée jusqu'à la création ou la suppression d'un `definition.xml`, ou la recréation de la webview.
- **Protocole** : `workflowsOp`, `openWorkflow` et `revealChain` ; en retour `workflowsModel`, puis `definitions`, et `showWorkflow` après une création. La page indique son éditeur (`data-view-type`), et `main.tsx` choisit `App` ou `WorkflowsApp` sans attendre `init`.
- **Limites connues** :
  - la vue décrit le XML tel qu'il est écrit. Le code d'import de Plone **n'a pas pu être lu** : on n'a pas vérifié qu'un `<type>` sans `<bound-workflow>` (« Sans workflow ») ne reçoit pas le workflow par défaut, ni ce que font un `type_id` en double, `remove` et `default_chain` ;
  - la mémoire des formes dure tant que l'éditeur est ouvert ; ensuite, seule l'annulation est exacte. Retirer puis recréer `<default>` ne retrouve pas une position ou une forme inhabituelle ;
  - des réglages VS Code qui reformatent à la sauvegarde (espaces de fin de ligne, formateur XML) peuvent modifier d'autres lignes ; les `definition.xml` contiennent des lignes de blancs ;
  - hors du dossier ouvert, seule la définition du même profil est trouvée ;
  - `findFiles` suit `files.exclude` : une définition d'un dossier exclu est « introuvable » ;
  - la surveillance peut manquer la suppression d'un dossier entier.

### Chemins entre deux états
- Avec **deux** états marqués (Ctrl/Cmd/Maj+clic) : bouton « Chemins A → B » du panneau de droite, ou menu d'un des deux états. A est le premier choisi. « Inverser » donne B → A ; « Quitter » ou Échap sort du mode. Le collage des permissions sur les états marqués ne change pas.
- Un chemin est une suite d'états sans répétition. Les flèches parallèles d'une étape sont **regroupées** (`t1 | t2`) et les boucles ignorées.
- Seule la forme du graphe compte : **les gardes ne sont pas évalués**. Un chemin affiché n'est donc pas forcément permis à un utilisateur donné.
- `core/view/paths.ts` : algorithme de Yen, qui produit les chemins par longueur croissante. Au-delà de 250, seuls les plus courts sont listés ; les flèches de **tous** les plus courts restent renforcées (deux parcours en largeur).
- La webview calcule tout depuis `WorkflowView` : aucun message nouveau. Le mode n'est pas conservé quand la webview est recréée.

### Déviation des flèches
- Glisser la capsule d'une flèche (au-delà de 3 px) la dévie ; un clic la sélectionne toujours. C'est purement visuel : **le XML n'est jamais touché**, et on peut le faire même s'il est invalide.
- On mémorise le **décalage** par rapport à la place de la capsule sur la flèche non déviée : la déviation suit les déplacements des états. Elle suit aussi le renommage d'un état ou d'une transition (`Plan.edgeKeys`), mais une copie d'état n'en hérite pas.
- La mémorisation suit `ploneWorkflow.layout.mode`. Les décalages sont dans la table des positions, sous `bendKey(clé de flèche)` : même message `moveNodes`, même stockage. Dans `definition.layout.json`, ils forment une section `edges`, absente sans flèche déviée.
- « Redresser la flèche » (clic droit) enregistre un décalage nul, que le fichier n'écrit pas.
- Tracé (`edgePath.ts`) : la courbe est coupée à la capsule, puis ce point et ses deux voisins de contrôle sont décalés. La flèche passe toujours par la capsule, sans angle ni saut au début du geste.

### Traductions PO
- Le msgid est le `title`, comparé **tel quel** (ni approximation, ni repli sur l'identifiant). Avec un title vide, c'est l'identifiant qui est cherché.
- Recherche de `locales/<langue>/LC_MESSAGES/*.po` dans le dossier du XML puis dans ses parents, jusqu'au dossier de travail inclus (hors dossier de travail : 8 parents). La proximité prime ; dans un même `locales`, `plone.po` puis les domaines par ordre alphabétique.
- Ignorés : `msgstr` vide, `fuzzy`, `msgctxt`, pluriels, entrées obsolètes. Une entrée mal formée est sautée.
- Règle de validation `missing-translation` (`error` par défaut) : une anomalie par état ou transition introuvable dans la langue affichée, ou une seule sur le workflow s'il n'y a aucun `.po`. Elle est à part de `validate`, car les `.po` se chargent après le XML. Rien n'est signalé avant, ni sur un document sans titre ou une version `git:`.
- Langue : liste de l'en-tête, mémorisée dans `workspaceState` et commune aux éditeurs ; à défaut `fr`, puis `fr_*`, puis la première. Sans chaînage de `fr_BE` vers `fr`.
- Interrupteur « Traductions » (état de la webview, désactivé par défaut) : les nœuds, les flèches et la liste des chemins montrent la traduction, ou l'identifiant s'il n'y en a pas. La matrice, les orphelines et les listes déroulantes gardent les identifiants. Les panneaux État et Transition montrent toujours la traduction, son msgid et son fichier. **Elle n'est jamais écrite dans le XML.**
- Messages `translations` (après chaque `model`, et à chaque changement des `.po` ou de la langue) et `setLanguage`. Le modèle n'est pas renvoyé quand un `.po` change.
- Les `.po` sont surveillés : `locales` dans chaque parent consulté, puis le contenu de chaque `locales` trouvé. Seul le contenu enregistré est lu.
- **Limites connues** : le texte de `<action>`, que le menu de Plone peut afficher, n'est pas cherché ; les traductions de paquets installés ailleurs ou situés au-dessus du dossier ouvert ne sont pas trouvées ; deux entités au même title ont la même traduction.

### Différences avec le dernier commit
- Dans les deux éditeurs, comme la gouttière Git : **bleu** = modifié, **vert** = ajouté, **rouge** = supprimé, avec un badge carré `~`, `+` ou `−`. La référence est **`HEAD`** : les marques restent après un enregistrement et disparaissent après un commit ; l'indexation ne change rien. Fichier absent de `HEAD` ou dépôt sans commit : tout est ajouté. Hors dépôt, fichier ignoré, git absent ou désactivé (`git.enabled`), XML invalide au commit : aucune marque, sans message à l'écran.
- **Le sens est comparé, pas le texte** (`core/diff/`) : ni mise en forme, ni commentaires, ni ordre (sauf celui des workflows d'un même type). Les éléments sont appariés par identifiant. Un déplacement de nœud ou de flèche n'est pas une différence.
- **Renommage** d'un état ou d'une transition : reconnu si tout le reste est identique et sans autre candidat. Un seul élément « Renommé », et les références mises à jour ne sont pas marquées. Sinon : une suppression et un ajout.
- Les éléments **supprimés** sont montrés à leur place, sans action. Ils restent hors de `WorkflowView` : chemins, listes déroulantes, validation, sélection et collages de la matrice ne les voient pas. Dans le graphe, leurs nœuds sont à part : ni mémorisés, ni disposés par ELK, ni comptés par `rendered`.
- Une flèche modifiée (cible ou transition) n'a qu'un badge sur son libellé : le trait bleu désigne déjà la sélection et les chemins. Ajouter ou retirer une flèche ne marque pas l'état.
- **Git** (`gitBaseline.ts`) : la commande `git` (réglage `git.path`), et non l'API de l'extension Git, qui peut ignorer un dépôt parent ou imbriqué (d'après ses réglages par défaut, non vérifié à l'exécution). `core.fsmonitor=false` et pas de `--filters`, pour qu'un dépôt ne fasse rien exécuter ; l'extension est désactivée dans un dossier non approuvé. `HEAD`, `index`, `logs/HEAD` et `packed-refs` sont surveillés ; le dépôt est aussi relu au retour sur la fenêtre ou sur l'onglet.
- Messages `changes` et `workflowsChanges`, envoyés seulement quand les différences changent (aucun hors d'un dépôt). Elles sont calculées sur le dernier modèle valide.
- **Limites connues** :
  - un `git diff` peut exister sans aucune marque (commentaires, attributs non lus, ordre, doublons de rôles) ;
  - avec des identifiants en double, retirer le premier peut attribuer les différences à la mauvaise copie ;
  - un état supprimé puis recréé à l'identique sous un autre nom passe pour un renommage ;
  - un fichier déplacé et non commité est tout en vert ; Git LFS et les filtres ne sont pas gérés ;
  - un nœud supprimé sans position mémorisée est placé près de ses anciens voisins ; s'il arrive après le premier cadrage, il peut être hors de l'écran.

### Variables : création et suppression
- Panneau du workflow : « + Ajouter une variable… » et, dans chaque bloc, « Supprimer la variable ». Pas de renommage.
- **Création** : seul l'identifiant est demandé. Il est refusé s'il est pris par une autre variable ou égal à `state_variable`. La `<variable>` suit la dernière, avec `for_catalog="False"`, `for_status="True"`, `update_always="True"`, une description, un `<default>` et un `<guard>` vides. Son bloc est ouvert et amené à l'écran (message `showVariable`, après `select`).
- **Suppression** : toujours confirmée. Le message cite les worklists dont un `<match>` porte sur la variable et signale les cinq variables standard. Seule la `<variable>` est retirée ; les expressions et les scripts ne sont pas vérifiés.
- Un `<default>` qui ne contient que des blancs n'est plus affiché comme un élément non géré.
- **Limites connues** : l'import par Plone d'une description et d'un `<default>` vides n'a pas été vérifié ; modifier `state_variable` n'est pas contrôlé face aux variables existantes.

### Tableau des erreurs
- 3ᵉ onglet de l'éditeur de `definition.xml`, « Erreurs (n) » : **le workflow ouvert seulement**. n compte toutes les anomalies, avertissements et infos compris, sans tenir compte des filtres ; une règle sur `off` reste absente.
- Colonnes : sévérité, règle (`ruleId`, comme dans les réglages), élément, permission, message, dans l'ordre du XML.
- Filtres cumulables : recherche (message, règle, élément, permission, sans casse ni accents), sévérités à bascule (leur nombre tient compte des deux autres filtres) et règle. La règle choisie reste proposée quand elle n'a plus d'anomalie.
- « Grouper par » : aucun, sévérité (de la plus grave à la moins grave), règle, élément ou permission (par première apparition, « Sans permission » à la fin). Les groupes se replient ; changer de regroupement déplie tout.
- Un clic sur une ligne, ou Entrée sur son élément, sélectionne l'entité sans quitter l'onglet : le panneau de droite permet de corriger et de voir le XML. La sélection vaut aussi dans le graphe et la matrice.
- Filtres, regroupement et groupes repliés sont gardés dans l'état de la webview.
- Sous 1150 px, la sévérité se réduit à son symbole et la règle passe à la ligne. Sous 920 px, la colonne Permission est masquée : chaque message cite sa permission, ce qu'un test vérifie sur les fixtures.
- Ni l'extension ni le protocole n'ont changé : tout vient du message `diagnostics`. La logique est dans `core/view/problemsTable.ts`.
- Non prévu : tri par colonne, corrections rapides depuis le tableau, anomalies des autres workflows. Le centrage du graphe passe par « Voir dans le graphe » (voir « Recherche et centrage »).

### Retour vers workflows.xml
- Bouton « ← workflows.xml » dans l'en-tête de l'éditeur de `definition.xml`, disponible même sur un XML invalide. Message `openWorkflows`.
- La cible est le `workflows.xml` du même profil (`../../../workflows.xml`). À défaut, `findFiles("**/workflows.xml")`, avec un choix s'il y en a plusieurs et un message s'il n'y en a aucun.
- Elle s'ouvre dans l'éditeur nodal, filtre vidé, sur le bloc du workflow, surligné 3 s (message `showWorkflow`, comme après une création). Le workflow est désigné par le **dossier** de la définition (espaces ↔ `_`), pas par son `workflow_id`. S'il n'est cité nulle part, un message le dit.
- `WorkflowsEditorProvider.show` : une webview masquée est détruite et ne reçoit rien. La demande attend son prochain `ready`. Un éditeur déjà visible reste dans sa colonne.
- **Limite connue** : depuis un profil sans `workflows.xml`, hors du dossier ouvert, rien n'est trouvé.

### Réorganiser le graphe
- Bouton des contrôles du graphe et menu du fond, même sur un XML invalide (le XML n'est pas touché). Toujours confirmé : les positions et les flèches déviées sont perdues, **sans annulation**.
- `LayoutStore.reset` n'agit que sur le mode en cours. En `file`, `definition.layout.json` est supprimé, puis recréé au prochain déplacement ; un fichier illisible n'est jamais supprimé, et rien n'est alors redisposé. Des positions restées d'un autre mode sont gardées.
- Messages `resetLayout`, puis `layout` avec `reset: true` : la webview relance ELK et recadre. Comme à la première ouverture, les nouvelles positions ne sont mémorisées qu'au premier déplacement.

### Recherche et centrage
- Champ en haut à gauche du graphe ; Ctrl/Cmd+F y mène sur l'onglet Graphe. États puis transitions, par identifiant, `title` ou traduction chargée (même non affichée), sans casse ni accents. D'abord les identifiants qui commencent par le texte, puis ceux qui le contiennent, puis les autres.
- Flèches, Entrée ou clic choisissent. Échap vide le champ puis le quitte, sans fermer les chemins.
- Le résultat est sélectionné et cadré, à l'échelle 1 au plus : l'état, ou les états que relie la transition. Une transition sans flèche est seulement sélectionnée. Les éléments supprimés et les nœuds fantômes ne sont pas cherchés.
- « Voir dans le graphe », dans les panneaux État et Transition, fait de même depuis la matrice ou le tableau des erreurs.
- **`fitView` (@xyflow/react 13)** : un `padding` donné en nombre compte en pixels. Les marges sont donc écrites en pourcentage.
- Non vérifié : Ctrl+F dans un vrai VS Code (essayé dans Chromium).

### Filtre de la matrice
- Champs « Permissions » et « États » (identifiant ou titre), sans casse ni accents ; les termes séparés par des virgules s'additionnent. La case d'angle compte « n sur m ».
- La plage, le clavier, la copie, le collage et le panneau des cases utilisent les mêmes axes (`matrixAxes`, `rangeBetween`) : **aucune case masquée n'est modifiée**. Changer le filtre efface la sélection de cases.
- Ctrl+C et Ctrl+V dans un champ de filtre restent ceux du navigateur.
- Les lignes et colonnes supprimées suivent le même filtre. La ligne « + » reste.
- « Un état » : seul le filtre des permissions vaut. Les actions d'une colonne ne visent alors que les lignes affichées, et leur libellé le dit. « Copier le rôle » prend toujours l'état entier.
- Les menus d'un en-tête d'état gardent leur portée : l'état entier, et tous les états marqués, même masqués (le libellé donne leur nombre).
- **Limite connue** : une permission ajoutée, ou un état créé ou renommé, qui ne répond pas au filtre n'apparaît pas ; seul le compte « n sur m » le montre.

## Fichiers critiques
- `src/core/xml/tokenizer.ts` et `tree.ts` : la garantie de préservation du format en dépend.
- `src/core/edit/primitives.ts` : déduction de l'indentation et suppression par lignes entières.
- `src/extension/workflowEditor.ts` : synchronisation entre texte, modèle et webview, état d'erreur.

## Vérification
- `npm test` (vitest) :
  - aller-retour octet par octet sur `test/fixtures/**` ;
  - tests unitaires des primitives et des opérations, chacun vérifiant le diff exact ;
  - règles de validation sur le vrai `article127_workflow` : les cinq anomalies de la spec sont détectées, ainsi que `invalidate_completion` (transition inexistante référencée par `complete`).
- Les fichiers ajoutés dans `test/fixtures/real/` sont parcourus automatiquement par l'aller-retour et le balayage des primitives.
- `npm run test:integration` (@vscode/test-electron) : ouvrir un vrai workflow avec le custom editor, appliquer une opération (renommer un état), vérifier le texte du document et qu'un undo restaure l'original.
- Manuel (F5, Extension Development Host) :
  - ouvrir un `definition.xml`, éditer dans le graphe puis vérifier avec `git diff` que seules les lignes visées changent ;
  - modifier le XML brut à côté pour le rendre invalide : le bandeau apparaît, puis disparaît après correction ;
  - ouvrir puis sauvegarder sans rien changer : aucun diff.
