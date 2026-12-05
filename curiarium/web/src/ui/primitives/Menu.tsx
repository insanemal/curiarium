import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
} from "react";

import { cn } from "./cn";

/** One row of a menu. `onSelect` runs once, after the menu has closed. */
export type MenuItem = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
};

/** A run of items, optionally under a visible label that assistive tech hears once. */
export type MenuSection = {
  label?: string;
  items: MenuItem[];
};

/** How long a typeahead buffer survives before the next letter starts afresh. */
const TYPEAHEAD_RESET_MS = 500;

/**
 * The side of its trigger the box opened on. It is MARKUP, not measurement:
 * `index.css` has no way to know which way a `position: fixed` box was placed, so
 * the box that owns the placement says it (`data-side`) and the stylesheet turns
 * that into the 4px the open animation slides from (§7 row 2).
 */
export type MenuSide = "above" | "below";

/** First enabled item, or the first item when every item is disabled. */
export function firstEnabledIndex(items: readonly MenuItem[]): number {
  const index = items.findIndex(item => !item.disabled);
  return index >= 0 ? index : 0;
}

export function enabledIndices(items: readonly MenuItem[]): number[] {
  return items.reduce<number[]>((indices, item, index) => {
    if (!item.disabled) indices.push(index);
    return indices;
  }, []);
}

/** Next enabled item, wrapping around; a no-op when nothing is enabled. */
export function stepIndex(items: readonly MenuItem[], active: number, direction: 1 | -1): number {
  const enabled = enabledIndices(items);
  if (!enabled.length) return active;
  if (direction > 0) {
    return enabled.find(index => index > active) ?? enabled[0];
  }
  const previous = [...enabled].reverse().find(index => index < active);
  return previous ?? enabled[enabled.length - 1];
}

/** First enabled label with `prefix`, or -1 when nothing matches. */
function firstMatch(items: readonly MenuItem[], prefix: string): number {
  return items.findIndex(item => !item.disabled && item.label.toLowerCase().startsWith(prefix));
}

/** First enabled prefix match after `from`, wrapping; stops after one full lap. */
function nextMatchAfter(items: readonly MenuItem[], prefix: string, from: number): number {
  for (let step = 1; step <= items.length; step += 1) {
    const index = (from + step) % items.length;
    const item = items[index];
    if (item && !item.disabled && item.label.toLowerCase().startsWith(prefix)) return index;
  }
  return -1;
}

export type MenuKeyboardArgs = {
  /** The items, flattened in DOM order. */
  items: readonly MenuItem[];
  /** The item that currently holds the roving tab stop. */
  activeIndex: number;
  /** Move the cursor: the caller sets its state AND focuses the element. */
  onMove: (index: number) => void;
  /** Close the menu (the caller returns focus to the trigger). */
  onClose: () => void;
};

/**
 * The keyboard engine every menu in the app shares: ArrowUp/Down (wrapping over
 * ENABLED items only), Home/End, typeahead, and Escape/Tab to close.
 *
 * The typeahead rule is the one `runTypeahead` in `ui/FolderPicker.tsx` uses,
 * and that file is the shipping reference: a DIFFERENT character appends to the
 * buffer and restarts the search from the top; a REPEATED character restarts the
 * buffer at that character and advances from `activeIndex + 1`, wrapping, so
 * "dd" walks the d-matches instead of building the unmatchable "dd". A lone
 * match therefore re-selects itself (an idempotent no-op, not a dead end), and
 * no match leaves `activeIndex` alone.
 *
 * `Tab` closes rather than wrapping: this is an APG menu button, not a modal, so
 * the operator leaves it the way they leave any other disclosure.
 *
 * The returned handler is a fresh closure per render on purpose - it reads the
 * current `items` and `activeIndex`, so a stale handler cannot move a cursor that
 * has already moved. Only the typeahead timer lives in a ref, and it is cleared
 * with the menu so it cannot fire into an unmounted component.
 */
