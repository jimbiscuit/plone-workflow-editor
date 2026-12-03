import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WORKFLOWS_VIEW_TYPE } from "../src/core/viewType";
import { App } from "./App";
import "./styles.css";
import { WorkflowsApp } from "./WorkflowsApp";

const root = document.getElementById("root")!;
// Written in the page: waiting for `init` would miss the messages that follow it.
const Editor = root.dataset.viewType === WORKFLOWS_VIEW_TYPE ? WorkflowsApp : App;

createRoot(root).render(
  <StrictMode>
    <Editor />
  </StrictMode>,
);
