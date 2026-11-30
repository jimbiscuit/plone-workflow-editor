import { describe, expect, it } from "vitest";
import {
  idError,
  impact,
  listChanges,
  type Operation,
  planOperation,
} from "../../src/core/edit/operations";
import { applyEdits, coalesce, diffEdit } from "../../src/core/edit/primitives";
import { buildWorkflow } from "../../src/core/model/dcworkflow";
import { buildView, listExits, stateKeys, transitionKeys, variableKeys } from "../../src/core/view/workflowView";
import { parseXml } from "../../src/core/xml/tree";
import { find, findAll, fixtureVariants, lineNumber, readFixture, snapshot, withLines } from "./helpers";

const modelOf = (text: string) => buildWorkflow(parseXml(text));

function plan(text: string, operation: Operation) {
  const document = parseXml(text);
  return planOperation(document, buildWorkflow(document), operation);
}

const run = (text: string, ...operations: Operation[]): string =>
  operations.reduce((current, operation) => applyEdits(current, plan(current, operation).edits), text);

const article = readFixture("real/article127_workflow/definition.xml");
const ticket = readFixture("real/ticket_workflow/definition.xml");
const envclassone = readFixture("real/envclassone_workflow/definition.xml");
const synthetic = readFixture("synthetic.xml");

/** Ligne (à partir de 1) de la `n`-ième occurrence de `needle`, à partir de `after`. */
function lineOf(text: string, needle: string, after = ""): number {
  const from = after === "" ? 0 : text.indexOf(after);
  const at = text.indexOf(needle, from);
  if (from === -1 || at === -1) {
    throw new Error(`« ${needle} » introuvable`);
  }
  return lineNumber(text, at);
}

const lineAt = (text: string, line: number): string => text.split(/\r?\n/)[line - 1]!;

/** Vérifie que seule la ligne qui contient `needle` change, par un remplacement de texte. */
function expectLine(text: string, result: string, after: string, needle: string, replacement: string): void {
  const line = lineOf(text, needle, after);
  expect(result).toBe(withLines(text, line, 1, lineAt(text, line).replace(needle, replacement)));
}

describe("diffEdit et coalesce", () => {
  it.each<[string, string]>([
    ["abc", "abXc"],
    ["a\r\nb", "a\r\n c\r\nb"],
    ["a\r\n", "a\n"],
    ["a\n", "a\r\n"],
    ["x\u{1F600}y", "x\u{1F601}y"],
    ["aaaa", "aa"],
    ["", "a"],
  ])("diffEdit(%j, %j) redonne le texte sans couper de paire", (before, after) => {
    const edits = diffEdit(before, after);
    expect(applyEdits(before, edits)).toBe(after);
    for (const { start, end } of edits) {
      for (const at of [start, end]) {
        expect(before.slice(at - 1, at + 1)).not.toBe("\r\n");
        expect(before.charCodeAt(at) >= 0xdc00 && before.charCodeAt(at) <= 0xdfff).toBe(false);
      }
    }
  });

  it("diffEdit ne renvoie rien si rien ne change", () => {
    expect(diffEdit("a", "a")).toEqual([]);
  });

  it("coalesce fusionne les modifications qui se touchent, dans l'ordre", () => {
    const edits = [
      { start: 4, end: 5, newText: "E" },
      { start: 1, end: 2, newText: "B" },
      { start: 2, end: 2, newText: "x" },
      { start: 2, end: 3, newText: "C" },
    ];
    const merged = coalesce(edits);
    expect(merged).toEqual([
      { start: 1, end: 3, newText: "BxC" },
      { start: 4, end: 5, newText: "E" },
    ]);
    expect(applyEdits("abcde", merged)).toBe(applyEdits("abcde", edits));
  });
});

describe("listChanges", () => {
  /** Toutes les listes d'au plus trois valeurs parmi trois. */
  const lists = [0, 1, 2, 3].flatMap((length) =>
    Array.from({ length: 3 ** length }, (_, n) =>
      Array.from({ length }, (_, i) => "abc"[Math.floor(n / 3 ** i) % 3]!),
    ),
  );

  it("mène toujours à la liste voulue, sans toucher une liste identique", () => {
    for (const current of lists) {
      for (const wanted of lists) {
        const values = [...current];
        for (const change of listChanges(current, wanted)) {
          values.splice(change.index, change.kind === "insert" ? 0 : 1, ...("value" in change ? [change.value] : []));
        }
        expect(values).toEqual(wanted);
      }
      expect(listChanges(current, current)).toEqual([]);
    }
  });

  it("ne produit qu'un changement pour une valeur ajoutée, retirée ou remplacée", () => {
    expect(listChanges(["a", "b", "c"], ["a", "c"])).toEqual([{ kind: "remove", index: 1 }]);
    expect(listChanges(["a", "c"], ["a", "b", "c"])).toEqual([{ kind: "insert", index: 1, value: "b" }]);
    expect(listChanges(["a", "b", "c"], ["a", "x", "c"])).toEqual([{ kind: "replace", index: 1, value: "x" }]);
  });
});

