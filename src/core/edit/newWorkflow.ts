// The content of the `definition.xml` of a new workflow.

import { buildWorkflow } from "../model/dcworkflow";
import { attributeValue, parseXml } from "../xml/tree";
import { applyEdits, coalesce, setAttr } from "./primitives";

/** The variables of every new workflow: they hold the history. */
export const STANDARD_VARIABLES: readonly string[] = ["action", "actor", "comments", "review_history", "time"];

/** A standard variable, as written by a GenericSetup export. */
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
    // The export leaves a line of whitespace before the expression.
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
 * A workflow ready to be completed: an initial state `creation` and the variables
 * that hold the history. `workflowId` must have been checked.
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
 * A copy of a `definition.xml`: only `workflow_id` changes, and `title` if it
 * repeated it. Throws an `XmlError` if the source is not a readable workflow.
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
