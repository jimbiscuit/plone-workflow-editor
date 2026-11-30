# Éditeur nodal de workflows Plone (extension VS Code)

Nov 27, 2026 · @Julien Chandelle

Synthèse de la session de brainstorming. Fichier d'exemple : `liege.urban/src/liege/urban/profiles/default/workflows/article127_workflow/definition.xml`.

## Concept en une phrase

Une extension VS Code qui affiche un `definition.xml` DCWorkflow sous forme de graphe de nœuds éditable, où chaque modification ne change que les lignes concernées du fichier.

## Décisions de Jim

- **Forme** : extension VS Code. **Public** : développeurs.
- **Visualisation et édition en nodal** : un état = un nœud ; ajouter un état = ajouter un nœud.
- **Couverture** : toutes les informations du fichier sont visibles et éditables.
- **Export** : la mise en page ne change pas ; seules les modifications apparaissent dans le diff.
- **Position des nœuds** : paramètre de l'extension, au choix :
  - A. disposition automatique à chaque ouverture ;
  - B. fichier de layout à côté du XML, sans sous-réglage de versionnement ;
  - C. stockage local de VS Code.
- **Création d'un état** : dupliquer un nœud existant ou créer un nœud vide.
- **Copier-coller de permissions entre nœuds**, sur trois niveaux :
  1. état complet (toutes les permission-maps) ;
  2. une permission, collable sur plusieurs états à la fois ;
  3. un rôle (ajouter ou retirer un rôle partout où la source l'a).
- **Vue matrice** états × permissions (rôles dans chaque case), en complément du copier-coller.
- **Permissions gérées** (liste `<permission>` en tête du fichier) : quand on en ajoute ou en retire une, l'extension propose toujours de créer ou supprimer les permission-maps correspondantes, et le dev valide.
- **Validation intégrée** : onglet *Problèmes* de VS Code, soulignement dans le XML, alerte sur les nœuds.
- **Renommage** d'un état ou d'une transition : toutes les occurrences dans le XML sont mises à jour. Les fichiers `.py` sont hors périmètre ; c'est la responsabilité du dev.
- **workflows.xml** : l'extension gère aussi ce fichier (associations entre types de contenu et workflows) ; un clic sur un workflow l'ouvre dans l'éditeur nodal.

## Pistes techniques proposées (par Claude, non encore validées)

- **API VS Code `CustomTextEditorProvider`** ([doc Microsoft](https://code.visualstudio.com/api/extension-guides/custom-editors)) : le texte du fichier reste la seule source de vérité. Chaque action dans le graphe devient un `WorkspaceEdit` ciblé, ce qui donne gratuitement l'annuler/rétablir, l'indicateur « non sauvegardé », le diff git et l'ouverture du XML brut à côté.
- **Webview React + React Flow (xyflow)** pour le graphe ; ELK ou dagre pour la disposition automatique (mode A).
- **Parseur sans perte** : pour chaque nœud XML, garder les positions de début et de fin dans le texte, l'indentation de sa ligne et la forme de fermeture. Pas de re-sérialisation : uniquement des patchs textuels.
- **Choix du parseur** : comparer `@xml-tools/parser` (SAP, arbre avec positions) à un tokenizer maison ; la forme de DCWorkflow est assez régulière pour qu'un tokenizer maison soit réaliste.

## Modèle d'interaction

### Graphe

- **Nœud = état.** Badge pour l'état initial. Clic droit : dupliquer, définir comme état initial, copier/coller les permissions (3 niveaux), supprimer.
- **Flèche = couple (état source, transition).** En DCWorkflow, une transition n'a pas d'origine : seule sa destination (`new_state`) est définie, et ce sont les états qui la référencent via `<exit-transition>`. Une transition partagée comme `abandon` produit donc plusieurs flèches.
- **Supprimer une flèche** retire l'`<exit-transition>` de l'état source ; la `<transition>` est conservée.
- **Tirer une flèche de A vers B** : réutiliser une transition qui mène déjà à B, ou en créer une nouvelle.
- **Transitions orphelines** (sans état source, par exemple `propose_complete`) : affichées dans une liste latérale.

### Panneaux

- **Transition** : `title`, `trigger` (USER/AUTOMATIC), `before_script`/`after_script`, `<action>` (url, catégorie, icône), guard complet (`guard-permission`, `guard-role`, `guard-group`, `guard-expression`). Icône sur la flèche quand le guard contient une expression.
- **État** : permission-maps (rôles, `acquired`), transitions de sortie.
- **Workflow** : `workflow_id`, `title`, `description`, `state_variable`, `initial_state`, `manager_bypass`, liste des permissions gérées, `<variable>`. Les sections non gérées (`<worklist>`, `<script>`) ne doivent jamais être perdues ; au minimum, elles sont affichées en lecture seule.

### Vue matrice

États en colonnes, permissions en lignes, rôles dans chaque case. Elle sert à repérer les incohérences et à éditer en série (sélection rectangulaire, comme dans un tableur).

## Contraintes de préservation du format

Observées dans `article127_workflow` :

- l'état `obsolete` est indenté sur 4 espaces, les autres sur 3 ;
- les blocs `<default>` des variables contiennent des lignes avec seulement des espaces ;
- les éléments vides ont des formes variables (`<guard>` suivi de `</guard>` sur la ligne suivante, permission-map vide avec `acquired="True"`).

Règles qui en découlent :

- toute insertion ou tout collage reprend l'indentation de l'élément cible ou de ses voisins ;
- coller des permissions identiques à celles de la cible ne produit aucun diff ;
- ouvrir puis sauvegarder sans rien modifier donne un fichier identique à l'octet près.

## Règles de validation

Anomalies relevées dans le fichier d'exemple, à couvrir en priorité :

- **Transition inexistante** : `validate_report_2` est référencée comme sortie de `report_written`, mais aucune transition ne porte ce nom.
- **Permission non déclarée ou mal orthographiée** : `urban: Add CODT_CODT_Inquiry` dans `abandoned` (la permission déclarée est `urban: Add CODT_Inquiry`, qui n'a donc pas de map dans cet état).
- **État isolé** : `frozen_suspension` n'a aucune transition entrante ni sortante.
- **Transition orpheline** : `propose_complete` n'est utilisée par aucun état.
- **Rôle en double** : `Reader` deux fois dans `View` pour `abandoned`.

Règles générales proposées : `new_state` et `initial_state` pointent vers des états existants ; chaque permission gérée a une map dans chaque état ; aucune map ne porte sur une permission non déclarée.

## Points faibles identifiés et parades

- **Parseur sans perte** : principal risque technique du projet. Parade : test d'acceptation aller-retour (ouvrir puis sauvegarder, comparer à l'octet près) sur tous les workflows de liege.urban et de Products.urban.
- **Édition simultanée du graphe et du XML brut** : si le XML devient temporairement invalide, le graphe garde le dernier état valide, affiche un bandeau « XML invalide ligne X », puis se resynchronise.
- **Renommage** : mise à jour de toutes les références dans le XML (`new_state`, `<exit-transition>`, `initial_state`) en une seule modification annulable.
- **Permissions gérées incohérentes** : évitées par la proposition systématique validée par le dev.

## Questions ouvertes

- **Vue matrice** : détails de l'édition en série (sélection rectangulaire, collage, raccourcis).
- **Parseur** : `@xml-tools/parser` ou tokenizer maison.
- **Validation** : sévérité par règle (erreur ou avertissement) et possibilité d'en désactiver certaines ?

## Prochaines étapes (proposées)

1. Prototyper le parseur sans perte et le test aller-retour sur les workflows existants.
2. Créer le squelette d'extension (`CustomTextEditorProvider`) avec une webview React Flow en lecture seule.
3. Ajouter l'édition : propriétés des états et des transitions, puis création, duplication et suppression de nœuds et de flèches.
4. Ajouter le copier-coller de permissions, la vue matrice et la validation.
