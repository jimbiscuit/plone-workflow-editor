import { describe, expect, it } from "vitest";
import { applyEdits } from "../../src/core/edit/primitives";
import {
  declarationError,
  planWorkflowsOperation,
  typeIdError,
  workflowIdError,
  workflowsImpact,
  type WorkflowsOperation,
} from "../../src/core/edit/workflowsOperations";
import { buildWorkflowTool } from "../../src/core/model/workflows";
import { buildWorkflowsView } from "../../src/core/view/workflowsView";
import { parseXml } from "../../src/core/xml/tree";
import { find, findAll, fixtureVariants, lineNumber, load, withLines } from "./helpers";

const toolOf = (text: string) => buildWorkflowTool(parseXml(text));

const viewOf = (text: string) => {
  const document = parseXml(text);
  return buildWorkflowsView(document, buildWorkflowTool(document));
};

/** Applique des opérations l'une après l'autre, en tenant la mémoire des formes comme l'éditeur. */
function editor(initial: string) {
  const shapes = new Map<string, string>();
  const state = {
    text: initial,
    do(operation: WorkflowsOperation): string {
      const document = parseXml(state.text);
      const plan = planWorkflowsOperation(document, buildWorkflowTool(document), operation, shapes);
      state.text = applyEdits(state.text, plan.edits);
      if (plan.shape) {
        shapes.set(plan.shape.after, plan.shape.before);
      }
      return state.text;
    },
  };
  return state;
}

const run = (text: string, operation: WorkflowsOperation) => editor(text).do(operation);

const assign = (key: string, from: string | null, to: string | null) =>
  ({ type: "assignType", key, from, to }) as const;

