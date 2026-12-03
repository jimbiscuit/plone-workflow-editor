import { XmlError } from "../xml/errors";
import { attributeValue, type Element, textContent, type XmlDocument } from "../xml/tree";

// Lists keep the order and duplicates of the file; broken references are kept.
// Validation is the job of `validate/`.
// A missing value is "": `source` tells whether it is written.

export interface TextValue {
  value: string;
  source: Element;
}

export interface Guard {
  permissions: TextValue[];
  roles: TextValue[];
  groups: TextValue[];
  expression: TextValue | null;
  raw: Element[];
  source: Element;
}

export interface PermissionMap {
  name: string;
  acquired: boolean;
  roles: TextValue[];
  raw: Element[];
  source: Element;
}

export interface ExitTransition {
  transitionId: string;
  source: Element;
}

export interface State {
  id: string;
  title: string;
  description: string;
  /** The `<description>` element read, or `null` if the value comes from an attribute or is missing. */
  descriptionSource: Element | null;
  exitTransitions: ExitTransition[];
  permissionMaps: PermissionMap[];
  raw: Element[];
  source: Element;
}

export interface Action {
  text: string;
  url: string;
  category: string;
  icon: string;
  source: Element;
}

export interface Transition {
  id: string;
  title: string;
  description: string;
  /** The `<description>` element read, or `null` if the value comes from an attribute or is missing. */
  descriptionSource: Element | null;
  newState: string;
  trigger: string;
  beforeScript: string;
  afterScript: string;
  action: Action | null;
  guard: Guard | null;
  raw: Element[];
  source: Element;
}

export interface VariableDefault {
  kind: "value" | "expression";
  text: string;
  source: Element;
}

export interface Variable {
  id: string;
  description: string;
  /** The `<description>` element read, or `null` if the value comes from an attribute or is missing. */
  descriptionSource: Element | null;
  forCatalog: boolean;
  forStatus: boolean;
  updateAlways: boolean;
  default: VariableDefault | null;
  guard: Guard | null;
  raw: Element[];
  source: Element;
}

export interface Workflow {
  id: string;
  title: string;
  description: string;
  /** The `<description>` element read, or `null` if the value comes from an attribute or is missing. */
  descriptionSource: Element | null;
  stateVariable: string;
  initialState: string;
  managerBypass: boolean;
  permissions: TextValue[];
  states: State[];
  transitions: Transition[];
  variables: Variable[];
  /** `<worklist>`, `<script>` and unknown elements, read-only. */
  raw: Element[];
  source: Element;
}

export function buildWorkflow(document: XmlDocument): Workflow {
  const source = document.root;
  if (source.name !== "dc-workflow") {
    throw new XmlError(
      document.text,
      source.start,
      `The root element is <${source.name}>, expected <dc-workflow>.`,
    );
  }
  return new Builder(document).workflow(source);
}

/**
 * Dispatches the children of an element. Whatever is not claimed ends up in `raw`,
 * so that nothing disappears from the model.
 */
export class Children {
  private readonly remaining: Set<Element>;

  constructor(private readonly element: Element) {
    this.remaining = new Set(element.children);
  }

  all(name: string): Element[] {
    const found = this.element.children.filter((child) => child.name === name);
    found.forEach((child) => this.remaining.delete(child));
    return found;
  }

  /** Only the first one: a possible duplicate stays in `raw`. */
  first(name: string): Element | undefined {
    const found = this.element.children.find((child) => child.name === name);
    if (found) {
      this.remaining.delete(found);
    }
    return found;
  }

  rest(): Element[] {
    return [...this.remaining];
  }
}

/** True if the element, assumed childless, contains only whitespace, without a comment. */
export function isBlank(document: XmlDocument, element: Element): boolean {
  return (
    element.closeTag === null ||
    /^[ \t\r\n]*$/.test(document.text.slice(element.openTag.end, element.closeTag.start))
  );
}

const attribute = (element: Element, name: string) => attributeValue(element, name) ?? "";

/** Same truthy values as the GenericSetup import. */
const flag = (element: Element, name: string) =>
  ["true", "yes"].includes(attribute(element, name).toLowerCase());

class Builder {
  constructor(private readonly document: XmlDocument) {}

