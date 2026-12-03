import { createContext } from "react";

/** Opens the permissions × roles grid of a state, designated by its key. */
export const ShowRolesContext = createContext<(stateKey: string) => void>(() => {});
