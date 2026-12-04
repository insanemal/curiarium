import { useRef, type ComponentType, type KeyboardEvent, type ReactElement } from "react";

import { cn } from "./cn";

export type SegmentedOption = {
  id: string;
  label: string;
  /** `null`/absent means "not known yet" and is left out, never rendered as a zero. */
  count?: number | null;
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
};

type Props = {
  /** The group's accessible name ("View", "Density"). */
  "aria-label": string;
  value: string;
  onChange: (id: string) => void;
  options: readonly SegmentedOption[];
  className?: string;
};

/**
 * A segmented control: 2-7 mutually exclusive options, rendered as a
 * `role="radiogroup"` of `role="radio"` buttons with a roving tab stop.
 *
 * Exactly one option is tabbable - the selected one, or the first when nothing
 * is selected, so the group is always reachable - and arrows move focus AND
 * select, because changing a view filter is cheap and reversible (§6.2). That is
 * the whole reason this differs from `ReviewQueueTabs`, which moves focus only.
 *
 * The roving index is carried here in the shape `ReviewQueueTabs` already ships
 * (a ref map keyed by option id, plus an `indexOfTarget` that reads the ancestor
 * `[role='radio']`). Nothing comes from `lib/focusTrap.ts`: it exports no roving
 * helpers and its tabbable selector cannot see `[role="radio"]`. This component
 * paints no ring of its own - the one global `:focus-visible` rule covers it.
 */
export default function Segmented({
  "aria-label": ariaLabel,
  value,
  onChange,
  options,
  className,
}: Props): ReactElement | null {
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());

  if (!options.length) return null;

  const selectedIndex = options.findIndex(option => option.id === value);
  const tabStop = selectedIndex >= 0 ? selectedIndex : 0;

  const indexOfTarget = (target: EventTarget | null): number => {
    if (!(target instanceof Element)) return -1;
    const id = target.closest<HTMLElement>("[role='radio']")?.dataset.segment;
    return options.findIndex(option => option.id === id);
  };

  const moveTo = (index: number) => {
    const option = options[index];
    buttons.current.get(option.id)?.focus();
    onChange(option.id);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = indexOfTarget(event.target);
    if (index < 0) return;

    // Browsers turn Enter/Space into a click on the focused button; selecting
    // here and letting that click through would select the option twice.
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onChange(options[index].id);
      return;
    }

    const last = options.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = index === last ? 0 : index + 1;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = index === 0 ? last : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    moveTo(next);
  };

  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("seg", className)} onKeyDown={handleKeyDown}>
      {options.map((option, index) => {
        // An `aria-label` replaces the button's contents, so the count has to be
        // in it too or the badge is never announced.
        const announced = option.count == null ? option.label : `${option.label}: ${option.count}`;
        const Icon = option.icon;
        return (
          <button
            key={option.id}
            ref={element => {
              buttons.current.set(option.id, element);
            }}
            type="button"
            role="radio"
            aria-checked={option.id === value}
            aria-label={announced}
            title={announced}
            tabIndex={index === tabStop ? 0 : -1}
            data-segment={option.id}
            onClick={() => onChange(option.id)}
          >
            {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            <span>{option.label}</span>
            {option.count == null ? null : <span className="sidebar-count">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