  workflow(source: Element): Workflow {
    const children = new Children(source);
    return {
      id: attribute(source, "workflow_id"),
      title: attribute(source, "title"),
      ...this.description(source, children),
      stateVariable: attribute(source, "state_variable"),
      initialState: attribute(source, "initial_state"),
      managerBypass: flag(source, "manager_bypass"),
      permissions: this.values(children.all("permission")),
      states: children.all("state").map((element) => this.state(element)),
      transitions: children.all("transition").map((element) => this.transition(element)),
      variables: children.all("variable").map((element) => this.variable(element)),
      raw: children.rest(),
      source,
    };
  }

  private state(source: Element): State {
    const children = new Children(source);
    return {
      id: this.identifier(source, "state_id"),
      title: attribute(source, "title"),
      ...this.description(source, children),
      exitTransitions: children
        .all("exit-transition")
        .map((element) => ({ transitionId: attribute(element, "transition_id"), source: element })),
      permissionMaps: children.all("permission-map").map((element) => this.permissionMap(element)),
      raw: children.rest(),
      source,
    };
  }

  private permissionMap(source: Element): PermissionMap {
    const children = new Children(source);
    return {
      name: attribute(source, "name"),
      acquired: flag(source, "acquired"),
      roles: this.values(children.all("permission-role")),
      raw: children.rest(),
      source,
    };
  }

  private transition(source: Element): Transition {
    const children = new Children(source);
    const action = children.first("action");
    const guard = children.first("guard");
    return {
      id: this.identifier(source, "transition_id"),
      title: attribute(source, "title"),
      ...this.description(source, children),
      newState: attribute(source, "new_state"),
      trigger: attribute(source, "trigger"),
      beforeScript: attribute(source, "before_script"),
      afterScript: attribute(source, "after_script"),
      action: action
        ? {
            text: this.text(action),
            url: attribute(action, "url"),
            category: attribute(action, "category"),
            icon: attribute(action, "icon"),
            source: action,
          }
        : null,
      guard: guard ? this.guard(guard) : null,
      raw: children.rest(),
      source,
    };
  }

  private guard(source: Element): Guard {
    const children = new Children(source);
    const expression = children.first("guard-expression");
    return {
      permissions: this.values(children.all("guard-permission")),
      roles: this.values(children.all("guard-role")),
      groups: this.values(children.all("guard-group")),
      expression: expression ? { value: this.text(expression), source: expression } : null,
      raw: children.rest(),
      source,
    };
  }

  private variable(source: Element): Variable {
    const children = new Children(source);
    const guard = children.first("guard");
    const description = this.description(source, children);
    let fallback: VariableDefault | null = null;
    const unknown: Element[] = [];

    const container = children.first("default");
    if (container) {
      const [first, ...others] = container.children;
      if (first && (first.name === "value" || first.name === "expression")) {
        fallback = { kind: first.name, text: this.text(first), source: first };
        unknown.push(...others);
      } else if (first || !isBlank(this.document, container)) {
        unknown.push(container);
      }
    }

    return {
      id: this.identifier(source, "variable_id"),
      ...description,
      forCatalog: flag(source, "for_catalog"),
      forStatus: flag(source, "for_status"),
      updateAlways: flag(source, "update_always"),
      default: fallback,
      guard: guard ? this.guard(guard) : null,
      raw: [...unknown, ...children.rest()].sort((a, b) => a.start - b.start),
      source,
    };
  }

  /** The attribute wins; the child element then stays in `raw`. */
  private description(source: Element, children: Children) {
    const written = attributeValue(source, "description");
    if (written !== undefined) {
      return { description: written, descriptionSource: null };
    }
    const element = children.first("description") ?? null;
    return { description: element ? this.text(element) : "", descriptionSource: element };
  }

  private identifier(element: Element, name: string): string {
    const value = attributeValue(element, name);
    if (!value) {
      throw new XmlError(this.document.text, element.start, `<${element.name}> without a “${name}” attribute.`);
    }
    return value;
  }

  private text(element: Element): string {
    return textContent(this.document, element).trim();
  }

  private values(elements: Element[]): TextValue[] {
    return elements.map((element) => ({ value: this.text(element), source: element }));
  }
}
