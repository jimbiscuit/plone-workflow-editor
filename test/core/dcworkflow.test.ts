import { describe, expect, it } from "vitest";
import { buildWorkflow, type Workflow } from "../../src/core/model/dcworkflow";
import { XmlError } from "../../src/core/xml/errors";
import { type Element, parseXml, walk } from "../../src/core/xml/tree";
import { load } from "./helpers";

const real = (name: string) => buildWorkflow(load(`real/${name}/definition.xml`));

const state = (workflow: Workflow, id: string) => workflow.states.find((candidate) => candidate.id === id)!;

function anomalies(workflow: Workflow) {
  const states = new Set(workflow.states.map(({ id }) => id));
  const transitions = new Set(workflow.transitions.map(({ id }) => id));
  const declared = new Set(workflow.permissions.map(({ value }) => value));
  const used = new Set(workflow.states.flatMap((s) => s.exitTransitions.map((exit) => exit.transitionId)));
  const targets = new Set(workflow.transitions.map(({ newState }) => newState));
  return {
    unknownTransitions: workflow.states.flatMap((s) =>
      s.exitTransitions
        .filter((exit) => !transitions.has(exit.transitionId))
        .map((exit) => `${s.id} -> ${exit.transitionId}`),
    ),
    unknownStates: [...targets].filter((target) => target && !states.has(target)),
    undeclaredPermissions: workflow.states.flatMap((s) =>
      s.permissionMaps.filter((map) => !declared.has(map.name)).map((map) => `${s.id}: ${map.name}`),
    ),
    isolatedStates: workflow.states
      .filter((s) => s.exitTransitions.length === 0 && !targets.has(s.id))
      .map(({ id }) => id),
    orphanTransitions: [...transitions].filter((id) => !used.has(id)),
    duplicateRoles: workflow.states.flatMap((s) =>
      s.permissionMaps.flatMap((map) =>
        map.roles
          .filter(({ value }, at) => map.roles.findIndex((role) => role.value === value) !== at)
          .map(({ value }) => `${s.id}: ${map.name}: ${value}`),
      ),
    ),
    duplicateStates: workflow.states
      .filter(({ id }, at) => workflow.states.findIndex((s) => s.id === id) !== at)
      .map(({ id }) => id),
  };
}

describe("fichiers réels", () => {
  it.each<[string, number, number, number]>([
    ["article127_workflow", 13, 17, 24],
    ["codt_uniquelicence_workflow", 18, 24, 31],
    ["envclassone_workflow", 16, 21, 27],
    ["ticket_workflow", 9, 10, 20],
  ])("%s : %i états, %i transitions, %i permissions", (name, states, transitions, permissions) => {
    const workflow = real(name);
    expect(workflow.states).toHaveLength(states);
    expect(workflow.transitions).toHaveLength(transitions);
    expect(workflow.permissions).toHaveLength(permissions);
    expect(workflow.variables).toHaveLength(5);
    expect(workflow.raw).toEqual([]);
  });

  it("article127 : conserve les anomalies de la spec, et invalidate_completion", () => {
    expect(anomalies(real("article127_workflow"))).toEqual({
      unknownTransitions: ["complete -> invalidate_completion", "report_written -> validate_report_2"],
      unknownStates: [],
      undeclaredPermissions: ["abandoned: urban: Add CODT_CODT_Inquiry"],
      isolatedStates: ["frozen_suspension"],
      orphanTransitions: ["propose_complete"],
      duplicateRoles: ["abandoned: View: Reader"],
      duplicateStates: [],
    });
  });

  it("envclassone : garde les deux états « abandoned » et les références cassées", () => {
    const found = anomalies(real("envclassone_workflow"));
    expect(found.duplicateStates).toEqual(["abandoned"]);
    expect(found.unknownStates).toEqual(["pre_analysis"]);
    expect(found.unknownTransitions).toEqual(["inacceptable -> complete"]);
  });

  it("ticket : garde les maps de permissions non déclarées", () => {
    expect(anomalies(real("ticket_workflow")).undeclaredPermissions).toHaveLength(13);
  });

  it("article127 : lit le détail d'un état, d'une transition et d'une variable", () => {
    const workflow = real("article127_workflow");
    expect(workflow).toMatchObject({
      id: "article127_workflow",
      stateVariable: "review_state",
      initialState: "deposit",
      managerBypass: false,
    });
    expect(state(workflow, "obsolete").exitTransitions.map((exit) => exit.transitionId)).toEqual(["resume"]);
    expect(
      workflow.transitions.flatMap((transition) => transition.guard?.expression?.value ?? []),
    ).toEqual(["python: 'FD' not in here.getProcedureChoice()"]);
    expect(workflow.variables[0]).toMatchObject({
      id: "action",
      forCatalog: false,
      forStatus: true,
      default: { kind: "expression", text: "transition/getId|nothing" },
      guard: { permissions: [] },
    });
  });

  it.each(["article127_workflow", "codt_uniquelicence_workflow", "envclassone_workflow", "ticket_workflow"])(
    "%s : chaque élément du fichier est rattaché au modèle",
    (name) => {
      const document = load(`real/${name}/definition.xml`);
      const covered = new Set<Element>();
      const collect = (value: unknown, key?: string): void => {
        if (Array.isArray(value)) {
          value.forEach((item) => collect(item, key));
        } else if (value && typeof value === "object") {
          if (key === "source" || key === "descriptionSource" || key === "raw") {
            for (const element of walk(value as Element)) {
              // Un `source` ne couvre que lui-même, un `raw` tout son contenu.
              covered.add(element);
              if (key !== "raw") {
                break;
              }
            }
          } else {
            Object.entries(value).forEach(([childKey, child]) => collect(child, childKey));
          }
        }
      };
      collect(buildWorkflow(document));
      const missing = [...walk(document.root)].filter((element) => !covered.has(element));
      // <default> est seulement le conteneur de la valeur.
      expect([...new Set(missing.map(({ name }) => name))]).toEqual(["default"]);
    },
  );
});

