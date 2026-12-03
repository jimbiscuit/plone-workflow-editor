import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  disabled?: boolean;
  /** Modifies nothing: offered even on invalid XML. */
  always?: boolean;
  action: () => void;
}

export interface MenuState {
  /** Coordinates in the window. */
  x: number;
  y: number;
  items: MenuItem[];
}

const MARGIN = 4;

/** Right-click menu. Closes on Escape, a click elsewhere or loss of focus. */
export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const element = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x: menu.x, y: menu.y });

  // The menu stays entirely within the window.
  useLayoutEffect(() => {
    const { width, height } = element.current!.getBoundingClientRect();
    setPosition({
      x: Math.max(MARGIN, Math.min(menu.x, window.innerWidth - width - MARGIN)),
      y: Math.max(MARGIN, Math.min(menu.y, window.innerHeight - height - MARGIN)),
    });
    element.current!.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  }, [menu]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (!element.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    // In the capture phase: React Flow stops the propagation of these events.
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", outside, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const move = (step: number) => {
    const buttons = [...element.current!.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div
      className="context-menu"
      role="menu"
      ref={element}
      style={{ left: position.x, top: position.y }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          move(event.key === "ArrowDown" ? 1 : -1);
        }
      }}
    >
      {menu.items.map((item) => (
        <button
          type="button"
          role="menuitem"
          key={item.label}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.action();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