describe("fichier réel : le diff de chaque action", () => {
  const document = load("real/workflows.xml");
  const { text } = document;
  /** Ligne du `<type>` ; son `<bound-workflow>` est à la suivante. */
  const lineOf = (id: string) => lineNumber(text, find(document.root, "type", ["type_id", id]).start);
  const closingBindings = lineNumber(text, find(document.root, "bindings").closeTag!.start);

  it.each([
    ["BuildLicence", "buildlicence_workflow", '     <bound-workflow workflow_id="ticket_workflow" />'],
    ["RoadDecree", "roaddecree_workflow", '     <bound-workflow workflow_id="ticket_workflow"/>'],
  ])("vers un autre workflow : une seule ligne modifiée (%s)", (id, from, line) => {
    expect(run(text, assign(id, from, "ticket_workflow"))).toBe(withLines(text, lineOf(id) + 1, 1, line));
  });

  it("vers « Sans workflow » : une ligne retirée", () => {
    expect(run(text, assign("Ticket", "ticket_workflow", null))).toBe(withLines(text, lineOf("Ticket") + 1, 1));
  });

  it("depuis « Sans workflow » : une ligne ajoutée", () => {
    // Un type resté sans workflow dans le fichier, sans mémoire de sa forme.
    const without = withLines(text, lineOf("Ticket") + 1, 1);
    expect(run(without, assign("Ticket", null, "cu2_workflow"))).toBe(
      withLines(text, lineOf("Ticket") + 1, 1, '     <bound-workflow workflow_id="cu2_workflow" />'),
    );
  });

  it("n'écrit rien sur le workflow d'origine", () => {
    expect(run(text, assign("Ticket", "ticket_workflow", "ticket_workflow"))).toBe(text);
  });

  it("déclare un workflow en une ligne, dans la section de code", () => {
    const last = find(document.root, "object", ["name", "cu2_workflow"]);
    const result = run(text, { type: "declareWorkflow", workflowId: "nouveau_workflow" });
    expect(result).toBe(
      withLines(text, lineNumber(text, last.start) + 1, 0, ' <object name="nouveau_workflow" meta_type="Workflow"/>'),
    );
    expect(result).toMatch(/nouveau_workflow[^\n]*\n<!-- ##\/code-section/);
  });

  it("ajoute un type après le dernier, puis le supprime sans trace", () => {
    const added = run(text, { type: "addType", typeId: "News Item", workflowId: "ticket_workflow" });
    expect(added).toBe(
      withLines(
        text,
        closingBindings,
        0,
        '  <type type_id="News Item">',
        '     <bound-workflow workflow_id="ticket_workflow" />',
        "  </type>",
      ),
    );
    expect(run(added, { type: "removeType", key: "News Item" })).toBe(text);
  });

  it("ajoute un type sans workflow", () => {
    expect(run(text, { type: "addType", typeId: "N", workflowId: null })).toBe(
      withLines(text, closingBindings, 0, '  <type type_id="N"/>'),
    );
  });

  it("crée <default> en tête de <bindings>, en change en une ligne, puis le retire", () => {
    const session = editor(text);
    const created = session.do({ type: "setDefault", from: null, to: "cu2_workflow" });
    const first = lineNumber(text, find(document.root, "bindings").start) + 1;
    const block = created.split("\n").slice(first - 1, first + 2);
    expect(block.map((line) => line.trim())).toEqual([
      "<default>",
      '<bound-workflow workflow_id="cu2_workflow" />',
      "</default>",
    ]);
    expect(created).toBe(withLines(text, first, 0, ...block));
    const changed = session.do({ type: "setDefault", from: "cu2_workflow", to: "ticket_workflow" });
    expect(changed).toBe(withLines(created, first + 1, 1, block[1]!.replace("cu2_workflow", "ticket_workflow")));
    expect(session.do({ type: "setDefault", from: "ticket_workflow", to: null })).toBe(text);
  });

  it("supprime un type et garde le commentaire qui le précède", () => {
    const result = run(text, { type: "removeType", key: "EnvClassTwo" });
    expect(result).toBe(withLines(text, lineOf("EnvClassTwo"), 3));
    expect(result).toContain("<!-- use same workflow");
  });

  it("décrit ce que la suppression retire", () => {
    const tool = buildWorkflowTool(document);
    expect(workflowsImpact(tool, { type: "removeType", key: "Ticket" })).toBe("Workflow : ticket_workflow.");
    expect(workflowsImpact(tool, assign("Ticket", "ticket_workflow", null))).toBeNull();
  });

  it.each<[string, WorkflowsOperation]>([
    ["un workflow qui n'est plus le bon", assign("Ticket", "cu2_workflow", "ticket_workflow")],
    ["un type qu'on croit sans workflow", assign("Ticket", null, "cu2_workflow")],
    ["un type disparu", assign("Inconnu", null, "cu2_workflow")],
    ["un <default> qu'on croit présent", { type: "setDefault", from: "a", to: null }],
  ])("refuse %s", (_, operation) => {
    expect(() => run(text, operation)).toThrow("Cet élément n'existe plus dans le XML.");
  });

  it("refuse de déclarer un workflow déjà déclaré", () => {
    expect(() => run(text, { type: "declareWorkflow", workflowId: "cu2_workflow" })).toThrow("est déjà déclaré");
  });
});

describe("cas particuliers", () => {
  const text = `<object name='portal_workflow'>
 <object name='a' meta_type='Workflow' />
 <bindings>
  <default remove="x"><bound-workflow workflow_id="a"/></default>
  <type type_id="Attribut" default_chain="true"/>
  <type type_id="Deux">
   <bound-workflow workflow_id="a"/>
   <bound-workflow workflow_id="b"/>
  </type>
  <type type_id="Commentaire">
   <!-- gardé -->
   <bound-workflow workflow_id="a"/>
  </type>
  <type type_id='Simple'>
   <bound-workflow workflow_id='a' />
  </type>
  <type type_id="Auto"/>
  <type type_id="Ligne"><bound-workflow workflow_id="a"/></type>
  <type type_id="Ouvert">
  </type>
 </bindings>
</object>
`;

  it.each<WorkflowsOperation>([
    { type: "setDefault", from: "a", to: "b" },
    { type: "setDefault", from: "a", to: null },
    assign("Attribut", null, "a"),
  ])("laisse en lecture seule ce qui porte des attributs : $type", (operation) => {
    expect(() => run(text, operation)).toThrow("se modifie dans le XML");
  });

  it("ne touche pas à un type qui a plusieurs workflows", () => {
    expect(() => run(text, assign("Deux", "a", "b"))).toThrow("a plusieurs workflows");
  });

  it("permet de supprimer un type à attributs", () => {
    expect(run(text, { type: "removeType", key: "Attribut" })).not.toContain('type_id="Attribut"');
  });

  it("n'efface pas un commentaire", () => {
    expect(() => run(text, { type: "removeType", key: "Commentaire" })).toThrow("contient un commentaire");
  });

  it.each(["Commentaire", "Simple", "Ligne"])("aller-retour sans diff par « Sans workflow » : %s", (key) => {
    const session = editor(text);
    session.do(assign(key, "a", null));
    expect(session.text).not.toBe(text);
    expect(session.do(assign(key, null, "a"))).toBe(text);
  });

  it.each(["Auto", "Ouvert"])("aller-retour sans diff depuis un type vide : %s", (key) => {
    const session = editor(text);
    session.do(assign(key, null, "a"));
    expect(session.text).not.toBe(text);
    expect(session.do(assign(key, "a", null))).toBe(text);
    // Et encore une fois.
    session.do(assign(key, null, "a"));
    expect(session.do(assign(key, "a", null))).toBe(text);
  });

  it("retrouve la forme après plusieurs détours", () => {
    const session = editor(text);
    session.do(assign("Simple", "a", null));
    session.do(assign("Simple", null, "b"));
    // La forme d'origine, avec ses apostrophes : seule la valeur diffère.
    expect(session.text).toBe(text.replace("workflow_id='a' />", "workflow_id='b' />"));
    session.do(assign("Simple", "b", "c"));
    session.do(assign("Simple", "c", null));
    expect(session.do(assign("Simple", null, "a"))).toBe(text);
  });

  it("ne se sert pas d'une mémoire périmée si le XML a été retouché", () => {
    const session = editor(text);
    session.do(assign("Simple", "a", null));
    session.text = session.text.replace("<type type_id='Simple'>", "<type type_id='Simple'><!-- retouche -->");
    session.do(assign("Simple", null, "a"));
    expect(session.text).toContain("<!-- retouche -->");
  });

  it("écrit un nouvel élément comme ses semblables", () => {
    const declared = run(text, { type: "declareWorkflow", workflowId: "n" });
    expect(declared).toContain(" <object name='n' meta_type='Workflow' />\n");
  });

  it("crée <bindings> dans une racine vide, en CRLF", () => {
    const empty = '<?xml version="1.0"?>\r\n<object name="portal_workflow">\r\n </object>\r\n';
    expect(run(empty, { type: "addType", typeId: "N", workflowId: "a" })).toBe(
      '<?xml version="1.0"?>\r\n<object name="portal_workflow">\r\n <bindings>\r\n  <type type_id="N">\r\n' +
        '   <bound-workflow workflow_id="a"/>\r\n  </type>\r\n </bindings>\r\n </object>\r\n',
    );
    const fallback = run(empty, { type: "setDefault", from: null, to: "a" });
    expect(viewOf(fallback).defaultChain?.workflows).toEqual(["a"]);
    const declared = run(empty, { type: "declareWorkflow", workflowId: "a" });
    expect(viewOf(declared).declared).toEqual(["a"]);
  });

  it("déclare avant <bindings> quand rien n'est déclaré", () => {
    const result = run("<object>\n <bindings/>\n</object>\n", { type: "declareWorkflow", workflowId: "a" });
    expect(result).toBe('<object>\n <object name="a" meta_type="Workflow"/>\n <bindings/>\n</object>\n');
  });

  it("échappe un identifiant de type", () => {
    const result = run("<object>\n <bindings/>\n</object>", { type: "addType", typeId: 'a"<&', workflowId: null });
    expect(viewOf(result).types[0]!.typeId).toBe('a"<&');
  });

  it("accepte un workflow que le fichier cite déjà, même inhabituel", () => {
    const odd = '<object>\n <object name="Mon Workflow" meta_type="Workflow"/>\n <bindings>\n  <type type_id="t"/>\n </bindings>\n</object>';
    expect(viewOf(run(odd, assign("t", null, "Mon Workflow"))).types[0]!.workflows).toEqual(["Mon Workflow"]);
    expect(() => run(odd, assign("t", null, "Un autre"))).toThrow("Identifiant");
  });

  it("vérifie les saisies", () => {
    const tool = toolOf(text);
    for (const refused of ["", " T2", "T2 ", "Simple", "a\nb"]) {
      expect(typeIdError(tool, refused), JSON.stringify(refused)).toBeDefined();
    }
    expect(typeIdError(tool, "News Item")).toBeUndefined();
    for (const refused of ["", "a b", "é", "a,b", "../a", ".", ".."]) {
      expect(workflowIdError(refused), refused).toBeDefined();
    }
    expect(workflowIdError("b.c-d_1")).toBeUndefined();
    expect(declarationError(tool, "a")).toBe("« a » est déjà déclaré.");
    expect(declarationError(tool, "b")).toBeUndefined();
  });
});

describe.each(fixtureVariants.filter(([name]) => name.includes("workflows.xml")))("balayage de %s", (_, read) => {
  const text = read();
  const view = viewOf(text);

  it("couvre les 32 types, qui ont chacun un seul workflow", () => {
    expect(view.types).toHaveLength(findAll(parseXml(text).root, "type").length);
    expect(view.types).toHaveLength(32);
    expect(view.types.every(({ workflows }) => workflows.length === 1)).toBe(true);
  });

  it("chaque type : vers un autre workflow puis retour", () => {
    for (const { key, workflows } of view.types) {
      const from = workflows[0]!;
      const to = from === "cu2_workflow" ? "ticket_workflow" : "cu2_workflow";
      const session = editor(text);
      const moved = session.do(assign(key, from, to));
      // Une seule ligne change, et seulement par la valeur.
      const changed = moved.split("\n").filter((line, at) => line !== text.split("\n")[at]);
      expect(changed, key).toHaveLength(1);
      expect(session.do(assign(key, to, from)), key).toBe(text);
    }
  });

  it("chaque type : vers « Sans workflow » puis retour, directement ou par un autre", () => {
    for (const { key, workflows } of view.types) {
      const from = workflows[0]!;
      const direct = editor(text);
      direct.do(assign(key, from, null));
      expect(direct.do(assign(key, null, from)), key).toBe(text);

      const detour = editor(text);
      detour.do(assign(key, from, null));
      detour.do(assign(key, null, "zz_workflow"));
      detour.do(assign(key, "zz_workflow", from));
      expect(detour.text, key).toBe(text);
      detour.do(assign(key, from, "zz_workflow"));
      detour.do(assign(key, "zz_workflow", null));
      expect(detour.do(assign(key, null, from)), key).toBe(text);
    }
  });

  it("garde les fins de ligne et le BOM", () => {
    const session = editor(text);
    session.do({ type: "declareWorkflow", workflowId: "zz" });
    const result = session.do({ type: "addType", typeId: "Nouveau", workflowId: "zz" });
    expect(result.startsWith("﻿")).toBe(text.startsWith("﻿"));
    expect(result.includes("\r\n")).toBe(text.includes("\r\n"));
    expect(/(?<!\r)\n/.test(result)).toBe(!text.includes("\r\n"));
  });
});
