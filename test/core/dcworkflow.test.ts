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

describe("real files", () => {
  it.each<[string, number, number, number]>([
    ["article127_workflow", 13, 17, 24],
    ["codt_uniquelicence_workflow", 18, 24, 31],
    ["envclassone_workflow", 16, 21, 27],
    ["ticket_workflow", 9, 10, 20],
  ])("%s: %i states, %i transitions, %i permissions", (name, states, transitions, permissions) => {
    const workflow = real(name);
    expect(workflow.states).toHaveLength(states);
    expect(workflow.transitions).toHaveLength(transitions);
    expect(workflow.permissions).toHaveLength(permissions);
    expect(workflow.variables).toHaveLength(5);
    expect(workflow.raw).toEqual([]);
  });

  it("article127: keeps the problems of the spec, and invalidate_completion", () => {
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

  it("envclassone: keeps both “abandoned” states and the broken references", () => {
    const found = anomalies(real("envclassone_workflow"));
    expect(found.duplicateStates).toEqual(["abandoned"]);
    expect(found.unknownStates).toEqual(["pre_analysis"]);
    expect(found.unknownTransitions).toEqual(["inacceptable -> complete"]);
  });

  it("ticket: keeps the maps of undeclared permissions", () => {
    expect(anomalies(real("ticket_workflow")).undeclaredPermissions).toHaveLength(13);
  });

  it("article127: reads the detail of a state, a transition and a variable", () => {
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
    "%s: each element of the file is attached to the model",
    (name) => {
      const document = load(`real/${name}/definition.xml`);
      const covered = new Set<Element>();
      const collect = (value: unknown, key?: string): void => {
        if (Array.isArray(value)) {
          value.forEach((item) => collect(item, key));
        } else if (value && typeof value === "object") {
          if (key === "source" || key === "descriptionSource" || key === "raw") {
            for (const element of walk(value as Element)) {
              // A `source` only covers itself, a `raw` all its content.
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
      // <default> is only the container of the value.
      expect([...new Set(missing.map(({ name }) => name))]).toEqual(["default"]);
    },
  );
});

describe("constructs absent from the real files", () => {
  const workflow = buildWorkflow(load("synthetic.xml"));

  it("reads the description from an element or an attribute", () => {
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

  it("reads the guard, the action and the default value", () => {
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

  it("keeps unmanaged sections and unknown elements read-only", () => {
    expect(workflow.raw.map(({ name }) => name)).toEqual(["worklist", "script", "élément-inconnu"]);
    expect(state(workflow, "draft").raw.map(({ name }) => name)).toEqual(["assignment"]);
  });

  it("does not lose the duplicates of a single element", () => {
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
    ["state without id", "<dc-workflow>\n<state/></dc-workflow>", 2],
    ["transition without id", '<dc-workflow>\n\n<transition transition_id=""/></dc-workflow>', 3],
    ["variable without id", "<dc-workflow><variable/></dc-workflow>", 1],
  ])("refuses: %s", (_, text, line) => {
    expect(() => buildWorkflow(parseXml(text))).toThrow(XmlError);
    expect(() => buildWorkflow(parseXml(text))).toThrow(expect.objectContaining({ line }));
  });
});
