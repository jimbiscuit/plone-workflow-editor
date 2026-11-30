import { createContext } from "react";

/** Ouvre la grille permissions × rôles d'un état, désigné par sa clé. */
export const ShowRolesContext = createContext<(stateKey: string) => void>(() => {});