describe("constructions absentes des fichiers réels", () => {
  const workflow = buildWorkflow(load("synthetic.xml"));

  it("lit la description dans un élément ou un attribut", () => {
    expect(workflow.description).toBe("Workflow de test");
    expect(state(workflow, "draft")).toMatchObject({
      title: "L'ébauche",
      description: "Première ligne\n   Seconde <ligne> é!",
    });
    const both = buildWorkflow(
      parseXml('<dc-workflow description="a"><description>b</description></dc-workflow>'),
    );
    expect(both.description).toBe("a");
    expect(both.raw.map(({ name }) => name)).toEqual(["description"]);
  });

  it("lit le guard, l'action et la valeur par défaut", () => {
    expect(workflow.title).toBe("Synthèse & cas limites");
    expect(workflow.managerBypass).toBe(true);
    const [publish, retract] = workflow.transitions;
    expect(publish!.action).toMatchObject({ url: "%(content_url)s/publish?a=1&b=2", text: "Publier" });
    expect(publish!.guard).toMatchObject({
      roles: [{ value: "Manager" }],
      groups: [{ value: "editors" }],
      expression: { value: "python: here.x < 2 and here.y > 0" },
    });
    expect(retract).toMatchObject({ title: "", trigger: "AUTOMATIC", action: null, guard: { roles: [] } });
    expect(workflow.variables[0]!.default).toMatchObject({ kind: "value", text: "none" });
  });

  it("garde en lecture seule les sections non gérées et les éléments inconnus", () => {
    expect(workflow.raw.map(({ name }) => name)).toEqual(["worklist", "script", "élément-inconnu"]);
    expect(state(workflow, "draft").raw.map(({ name }) => name)).toEqual(["assignment"]);
  });

  it("ne perd pas les doublons d'un élément unique", () => {
    const odd = buildWorkflow(
      parseXml(
        '<dc-workflow><transition transition_id="t"><guard/><guard/></transition>' +
          '<variable variable_id="v"><default><other/></default></variable></dc-workflow>',
      ),
    );
    expect(odd.transitions[0]!.raw.map(({ name }) => name)).toEqual(["guard"]);
    expect(odd.variables[0]!.default).toBeNull();
    expect(odd.variables[0]!.raw.map(({ name }) => name)).toEqual(["default"]);
  });

  it.each<[string, string, number]>([
    ["autre racine", "<object/>", 1],
    ["état sans identifiant", "<dc-workflow>\n<state/></dc-workflow>", 2],
    ["transition sans identifiant", '<dc-workflow>\n\n<transition transition_id=""/></dc-workflow>', 3],
    ["variable sans identifiant", "<dc-workflow><variable/></dc-workflow>", 1],
  ])("refuse : %s", (_, text, line) => {
    expect(() => buildWorkflow(parseXml(text))).toThrow(XmlError);
    expect(() => buildWorkflow(parseXml(text))).toThrow(expect.objectContaining({ line }));
  });
});
