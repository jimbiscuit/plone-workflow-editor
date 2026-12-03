import { sendOperation } from "./editing";

/** The last row of the grids: a “+” that adds a managed permission. */
export function AddPermissionRow({ columns, disabled }: { columns: number; disabled: boolean }) {
  return (
    <tr className="add-row">
      <th scope="row">
        <button
          type="button"
          className="add-button"
          title="Add a permission"
          aria-label="Add a permission"
          disabled={disabled}
          // The name and the creation of the maps are asked by VS Code.
          onClick={() => sendOperation({ type: "addPermission" })}
        >
          +
        </button>
      </th>
      <td colSpan={columns} />
    </tr>
  );
}