export function useMenuKeyboard({
  items,
  activeIndex,
  onMove,
  onClose,
}: MenuKeyboardArgs): KeyboardEventHandler<HTMLDivElement> {
  const typeaheadRef = useRef({
    buffer: "",
    lastAt: 0,
    timer: null as ReturnType<typeof setTimeout> | null,
  });
  const onCloseRef = useRef(onClose);
  // Latest-ref sync belongs in a layout effect (the house `useStableCallback`
  // does the same): writing it during render is unsound under StrictMode.
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  // The typeahead buffer's timer outlives a row that scrolls away, so drop it
  // with the menu rather than letting it fire into an unmounted component.
  useEffect(() => () => {
    const timer = typeaheadRef.current.timer;
    if (timer) clearTimeout(timer);
  }, []);

  const runTypeahead = (key: string): void => {
    const state = typeaheadRef.current;
    const now = Date.now();
    const lower = key.toLowerCase();
    const withinWindow = now - state.lastAt <= TYPEAHEAD_RESET_MS;
    const repeated = withinWindow && state.buffer.endsWith(lower);
    state.buffer = `${withinWindow && !repeated ? state.buffer : ""}${lower}`;
    state.lastAt = now;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.buffer = "";
    }, TYPEAHEAD_RESET_MS);

    const match = repeated
      ? nextMatchAfter(items, state.buffer, activeIndex)
      : firstMatch(items, state.buffer);
    if (match >= 0) onMove(match);
  };

  return (event: KeyboardEvent<HTMLDivElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        onMove(stepIndex(items, activeIndex, 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        onMove(stepIndex(items, activeIndex, -1));
        break;
      case "Home": {
        event.preventDefault();
        const enabled = enabledIndices(items);
        if (enabled.length) onMove(enabled[0]);
        break;
      }
      case "End": {
        event.preventDefault();
        const enabled = enabledIndices(items);
        if (enabled.length) onMove(enabled[enabled.length - 1]);
        break;
      }
      case "Escape":
      case "Tab":
        event.preventDefault();
        onCloseRef.current();
        break;
      default:
        if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          runTypeahead(event.key);
        }
    }
  };
}

type DismissArgs = {
  /** The panel that only exists while the disclosure is open. */
  panelRef?: MutableRefObject<HTMLElement | null>;
  /** The element that opened it, exempt on the same rule as the panel. */
  triggerRef: MutableRefObject<HTMLElement | null>;
  /** The whole disclosure, when the panel is a DOM descendant of the trigger's. */
  wrapperRef?: MutableRefObject<HTMLElement | null>;
  /** Close it, without moving focus. */
  onDismiss: () => void;
  /** Whether the rule is armed at all (the panel is mounted). */
  enabled: boolean;
};

/**
 * The outside-click rule every disclosure shares: a mousedown outside the
 * trigger, the panel and the wrapper closes it, and a mousedown inside any of
 * them does NOT - because a trigger whose own mousedown closed the panel would
 * close-then-reopen on one click, and a click inside the panel is the operator
 * using it.
 *
 * It deliberately moves NO focus. The operator has just pointed at something
 * else; handing focus back to the trigger would take it off the thing they
 * clicked.
 */
export function useDismissOnOutside({
  panelRef,
  triggerRef,
  wrapperRef,
  onDismiss,
  enabled,
}: DismissArgs): void {
  // Latest-ref, so a new `onDismiss` closure does not re-arm the listener on
  // every render of a panel that is already open.
  const dismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    dismissRef.current = onDismiss;
  });

  useEffect(() => {
    if (!enabled) return;
    function handleMouseDown(event: MouseEvent): void {
      if (!(event.target instanceof Node)) return;
      if (panelRef?.current?.contains(event.target)) return;
      if (triggerRef.current?.contains(event.target)) return;
      if (wrapperRef?.current?.contains(event.target)) return;
      dismissRef.current();
    }
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [enabled, panelRef, triggerRef, wrapperRef]);
}

export type MenuProps = {
  /** The accessible name of BOTH the trigger and the panel. */
  label: string;
  /** What the trigger shows. The name comes from `label`, never from this. */
  triggerContent: ReactNode;
  /** The trigger's own classes; the house trigger style is the caller's. */
  triggerClassName?: string;
  /** Extra classes on the panel, after `.menu`. */
  panelClassName?: string;
  /** Classes on the wrapper that holds the trigger and the panel. */
  className?: string;
  /**
   * Which side of the trigger the panel opens on, for the entry animation: the
   * box arrives from the side it came from. Defaults to `below`, which is what an
   * in-flow panel does, so a caller that has not thought about it still says the
   * honest thing.
   */
  side?: MenuSide;
  children: ReactNode;
};

