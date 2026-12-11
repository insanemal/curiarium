import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
  MenuSurface,
  firstEnabledIndex,
  useDismissOnOutside,
  useMenuKeyboard,
  type MenuItem,
  type MenuSection,
  type MenuSide,
} from "../primitives/Menu";
import type { DisabledProps } from "../primitives/disabled";

/** The item and section shapes live with the menu surface so every menu shares
 *  them; `CardMenu` keeps the historic names its call sites import. */
export type CardMenuItem = MenuItem;
export type CardMenuSection = MenuSection;

/** `DisabledProps` is optional here, so the existing card call sites pass
 *  nothing and stay enabled; a caller with a decision in flight (the vocabulary
 *  queue) disables the trigger WITH its reason, exactly as `Button` does. */
export type CardMenuProps = {
  label: string;
  sections: CardMenuSection[];
} & DisabledProps;

const MENU_WIDTH = 224;
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;

/** The trigger edges the placement is computed against. */
type MenuAnchor = { top: number; bottom: number; right: number };

/** Where the menu goes, and the side it therefore OPENS ON - the entry
 *  animation slides in from that side, so the placement's own answer is the only
 *  honest one (nothing else measures the box). */
type MenuPlacement = { top: number; left: number; side: MenuSide; maxHeight?: number };

type Viewport = { width: number; height: number };

/** Clamp a vertical offset so the menu, or its cap, stays inside the margins. */
function clampTop(top: number, menuHeight: number, maxHeight: number | undefined, viewport: Viewport): number {
  const visibleHeight = Math.min(menuHeight, maxHeight ?? menuHeight);
  const limit = Math.max(VIEWPORT_MARGIN, viewport.height - VIEWPORT_MARGIN - visibleHeight);
  return Math.min(Math.max(VIEWPORT_MARGIN, top), limit);
}

/**
 * Where to put a `position: fixed` menu for a trigger with edges `anchor`.
 *
 * Horizontal: right-align to the trigger, then clamp into the viewport, so a
 * card at the right edge cannot push the menu off-screen. The width is always
 * `MENU_WIDTH`; measuring it would buy nothing but a reflow.
 *
 * Vertical: below the trigger when the menu fits there, else above, and when
 * neither side fits whole, the larger ONE-SIDED gap with the menu capped to it.
 * The cap is deliberately never the whole viewport outside the degenerate guard
 * below: the menu has to sit wholly on one side of its trigger. A menu allowed
 * to cover the trigger would fall inside the outside-mousedown exemption (the
 * dismiss rule lets a mousedown inside the menu or on the trigger through), so
 * clicking the trigger would no longer close the menu.
 */
function placeMenu(anchor: MenuAnchor, menuHeight: number, viewport: Viewport): MenuPlacement {
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN, anchor.right - MENU_WIDTH),
    Math.max(VIEWPORT_MARGIN, viewport.width - VIEWPORT_MARGIN - MENU_WIDTH),
  );

  const belowTop = anchor.bottom + MENU_GAP;
  const aboveTop = anchor.top - MENU_GAP - menuHeight;
  const bottomLimit = viewport.height - VIEWPORT_MARGIN;

  if (belowTop + menuHeight <= bottomLimit) {
    return { top: clampTop(belowTop, menuHeight, undefined, viewport), left, side: "below" };
  }
  if (aboveTop >= VIEWPORT_MARGIN) {
    return { top: clampTop(aboveTop, menuHeight, undefined, viewport), left, side: "above" };
  }

  const gapBelow = bottomLimit - belowTop;
  const gapAbove = anchor.top - MENU_GAP - VIEWPORT_MARGIN;

  // Degenerate: the trigger itself sits outside the margins, so neither side
  // offers a gap to cap to. Use the whole viewport and let the clamp place it.
  if (Math.max(gapBelow, gapAbove) <= 0) {
    const maxHeight = viewport.height - 2 * VIEWPORT_MARGIN;
    return {
      top: clampTop(VIEWPORT_MARGIN, menuHeight, maxHeight, viewport),
      left,
      side: "below",
      maxHeight,
    };
  }

  // Below wins ties: the menu opens the way the trigger points.
  const placeBelow = gapBelow >= gapAbove;
  const maxHeight = placeBelow ? gapBelow : gapAbove;
  const top = placeBelow ? belowTop : anchor.top - MENU_GAP - maxHeight;
  return {
    top: clampTop(top, menuHeight, maxHeight, viewport),
    left,
    side: placeBelow ? "below" : "above",
    maxHeight,
  };
}

