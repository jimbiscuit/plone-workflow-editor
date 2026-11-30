import { sendOperation } from "./editing";

/** La dernière ligne des grilles : un « + » qui ajoute une permission gérée. */
export function AddPermissionRow({ columns, disabled }: { columns: number; disabled: boolean }) {
  return (
    <tr className="add-row">
      <th scope="row">
        <button
          type="button"
          className="add-button"
          title="Ajouter une permission"
          aria-label="Ajouter une permission"
          disabled={disabled}
          // Le nom et la création des maps sont demandés par VS Code.
          onClick={() => sendOperation({ type: "addPermission" })}
        >
          +
        </button>
      </th>
      <td colSpan={columns} />
    </tr>
  );
}