describe("propriétés", () => {
  it("ne change rien quand les valeurs sont celles du fichier", () => {
    for (const text of [article, ticket, envclassone, synthetic]) {
      const document = parseXml(text);
      const view = buildView(document, buildWorkflow(document));
      const guard = (value: (typeof view.transitions)[number]["guard"]) =>
        value
          ? { ...value, expression: value.expression ?? "" }
          : { permissions: [], roles: [], groups: [], expression: "" };
      const operations: Operation[] = [
        {
          type: "setWorkflow",
          changes: {
            workflowId: view.id,
            title: view.title,
            description: view.description,
            stateVariable: view.stateVariable,
            initialState: view.initialState,
            managerBypass: view.managerBypass,
          },
        },
        ...view.states.map(({ key, title, description }): Operation => ({
          type: "setState",
          key,
          changes: { title, description },
        })),
        ...view.transitions.map((transition): Operation => ({
          type: "setTransition",
          key: transition.key,
          changes: {
            title: transition.title,
            description: transition.description,
            newState: transition.newState,
            trigger: transition.trigger,
            beforeScript: transition.beforeScript,
            afterScript: transition.afterScript,
            action: transition.action ?? { text: "", url: "", category: "", icon: "" },
            guard: guard(transition.guard),
          },
        })),
        ...view.variables.map((variable): Operation => ({
          type: "setVariable",
          key: variable.key,
          changes: {
            description: variable.description,
            forCatalog: variable.forCatalog,
            forStatus: variable.forStatus,
            updateAlways: variable.updateAlways,
            default: variable.default,
            guard: guard(variable.guard),
          },
        })),
      ];
      for (const operation of operations) {
        expect(plan(text, operation).edits, JSON.stringify(operation)).toEqual([]);
      }
    }
  });

  it("ne réécrit ni un booléen équivalent ni un attribut absent qui reste vide", () => {
    const text = '<dc-workflow manager_bypass="yes">\n <state state_id="a"/>\n</dc-workflow>\n';
    expect(plan(text, { type: "setWorkflow", changes: { managerBypass: true, title: "" } }).edits).toEqual([]);
    expect(plan(text, { type: "setState", key: "a", changes: { title: "", description: " " } }).edits).toEqual([]);
    expect(run(text, { type: "setWorkflow", changes: { managerBypass: false } })).toBe(
      text.replace('"yes"', '"False"'),
    );
  });

  it("ne change que la ligne visée, pour chaque attribut", () => {
    const result = run(article, { type: "setState", key: "obsolete", changes: { title: "Obsolète & co" } });
    expectLine(article, result, '<state state_id="obsolete"', 'title="obsolete"', 'title="Obsolète &amp; co"');

    const moved = run(article, {
      type: "setTransition",
      key: "abandon",
      changes: { newState: "obsolete" },
    });
    expectLine(article, moved, '<transition transition_id="abandon"', 'new_state="abandoned"', 'new_state="obsolete"');
  });

  it("écrit plusieurs champs, description comprise, en une fois", () => {
    const result = run(synthetic, {
      type: "setTransition",
      key: "publish",
      changes: { title: "Publier", trigger: "AUTOMATIC", description: "Rend visible", action: { text: "Go" } },
    });
    const after = modelOf(result).transitions[0]!;
    expect(after).toMatchObject({ title: "Publier", trigger: "AUTOMATIC", description: "Rend visible" });
    expect(after.action!.text).toBe("Go");
    expect(result).toContain('trigger="AUTOMATIC" before_script="" after_script="">\n  <description>Rend visible</description>\n');
  });

  it("met à jour la description là où elle est écrite", () => {
    const element = run(synthetic, { type: "setState", key: "draft", changes: { description: "Courte" } });
    expect(modelOf(element).states[0]!.description).toBe("Courte");
    expect(element).toContain("  <description>\n   Courte\n  </description>\n");

    const attribute = run(ticket, { type: "setWorkflow", changes: { description: "Tickets" } });
    expectLine(ticket, attribute, "<dc-workflow", 'description=""', 'description="Tickets"');
  });

  it("crée <description> en premier enfant quand elle n'existe nulle part", () => {
    const result = run(article, { type: "setState", key: "deposit", changes: { description: "a < b" } });
    const line = lineOf(article, '<state state_id="deposit"');
    expect(result).toBe(withLines(article, line + 1, 0, "  <description>a &lt; b</description>"));
  });

  it("crée une action avant le guard, dans la catégorie « workflow »", () => {
    const result = run(synthetic, { type: "setTransition", key: "retract", changes: { action: { text: "Retirer" } } });
    const line = lineOf(synthetic, "<guard/>");
    expect(result).toBe(withLines(synthetic, line, 0, '  <action url="" category="workflow" icon="">Retirer</action>'));
    expect(plan(synthetic, { type: "setTransition", key: "retract", changes: { action: { url: "" } } }).edits).toEqual([]);
  });

  it("refuse un workflow_id vide et une cible disparue", () => {
    expect(() => plan(ticket, { type: "setWorkflow", changes: { workflowId: "" } })).toThrow(/vide/);
    expect(() => plan(ticket, { type: "setState", key: "absent", changes: { title: "x" } })).toThrow(/n'existe plus/);
  });

  it("refuse un texte qui contient un commentaire", () => {
    const text = '<dc-workflow>\n <transition transition_id="t">\n  <action>a<!--c--></action>\n </transition>\n</dc-workflow>\n';
    expect(() => plan(text, { type: "setTransition", key: "t", changes: { action: { text: "b" } } })).toThrow(
      /commentaire/,
    );
  });
});

describe("guard", () => {
  const setGuard = (key: string, guard: object): Operation => ({ type: "setTransition", key, changes: { guard } });
  const emptyGuard = lineOf(article, "<guard>", '<transition transition_id="abandon"');

  it("remplit un guard vide, puis le vide à l'identique", () => {
    const filled = run(article, setGuard("abandon", { roles: ["Manager"] }));
    expect(filled).toBe(withLines(article, emptyGuard + 1, 0, "   <guard-role>Manager</guard-role>"));
    expect(run(filled, setGuard("abandon", { roles: [] }))).toBe(article);
  });

  it("respecte l'ordre permission, role, group, expression", () => {
    const result = run(
      article,
      setGuard("abandon", { expression: "python: x < 1", groups: ["g"], permissions: ["View"], roles: ["R"] }),
    );
    expect(result).toBe(
      withLines(
        article,
        emptyGuard + 1,
        0,
        "   <guard-permission>View</guard-permission>",
        "   <guard-role>R</guard-role>",
        "   <guard-group>g</guard-group>",
        "   <guard-expression>python: x &lt; 1</guard-expression>",
      ),
    );
  });

  it("ne touche que la valeur remplacée et la ligne ajoutée", () => {
    const line = lineOf(article, "<guard-permission>", '<transition transition_id="validate_report_1"');
    const result = run(
      article,
      setGuard("validate_report_1", { permissions: ["View"], roles: ["Manager"], expression: "" }),
    );
    expect(result).toBe(
      withLines(article, line, 2, "   <guard-permission>View</guard-permission>", "   <guard-role>Manager</guard-role>"),
    );
  });

  it("développe <guard/> et crée un guard absent après l'action", () => {
    const expanded = run(synthetic, setGuard("retract", { roles: ["Owner"] }));
    expect(expanded).toContain("  <guard>\n   <guard-role>Owner</guard-role>\n  </guard>\n </transition>");

    const text = '<dc-workflow>\n <transition transition_id="t">\n  <action>a</action>\n </transition>\n</dc-workflow>\n';
    expect(run(text, setGuard("t", { permissions: ["View"] }))).toBe(
      text.replace("</action>\n", "</action>\n  <guard>\n   <guard-permission>View</guard-permission>\n  </guard>\n"),
    );
    expect(plan(text, setGuard("t", { permissions: [" "], expression: "" })).edits).toEqual([]);
  });

  it("garde un bloc CDATA et le CRLF", () => {
    const text = synthetic.replace(/\r?\n/g, "\r\n");
    const result = run(text, setGuard("publish", { expression: "python: here.x > 3", roles: ["Manager", "Editor"] }));
    expect(result).toContain("<![CDATA[python: here.x > 3]]>");
    expect(result).toContain("<guard-role>Manager</guard-role>\r\n   <guard-role>Editor</guard-role>\r\n");
    expect(result.replace(/\r\n/g, "")).not.toContain("\n");
  });
});

describe("variables", () => {
  const set = (key: string, changes: object): Operation => ({ type: "setVariable", key, changes });
  const action = '<variable variable_id="action"';

  it("change un booléen et un guard", () => {
    const result = run(article, set("action", { forCatalog: true }));
    expectLine(article, result, action, 'for_catalog="False"', 'for_catalog="True"');
    const guarded = run(article, set("action", { guard: { roles: ["Manager"] } }));
    const line = lineOf(article, "<guard>", action);
    expect(guarded).toBe(withLines(article, line + 1, 0, "   <guard-role>Manager</guard-role>"));
  });

  it("change le texte ou la nature du default sans toucher aux lignes de blancs", () => {
    const line = lineOf(article, "<expression>", action);
    expect(lineAt(article, line - 1).trim()).toBe("");
    expect(run(article, set("action", { default: { text: "string:x" } }))).toBe(
      withLines(article, line, 1, "   <expression>string:x</expression>"),
    );
    const value = run(article, set("action", { default: { kind: "value", type: "string", text: "none" } }));
    expect(value).toBe(withLines(article, line, 1, '   <value type="string">none</value>'));
    expect(run(value, set("action", { default: { kind: "expression" } }))).toBe(
      withLines(article, line, 1, "   <expression>none</expression>"),
    );
  });

  it("retire puis recrée un default", () => {
    const removed = run(article, set("action", { default: null }));
    expect(modelOf(removed).variables[0]!.default).toBeNull();
    expect(findAll(find(parseXml(removed).root, "variable"), "default")).toEqual([]);
    const created = run(removed, set("action", { default: { kind: "expression", text: "a/b" } }));
    expect(modelOf(created).variables[0]!.default).toMatchObject({ kind: "expression", text: "a/b" });
    expect(created).toContain("</description>\n  <default>\n   <expression>a/b</expression>\n  </default>\n");
  });

  it("n'efface pas un commentaire du default", () => {
    const text =
      '<dc-workflow>\n <variable variable_id="v">\n  <default>\n   <!--c-->\n   <value>a<!--d--></value>\n  </default>\n </variable>\n</dc-workflow>\n';
    for (const fallback of [null, { kind: "expression" as const }]) {
      expect(() => plan(text, set("v", { default: fallback }))).toThrow(/commentaire/);
    }
  });

  it("remplit un default vide et refuse un contenu inconnu", () => {
    const wrap = (content: string) =>
      `<dc-workflow>\n <variable variable_id="v">\n  <default>${content}</default>\n </variable>\n</dc-workflow>\n`;
    const filled = run(wrap("\n  "), set("v", { default: { text: "1" } }));
    expect(modelOf(filled).variables[0]!.default).toMatchObject({ kind: "value", text: "1" });
    for (const content of ["<autre/>", "texte", "<!--c-->"]) {
      expect(() => plan(wrap(content), set("v", { default: { text: "1" } })), content).toThrow(/non géré/);
      const document = parseXml(wrap(content));
      expect(buildView(document, buildWorkflow(document)).variables[0]!.defaultEditable).toBe(false);
    }
    expect(() => plan(wrap("<value/><autre/>"), set("v", { default: null }))).toThrow(/autres éléments/);
  });
});

describe("créer et supprimer une variable", () => {
  const create = (id: string): Operation => ({ type: "createVariable", id });
  const remove = (key: string): Operation => ({ type: "deleteVariable", key });
  const added = [
    ' <variable variable_id="motif" for_catalog="False" for_status="True" update_always="True">',
    "  <description></description>",
    "  <default>",
    "  </default>",
    "  <guard>",
    "  </guard>",
    " </variable>",
  ];

  it.each([
    ["LF", ticket],
    ["CRLF", ticket.replace(/\n/g, "\r\n")],
  ])("l'écrit après la dernière, sur le modèle des exports (%s)", (_, text) => {
    const result = plan(text, create("motif"));
    const line = lineOf(text, "</dc-workflow>");
    expect(applyEdits(text, result.edits)).toBe(withLines(text, line, 0, ...added));
    expect(result.select).toEqual({ kind: "workflow" });
    expect(result.showVariable).toBe("motif");
  });

  it("crée la première variable d'un workflow", () => {
    const text = '<dc-workflow>\n <permission>View</permission>\n <worklist worklist_id="w"/>\n</dc-workflow>\n';
    const after = run(text, create("motif"));
    expect(after).toBe(text.replace("</dc-workflow>", `${added.join("\n")}\n</dc-workflow>`));
  });

  it("se complète ensuite comme une autre", () => {
    const after = run(
      ticket,
      create("motif"),
      { type: "setVariable", key: "motif", changes: { description: "Le motif" } },
      { type: "setVariable", key: "motif", changes: { default: { kind: "expression", text: "string:x" } } },
      { type: "setVariable", key: "motif", changes: { guard: { roles: ["Manager"] } } },
    );
    expect(after).toContain(
      [
        added[0],
        "  <description>Le motif</description>",
        "  <default>",
        "   <expression>string:x</expression>",
        "  </default>",
        "  <guard>",
        // Ce fichier indente de deux espaces les enfants d'un guard.
        "    <guard-role>Manager</guard-role>",
        "  </guard>",
        " </variable>",
      ].join("\n"),
    );
    const view = buildView(parseXml(after), modelOf(after));
    expect(view.variables.at(-1)).toMatchObject({ id: "motif", defaultEditable: true });
  });

  it("ne montre pas son default vide comme un élément non géré", () => {
    const after = run(ticket, create("motif"));
    const view = buildView(parseXml(after), modelOf(after));
    expect(view.variables.at(-1)).toMatchObject({ default: null, defaultEditable: true, raw: [] });
  });

  it("refuse un identifiant impropre, pris ou égal à state_variable", () => {
    const workflow = modelOf(ticket);
    expect(idError(workflow, "variable", "motif")).toBeUndefined();
    expect(idError(workflow, "variable", "a b")).toMatch(/Identifiant/);
    expect(idError(workflow, "variable", "actor")).toBe("Une variable « actor » existe déjà.");
    expect(idError(workflow, "variable", "review_state")).toMatch(/state_variable/);
    // Un état ou une transition peut porter le nom d'une variable.
    expect(idError(workflow, "state", "actor")).toBeUndefined();
    for (const id of ["", "actor", "review_state"]) {
      expect(() => plan(ticket, create(id)), id).toThrow();
    }
  });

  it("ne retire que la <variable>", () => {
    const first = lineOf(ticket, '<variable variable_id="actor"');
    const next = lineOf(ticket, '<variable variable_id="comments"');
    expect(run(ticket, remove("actor"))).toBe(withLines(ticket, first, next - first));
    // La worklist qui la filtre n'est pas touchée.
    expect(run(synthetic, remove("action"))).toContain('<match name="review_state" values="pending"/>');
    expect(() => plan(ticket, remove("absente"))).toThrow(/n'existe plus/);
  });

  it("annonce ce que la suppression laisse derrière elle", () => {
    const text = [
      '<dc-workflow state_variable="review_state">',
      ' <worklist worklist_id="a"><match name="motif" values="x"/></worklist>',
      ' <worklist worklist_id="b"><match name="review_state" values="x"/></worklist>',
      ' <worklist worklist_id="c"><match name="motif" values="y"/><match name="motif" values="z"/></worklist>',
      ' <variable variable_id="motif"/>',
      ' <variable variable_id="actor"/>',
      "</dc-workflow>",
    ].join("\n");
    const detail = (key: string, source = text) => impact(modelOf(source), remove(key))!;
    const unchecked = "Les expressions et les scripts ne sont pas vérifiés.";
    expect(detail("motif")).toBe(
      `Worklists qui filtrent sur elle (<match>), laissées telles quelles : a, c.\n${unchecked}`,
    );
    expect(detail("actor")).toBe(`C'est une variable standard, qui tient l'historique.\n${unchecked}`);
    const twice = text.replace("</dc-workflow>", ' <variable variable_id="motif"/>\n</dc-workflow>');
    for (const key of ["motif", "motif#2"]) {
      expect(detail(key, twice)).toBe(
        `Une autre variable porte le même identifiant : seule celle-ci sera retirée.\n${unchecked}`,
      );
    }
  });
});

describe("états", () => {
  it("crée un état vide après le dernier", () => {
    const result = plan(article, { type: "createState", id: "nouveau" });
    const line = lineOf(article, "<transition ");
    expect(applyEdits(article, result.edits)).toBe(
      withLines(article, line, 0, ' <state state_id="nouveau" title="nouveau">', " </state>"),
    );
    expect(result.select).toEqual({ kind: "state", key: "nouveau" });
  });

  it("place le premier état avant les transitions", () => {
    const text = '<dc-workflow>\n <permission>View</permission>\n <transition transition_id="t"/>\n</dc-workflow>\n';
    expect(run(text, { type: "createState", id: "a" })).toBe(
      text.replace(" <transition", ' <state state_id="a" title="a">\n </state>\n <transition'),
    );
  });

  it("duplique un état à l'indentation irrégulière, copie à l'identique sauf l'id", () => {
    const result = plan(article, { type: "duplicateState", key: "obsolete", id: "copie" });
    const after = applyEdits(article, result.edits);
    const first = lineOf(article, '<state state_id="obsolete"');
    const next = lineOf(article, "<transition ");
    const copied = article
      .split("\n")
      .slice(first - 1, next - 1)
      .map((line, index) => (index === 0 ? line.replaceAll('"obsolete"', '"copie"') : line));
    expect(after).toBe(withLines(article, next, 0, ...copied));
    expect(result.select).toEqual({ kind: "state", key: "copie" });
  });

  it("garde le title d'un doublon s'il diffère de l'id", () => {
    const result = run(synthetic, { type: "duplicateState", key: "published", id: "copie" });
    expect(result).toContain(' <state state_id="copie" title="Publié"></state>\n');
  });

  it("refuse un identifiant invalide ou déjà pris", () => {
    const workflow = modelOf(article);
    expect(idError(workflow, "state", "a b")).toMatch(/lettres/);
    expect(idError(workflow, "state", "")).toMatch(/lettres/);
    expect(idError(workflow, "state", "accepted")).toMatch(/existe déjà/);
    expect(idError(workflow, "transition", "abandon")).toMatch(/existe déjà/);
    expect(idError(workflow, "transition", "accepted")).toBeUndefined();
    expect(idError(workflow, "state", "accepted", "accepted")).toBeUndefined();
    expect(() => plan(article, { type: "createState", id: "accepted" })).toThrow(/existe déjà/);
  });

  it("supprime le seul <state> et conserve les références", () => {
    const result = run(article, { type: "deleteState", key: "accepted" });
    const before = parseXml(article).root;
    const removed = find(before, "state", ["state_id", "accepted"]);
    expect(result.length).toBeLessThan(article.length);
    expect(result).toBe(
      article.slice(0, article.lastIndexOf("\n", removed.start) + 1) + article.slice(removed.end + 1),
    );
    expect(result).toContain('new_state="accepted"');
  });

  it("demande confirmation si l'état est ciblé ou initial", () => {
    const workflow = modelOf(article);
    expect(impact(workflow, { type: "deleteState", key: "accepted" })).toMatch(/accept_licence/);
    expect(impact(workflow, { type: "deleteState", key: workflow.initialState })).toMatch(/état initial/);
    const created = modelOf(run(article, { type: "createState", id: "nouveau" }));
    expect(impact(created, { type: "deleteState", key: "nouveau" })).toBeNull();
    const duplicated = modelOf(envclassone);
    expect(impact(duplicated, { type: "deleteState", key: "abandoned" })).toMatch(/même identifiant/);
    expect(impact(duplicated, { type: "deleteState", key: "abandoned#2" })).toBeNull();
  });

  it("définit l'état initial", () => {
    const result = run(ticket, { type: "setInitialState", key: "ended" });
    expectLine(ticket, result, "<dc-workflow", 'initial_state="creation"', 'initial_state="ended"');
  });
});

describe("renommage", () => {
  it("met à jour toutes les références d'un état", () => {
    const result = plan(article, { type: "renameState", key: "complete", id: "complet" });
    const after = applyEdits(article, result.edits);
    expect(after).toBe(
      article
        .replace('state_id="complete"', 'state_id="complet"')
        .replaceAll('new_state="complete"', 'new_state="complet"')
        .replace('initial_state="complete"', 'initial_state="complet"'),
    );
    expect(result.nodeKeys).toEqual({ complet: "complete" });
    expect(result.select).toEqual({ kind: "state", key: "complet" });
  });

  it("renomme l'état initial", () => {
    const after = run(ticket, { type: "renameState", key: "creation", id: "debut" });
    expect(modelOf(after).initialState).toBe("debut");
  });

  it("met à jour les <match> de la variable d'état, et eux seuls", () => {
    const text = [
      '<dc-workflow state_variable="review_state">',
      ' <state state_id="a"/>',
      ' <worklist worklist_id="w">',
      '  <match name="review_state" values="a; ab;a"/>',
      '  <match name="portal_type" values="a"/>',
      " </worklist>",
      "</dc-workflow>",
      "",
    ].join("\n");
    expect(run(text, { type: "renameState", key: "a", id: "z" })).toBe(
      text.replace('state_id="a"', 'state_id="z"').replace('"a; ab;a"', '"z; ab;z"'),
    );
  });

  it("un doublon qui n'est pas le premier ne change que lui", () => {
    const result = plan(envclassone, { type: "renameState", key: "abandoned#2", id: "abandonne" });
    const after = applyEdits(envclassone, result.edits);
    const second = envclassone.indexOf('state_id="abandoned"', envclassone.indexOf('state_id="abandoned"') + 1);
    expect(after).toBe(
      envclassone.slice(0, second) + 'state_id="abandonne"' + envclassone.slice(second + 'state_id="abandoned"'.length),
    );
    expect(result.nodeKeys).toEqual({ abandonne: "abandoned#2" });
  });

  it("au renommage du premier doublon, les références le suivent et le second change de clé", () => {
    const result = plan(envclassone, { type: "renameState", key: "abandoned", id: "abandonne" });
    const after = applyEdits(envclassone, result.edits);
    expect(after).not.toContain('new_state="abandoned"');
    expect(after.match(/state_id="abandoned"/g)).toHaveLength(1);
    expect(result.nodeKeys).toEqual({ abandonne: "abandoned", abandoned: "abandoned#2" });
    expect(result.select).toEqual({ kind: "state", key: "abandonne" });
  });

  it("met à jour la transition et tous ses <exit-transition>", () => {
    const result = plan(article, { type: "renameTransition", key: "abandon", id: "abandonner" });
    expect(applyEdits(article, result.edits)).toBe(
      article.replaceAll('transition_id="abandon"', 'transition_id="abandonner"'),
    );
    expect(result.select).toEqual({ kind: "transition", key: "abandonner" });
  });

  it("signale les flèches qui changent de clé", () => {
    const text = [
      '<dc-workflow state_variable="review_state">',
      ' <state state_id="a">',
      '  <exit-transition transition_id="t"/>',
      '  <exit-transition transition_id="u"/>',
      '  <exit-transition transition_id="t"/>',
      " </state>",
      ' <state state_id="b">',
      '  <exit-transition transition_id="t"/>',
      " </state>",
      ' <transition transition_id="t" new_state="a"/>',
      ' <transition transition_id="u" new_state="b"/>',
      "</dc-workflow>",
      "",
    ].join("\n");
    // Les flèches qui arrivent sur l'état gardent leur clé.
    expect(plan(text, { type: "renameState", key: "a", id: "z" }).edgeKeys).toEqual({
      "z>t": "a>t",
      "z>u": "a>u",
      "z>t#2": "a>t#2",
    });
    expect(plan(text, { type: "renameTransition", key: "t", id: "v" }).edgeKeys).toEqual({
      "a>v": "a>t",
      "a>v#2": "a>t#2",
      "b>v": "b>t",
    });
    expect(plan(text, { type: "renameTransition", key: "t", id: "t" }).edgeKeys).toBeUndefined();
  });

  it("ne fait rien avec le même identifiant", () => {
    expect(plan(article, { type: "renameState", key: "accepted", id: "accepted" }).edits).toEqual([]);
    expect(plan(envclassone, { type: "renameState", key: "abandoned#2", id: "abandoned" }).edits).toEqual([]);
  });
});

describe("flèches et transitions", () => {
  it("supprimer une flèche retire une seule ligne et garde la transition", () => {
    const result = run(article, { type: "deleteExit", edge: "deposit>abandon" });
    const line = lineOf(article, '<exit-transition transition_id="abandon"/>', '<state state_id="deposit"');
    expect(result).toBe(withLines(article, line, 1));
  });

  it("supprimer une transition retire aussi ses flèches", () => {
    const result = run(article, { type: "deleteTransition", key: "abandon" });
    expect(result).not.toContain('transition_id="abandon"');
    const expected = snapshot(parseXml(article));
    expected.children = expected.children
      .filter((child) => !child.attrs.some(([n, v]) => n === "transition_id" && v === "abandon"))
      .map((child) => ({
        ...child,
        children: child.children.filter(
          (inner) => !inner.attrs.some(([n, v]) => n === "transition_id" && v === "abandon"),
        ),
      }));
    expect(snapshot(parseXml(result))).toEqual(expected);
    expect(impact(modelOf(article), { type: "deleteTransition", key: "abandon" })).toMatch(/deposit/);
    expect(impact(modelOf(article), { type: "deleteTransition", key: "propose_complete" })).toMatch(/Aucun état/);
  });

  it("une transition en double garde les flèches", () => {
    const text =
      '<dc-workflow>\n <state state_id="a">\n  <exit-transition transition_id="t"/>\n </state>\n <transition transition_id="t" new_state="a"/>\n <transition transition_id="t" new_state=""/>\n</dc-workflow>\n';
    expect(run(text, { type: "deleteTransition", key: "t" })).toBe(
      text.replace(' <transition transition_id="t" new_state="a"/>\n', ""),
    );
    expect(run(text, { type: "deleteTransition", key: "t#2" })).toBe(
      text.replace(' <transition transition_id="t" new_state=""/>\n', ""),
    );
    expect(() => plan(text, { type: "addExit", source: "a", transitionKey: "t#2" })).toThrow(/en double/);
  });

  it("ajoute un <exit-transition> après les autres", () => {
    const result = plan(article, { type: "addExit", source: "deposit", transitionKey: "resume" });
    const line = lineOf(article, "<permission-map", '<state state_id="deposit"');
    expect(applyEdits(article, result.edits)).toBe(
      withLines(article, line, 0, '  <exit-transition transition_id="resume"/>'),
    );
    expect(plan(article, { type: "addExit", source: "deposit", transitionKey: "abandon" }).edits).toEqual([]);
  });

  it("ajoute le premier <exit-transition> avant les permissions, après la description", () => {
    const text =
      '<dc-workflow>\n <state state_id="a">\n  <permission-map name="View" acquired="True"/>\n </state>\n <state state_id="b">\n  <description>d</description>\n </state>\n <transition transition_id="t" new_state="a"/>\n</dc-workflow>\n';
    const exit = '  <exit-transition transition_id="t"/>\n';
    const first = run(text, { type: "addExit", source: "a", transitionKey: "t" });
    expect(first).toBe(text.replace("  <permission-map", `${exit}  <permission-map`));
    expect(run(first, { type: "deleteExit", edge: "a>t" })).toBe(text);
    expect(run(text, { type: "addExit", source: "b", transitionKey: "t" })).toBe(
      text.replace("</description>\n", `</description>\n${exit}`),
    );
  });

  it("crée une transition sur le modèle du fichier", () => {
    const result = plan(ticket, { type: "createTransition", source: "ended", target: "creation", id: "recommencer" });
    const after = applyEdits(ticket, result.edits);
    expect(after).toContain(
      [
        ' <transition transition_id="recommencer" title="recommencer" new_state="creation" trigger="USER" before_script="" after_script="">',
        '  <action url="" category="workflow" icon="">recommencer</action>',
        "  <guard>",
        "  </guard>",
        " </transition>",
        ' <variable variable_id="action"',
      ].join("\n"),
    );
    expect(result.select).toEqual({ kind: "transition", key: "recommencer" });
    const view = buildView(parseXml(after), modelOf(after));
    expect(view.edges.find((edge) => edge.transitionId === "recommencer")).toMatchObject({
      source: "ended",
      target: "creation",
    });
  });

  it("refuse de viser le second de deux états homonymes", () => {
    expect(() =>
      plan(envclassone, { type: "createTransition", source: "abandoned", target: "abandoned#2", id: "x" }),
    ).toThrow(/en double/);
  });
});

describe.each(fixtureVariants.filter(([name]) => !name.includes("workflows.xml")))(
  "allers-retours sur %s",
  (_, read) => {
    const text = read();
    const workflow = modelOf(text);
    const states = stateKeys(workflow);
    const transitions = transitionKeys(workflow);
    const unique = (ids: string[]) => ids.filter((id) => ids.indexOf(id) === ids.lastIndexOf(id));

    it("créer puis supprimer une variable", () => {
      expect(
        run(text, { type: "createVariable", id: "zz_variable" }, { type: "deleteVariable", key: "zz_variable" }),
      ).toBe(text);
    });

    it("créer puis supprimer un état", () => {
      expect(run(text, { type: "createState", id: "zz_etat" }, { type: "deleteState", key: "zz_etat" })).toBe(text);
    });

    it("dupliquer chaque état puis supprimer la copie", () => {
      for (const key of states) {
        const copied = run(text, { type: "duplicateState", key, id: "zz_copie" });
        expect(run(copied, { type: "deleteState", key: "zz_copie" }), key).toBe(text);
      }
    });

    it("relier avec une nouvelle transition puis la supprimer", () => {
      for (const key of states.filter((state) => !state.includes("#"))) {
        const linked = run(text, { type: "createTransition", source: key, target: states[0]!, id: "zz_lien" });
        const restored = run(linked, { type: "deleteTransition", key: "zz_lien" });
        // Un état auto-fermant ou sur une ligne est développé : il ne se referme pas.
        const { source } = workflow.states[states.indexOf(key)]!;
        if (source.closeTag && text.slice(source.openTag.end, source.closeTag.start).includes("\n")) {
          expect(restored, key).toBe(text);
        } else {
          expect(modelOf(restored).states.map((s) => s.exitTransitions.length)).toEqual(
            workflow.states.map((s) => s.exitTransitions.length),
          );
        }
      }
    });

    it("renommer chaque état et chaque transition, puis revenir", () => {
      for (const id of unique(workflow.states.map((state) => state.id))) {
        const renamed = run(text, { type: "renameState", key: id, id: "zz_nom" });
        expect(run(renamed, { type: "renameState", key: "zz_nom", id }), id).toBe(text);
      }
      for (const id of unique(workflow.transitions.map((transition) => transition.id))) {
        const renamed = run(text, { type: "renameTransition", key: id, id: "zz_nom" });
        expect(run(renamed, { type: "renameTransition", key: "zz_nom", id }), id).toBe(text);
      }
    });

    it("ajouter puis retirer une valeur de chaque guard", () => {
      for (const [at, key] of transitions.entries()) {
        const { guard } = workflow.transitions[at]!;
        const roles = guard?.roles.map(({ value }) => value) ?? [];
        const added = run(text, { type: "setTransition", key, changes: { guard: { roles: [...roles, "ZzRole"] } } });
        expect(modelOf(added).transitions[at]!.guard!.roles.at(-1)!.value).toBe("ZzRole");
        const restored = run(added, { type: "setTransition", key, changes: { guard: { roles } } });
        const multiline = guard?.source.closeTag && text.slice(guard.source.start, guard.source.end).includes("\n");
        if (multiline) {
          expect(restored, key).toBe(text);
        }
      }
    });

    it("chaque suppression de flèche, d'état ou de transition se relit", () => {
      for (const { key } of listExits(workflow)) {
        expect(plan(text, { type: "deleteExit", edge: key }).edits).toHaveLength(1);
      }
      for (const key of states) {
        plan(text, { type: "deleteState", key });
      }
      for (const key of transitions) {
        plan(text, { type: "deleteTransition", key });
      }
      for (const key of variableKeys(workflow)) {
        plan(text, { type: "setVariable", key, changes: { description: "autre" } });
      }
    });
  },
);
