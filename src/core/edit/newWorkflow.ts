// Le contenu du `definition.xml` d'un nouveau workflow.

import { buildWorkflow } from "../model/dcworkflow";
import { attributeValue, parseXml } from "../xml/tree";
import { applyEdits, coalesce, setAttr } from "./primitives";

/** Les variables de tout nouveau workflow : elles tiennent l'historique. */
export const STANDARD_VARIABLES: readonly string[] = ["action", "actor", "comments", "review_history", "time"];

/** Une variable standard, telle que l'écrit un export GenericSetup. */
function variable(
  id: string,
  [forStatus, updateAlways]: [boolean, boolean],
  description: string,
  expression: string,
  guardPermissions: string[] = [],
): string[] {
  const flag = (value: boolean) => (value ? "True" : "False");
  return [
    ` <variable variable_id="${id}" for_catalog="False" for_status="${flag(forStatus)}" update_always="${flag(updateAlways)}">`,
    `  <description>${description}</description>`,
    "  <default>",
    // L'export laisse une ligne de blancs avant l'expression.
    "   ",
    `   <expression>${expression}</expression>`,
    "  </default>",
    "  <guard>",
    ...guardPermissions.map((permission) => `   <guard-permission>${permission}</guard-permission>`),
    "  </guard>",
    " </variable>",
  ];
}

/**
 * Un workflow prêt à compléter : un état initial `creation` et les variables
 * qui tiennent l'historique. `workflowId` doit avoir été vérifié.
 */
export function skeletonDefinition(workflowId: string, eol: "\n" | "\r\n"): string {
  return [
    '<?xml version="1.0"?>',
    `<dc-workflow workflow_id="${workflowId}" title="${workflowId}" description="" state_variable="review_state" initial_state="creation" manager_bypass="False">`,
    ' <state state_id="creation" title="creation">',
    " </state>",
    ...variable("action", [true, true], "The last transition", "transition/getId|nothing"),
    ...variable("actor", [true, true], "The ID of the user who performed the last transition", "user/getId"),
    ...variable("comments", [true, true], "Comments about the last transition", "python:state_change.kwargs.get('comment', '')"),
    ...variable(
      "review_history",
      [false, false],
      "Provides access to workflow history",
      "state_change/getHistory",
      ["Request review", "Review portal content"],
    ),
    ...variable("time", [true, true], "Time of the last transition", "state_change/getDateTime"),
    "</dc-workflow>",
    "",
  ].join(eol);
}

/**
 * La copie d'un `definition.xml` : seul `workflow_id` change, et `title` s'il
 * le répétait. Lève une `XmlError` si la source n'est pas un workflow lisible.
 */
export function copyDefinition(source: string, workflowId: string): string {
  const document = parseXml(source);
  buildWorkflow(document);
  const { root } = document;
  const previous = attributeValue(root, "workflow_id");
  const repeated = attributeValue(root, "title") === previous && previous !== undefined;
  return applyEdits(
    source,
    coalesce([...setAttr(root, "workflow_id", workflowId), ...(repeated ? setAttr(root, "title", workflowId) : [])]),
  );
}