/**
 * A disclosure menu: the trigger says what it opens (`aria-expanded`, and an
 * `aria-controls` naming an id no element carries while it is closed), the panel
 * exists only while it is open, and it is a non-modal `role="group"` - no
 * `aria-modal`, no `role="dialog"`, no focus trap, and opening moves no focus.
 *
 * It is deliberately NOT a `role="menu"` with roving tab stops: its contents are
 * ordinary controls (a native select, a button), so the panel is a group and Tab
 * walks through them. That is the difference between a MENU and a POPOVER that
 * 2c records rather than papers over - "one tab stop" holds only for a menu of
 * `menuitem`s, and this panel has two tab stops by design.
 *
 * Escape closes it and returns focus to the trigger; a mousedown outside closes
 * it and moves no focus. A closed menu lets Escape through to whatever owns it.
 */
export function Menu({
  label,
  triggerContent,
  triggerClassName,
  panelClassName,
  className,
  side = "below",
  children,
}: MenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  useDismissOnOutside({
    wrapperRef,
    triggerRef,
    onDismiss: () => setOpen(false),
    enabled: open,
  });

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Only an OPEN panel consumes Escape: focus may still be on the trigger
    // (opening does not move it), so the handler sits on the wrapper. A closed
    // control lets the key through to whatever owns it - the drawer's global
    // Escape in particular.
    if (event.key !== "Escape" || !open) return;
    // The shell's global keys (and the drawer) must not also act on this press.
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div className={className} ref={wrapperRef} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label}
        onClick={() => setOpen(current => !current)}
      >
        {triggerContent}
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={label}
          data-side={side}
          className={cn("menu", panelClassName)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export type MenuSurfaceProps = {
  /** The menu's accessible name. */
  label: string;
  sections: readonly MenuSection[];
  /** The item holding the roving tab stop (and the `is-active` wash). */
  activeIndex: number;
  /** Runs the item's own action; the caller closes the menu first. */
  onSelect: (item: MenuItem, index: number) => void;
  /** The menu's own box, for position measurement. */
  rootRef?: MutableRefObject<HTMLDivElement | null>;
  /**
   * Where the box is. Passed through rather than computed here: a `position:
   * fixed` portalled menu and an absolutely positioned one anchor differently,
   * and only the caller knows which it is.
   */
  style?: CSSProperties;
  className?: string;
  /** Which side of its trigger the box opens on; see `MenuSide`. */
  side?: MenuSide;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
};

/**
 * The menu BOX: the items, their separators, their section labels and the box
 * they sit in - shared by every menu, whatever it is anchored to.
 *
 * It owns no state and no placement. Its one job is that two menus cannot
 * disagree about what a menu looks like or how a row is marked up, which is
 * exactly what "the account panel and the card kebab share the primitive" can
 * honestly mean when their anchors and their item shapes differ.
 */
export function MenuSurface({
  label,
  sections,
  activeIndex,
  onSelect,
  rootRef,
  style,
  className,
  side = "below",
  onKeyDown,
}: MenuSurfaceProps): ReactElement {
  // Sections without a label contribute their items directly to the flat list;
  // a labelled section groups its items so assistive tech can announce it.
  let cursor = 0;
  const sectionStarts = sections.map(section => {
    const start = cursor;
    cursor += section.items.length;
    return start;
  });

  const renderItem = (item: MenuItem, index: number): ReactElement => (
    <button
      key={index}
      type="button"
      role="menuitem"
      data-menu-item-index={index}
      tabIndex={index === activeIndex ? 0 : -1}
      disabled={item.disabled}
      className={cn("menu-item", index === activeIndex && "is-active", item.danger && "danger")}
      onClick={() => onSelect(item, index)}
    >
      {item.label}
    </button>
  );

  return (
    <div
      ref={rootRef}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={style}
      data-side={side}
      className={cn("menu", className)}
      onKeyDown={onKeyDown}
    >
      {sections.map((section, sectionIndex) => {
        const start = sectionStarts[sectionIndex];
        const buttons = section.items.map((item, itemIndex) => renderItem(item, start + itemIndex));
        if (!section.label) {
          return <Fragment key={sectionIndex}>{buttons}</Fragment>;
        }
        return (
          <div key={sectionIndex} role="group" aria-label={section.label}>
            {/* The group already carries the name; the visible line is the
                design's, and announcing it twice would be a duplicate. */}
            <div className="menu-label" aria-hidden="true">
              {section.label}
            </div>
            {buttons}
          </div>
        );
      })}
    </div>
  );
}