/** The viewport the placement is computed against. */
function viewportOf(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** Whether two placements put the menu in the same place. The side counts: it
 *  is what the entry animation slides from, so a re-placement that only flipped
 *  the side is still a placement the panel has to be told about. */
function samePlacement(a: MenuPlacement, b: MenuPlacement): boolean {
  return a.top === b.top && a.left === b.left && a.side === b.side && a.maxHeight === b.maxHeight;
}

type CardMenuPanelProps = {
  label: string;
  sections: CardMenuSection[];
  anchor: MenuAnchor;
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** Close and return focus to the trigger. */
  onClose: () => void;
  /** Close without moving focus (the outside-mousedown rule). */
  onDismiss: () => void;
};

function CardMenuPanel({
  label,
  sections,
  anchor,
  triggerRef,
  onClose,
  onDismiss,
}: CardMenuPanelProps): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // The placement for a menu that has not been measured yet (height 0). The
  // layout effect below corrects it before the browser paints, so it is never
  // visible; it exists so a menu that fits costs no extra commit, and so the
  // positioning arithmetic has one home.
  const [placement, setPlacement] = useState<MenuPlacement>(() => placeMenu(anchor, 0, viewportOf()));
  const flatItems = sections.flatMap(section => section.items);
  const [activeIndex, setActiveIndex] = useState(() => firstEnabledIndex(flatItems));
  const onCloseRef = useRef(onClose);
  // Latest-ref sync belongs in a layout effect (the house `useStableCallback`
  // does the same): writing it during render is unsound under StrictMode.
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  // A mousedown outside the menu and off the trigger closes it, because the
  // virtualiser would otherwise recycle the card under a live menu. Moving no
  // focus is the shared rule; the trigger's own mousedown is exempt, so a click
  // on the trigger closes rather than close-then-reopen.
  useDismissOnOutside({
    panelRef: menuRef,
    triggerRef,
    onDismiss,
    enabled: true,
  });

  const focusItem = (index: number) => {
    const button = menuRef.current?.querySelector<HTMLButtonElement>(`[data-menu-item-index="${index}"]`);
    button?.focus();
  };

  // Opening focuses the active item; arrow keys move focus directly afterwards.
  useEffect(() => {
    const button = menuRef.current?.querySelector<HTMLButtonElement>(
      `[data-menu-item-index="${firstEnabledIndex(flatItems)}"]`,
    );
    button?.focus();
    // The list never changes while the menu is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The menu is measured exactly once, on mount, and the seed is corrected here:
  // a layout effect's setState is flushed before paint, so the seed is never
  // visible. Deliberately NOT re-measured on scroll or resize, because both close
  // the menu (the virtualiser would otherwise recycle the card under a live menu)
  // and the sections are static for the life of one open.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const measured = placeMenu(anchor, menu.getBoundingClientRect().height, viewportOf());
    // Same place: no state update, so opening a menu that fits below the trigger
    // stays one commit (jsdom reports a zero-height menu, and `AssetGrid.test.tsx`
    // counts commits). A menu that does not fit commits once more, before paint.
    // The closure's `placement` is the seed because this effect runs once, at mount.
    if (!samePlacement(placement, measured)) setPlacement(measured);
    // The anchor is fixed for the life of one open, like the item list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The position is measured once, on mount, and deliberately never
  // re-measured: a scroll or a resize moves the trigger out from under a
  // `position: fixed` menu, so the menu closes instead of floating away from its
  // card (the virtualiser would otherwise recycle the card under a live menu).
  // The capture-phase listener catches the grid's own scroll container too.
  // The menu's own internal scroll is exempt, because it moves nothing the menu
  // is anchored to.
  useEffect(() => {
    const close = (event: Event) => {
      // A scroll INSIDE the capped menu is the menu's own: it moves nothing the
      // menu is anchored to, so it must not close the menu (the same exemption the
      // mousedown rule above makes for clicks inside it). A scroll that moves the
      // trigger, and any resize, still closes.
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, []);

  const moveActive = (index: number) => {
    setActiveIndex(index);
    focusItem(index);
  };

  // Arrow keys, Home/End, typeahead and Escape/Tab: one implementation, shared
  // with every other menu in the app.
  const handleKeyDown = useMenuKeyboard({
    items: flatItems,
    activeIndex,
    onMove: moveActive,
    onClose,
  });

  const selectItem = (item: MenuItem) => {
    if (item.disabled) return;
    // Close first so a menu item that opens the dialog does not fight the
    // dialog for focus; the post-close focus return is guarded.
    onCloseRef.current();
    item.onSelect();
  };

  // The cap is applied only in the capped case, so the uncapped render stays
  // exactly what it was before the menu could be measured.
  const capped = placement.maxHeight !== undefined;

  return createPortal(
    <MenuSurface
      rootRef={menuRef}
      label={label}
      sections={sections}
      activeIndex={activeIndex}
      onSelect={selectItem}
      onKeyDown={handleKeyDown}
      // The placement above already decided which side of the trigger the box
      // fits on, so the entry animation slides in from there rather than
      // guessing.
      side={placement.side}
      // `fixed` and the z-index are the caller's: the surface is one box, but
      // where it is pinned is this menu's anchor arithmetic.
      className="fixed z-50 text-sm"
      style={{
        top: placement.top,
        left: placement.left,
        width: MENU_WIDTH,
        ...(capped ? { maxHeight: placement.maxHeight, overflowY: "auto" as const } : {}),
      }}
    />,
    document.body,
  );
}

/**
 * Kebab menu for one asset card.
 *
 * The card root is `overflow-hidden` (and grouped rows scroll horizontally), so
 * the menu is portalled to `document.body`: an in-flow or absolutely positioned
 * menu would be clipped in both grid modes and would change the measured row
 * height the virtualiser depends on. Only the menu is portalled; the trigger
 * stays in the card's normal flow.
 *
 * What it shares with the account panel: the box and its item markup
 * (`MenuSurface`), the item and section model, the keyboard engine
 * (`useMenuKeyboard`) and the outside-mousedown rule (`useDismissOnOutside`).
 * What stays here, because it is this menu's alone: the anchor arithmetic, the
 * portal, close-on-scroll/resize, the sections it is handed, and its measured
 * commit path (`AssetGrid.test.tsx` counts commits on the open path, so a menu
 * that fits must not cost a second one).
 */
export default function CardMenu({ label, sections, disabled, reason }: CardMenuProps): ReactElement {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);

  const openMenu = () => {
    // A disabled trigger must not open, whatever dispatched the click; the
    // native `disabled` attribute covers the browser, this covers the rest.
    if (disabled === true) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({ top: rect.top, bottom: rect.bottom, right: rect.right });
    setOpen(true);
  };

  const closeMenu = () => {
    setOpen(false);
    // Guarded: virtualised rows are keyed by row index, so the trigger's row can
    // unmount while the menu is open and there is nothing left to focus.
    // `preventScroll` matters on the scroll-close path: without it, returning
    // focus would snap the viewport back to the card the user just scrolled past.
    triggerRef.current?.focus({ preventScroll: true });
  };

  const dismissMenu = () => {
    setOpen(false);
  };

  const toggle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (open) closeMenu();
    else openMenu();
  };

  // A trigger disabled while its menu is open (a decision started elsewhere)
  // must not leave a live menu behind: its items would bypass the very rule the
  // trigger's disabled state states. Focus is NOT moved back, because the
  // operator is already elsewhere - the same rule the outside-mousedown path
  // follows.
  useEffect(() => {
    if (disabled === true) setOpen(false);
  }, [disabled]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled === true}
        // The same idiom as `primitives/Button.tsx`: the reason IS the tooltip,
        // so a control that cannot act still says why.
        title={reason}
        className="icon-btn rounded-md border border-panel-strong px-2 py-1 text-sm leading-none disabled:opacity-60"
        onClick={toggle}
      >
        <span aria-hidden="true">⋮</span>
      </button>
      {open && anchor && (
        <CardMenuPanel
          label={label}
          sections={sections}
          anchor={anchor}
          triggerRef={triggerRef}
          onClose={closeMenu}
          onDismiss={dismissMenu}
        />
      )}
    </>
  );
}
