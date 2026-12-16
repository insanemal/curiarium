import type { ReactElement } from "react";

import type { CuratorTunables } from "../../lib/api";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Field from "../primitives/Field";
import Panel from "../primitives/Panel";
import TextArea from "../primitives/TextArea";
import type { CuratorTunablesState } from "./useCuratorTunables";

type Props = {
  state: CuratorTunablesState;
};

type FieldSpec = {
  field: keyof CuratorTunables;
  label: string;
  min: number;
  max?: number;
  step: number;
};

/**
 * The five numbers the Curator reads - the four placement rules and the
 * queue-only container child floor - plus the one import-area folder name.
 *
 * Each field prints the shipped default and the sentence saying what the value
 * decides, because a bare number ("3") is not a configurable fact until the
 * operator knows it counts sibling drops. The evidence comes from the server's
 * own `evidence` map, so this screen never paraphrases a rule it does not own.
 */
const SPECS: readonly FieldSpec[] = [
  {
    field: "placement_min_siblings",
    label: "Sibling floor",
    min: 1,
    step: 1,
  },
  {
    field: "placement_creator_corroboration",
    label: "Creator corroboration",
    min: 1,
    step: 1,
  },
  {
    field: "proposal_dominance_threshold",
    label: "Dominance threshold",
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    field: "placement_maker_pdf_pages",
    label: "Maker document pages",
    min: 1,
    step: 1,
  },
  {
    field: "placement_container_min_children",
    label: "Container child folders",
    min: 2,
    max: 100,
    step: 1,
  },
];

/** One textarea's words: a line each, trimmed, with blank lines dropped so a
 *  trailing newline is not a word the save would carry. */
function splitWords(value: string): string[] {
  return value
    .split("\n")
    .map(word => word.trim())
    .filter(word => word !== "");
}

export default function CuratorTunablesSection({ state }: Props): ReactElement {
  const { draft, defaults, evidence, signposts, signpostDefaults, status, loading, saving, dirty } =
    state;
  const locked = loading || saving;
  let saveReason: string | null = null;
  if (locked) saveReason = "The tunables are loading or saving";
  else if (!dirty) saveReason = "No changes to save";

  return (
    <div className="flex flex-col gap-4">
      <Panel gap={4}>
        <div>
          <div className="text-lg font-semibold">Naming thresholds</div>
          <p className="text-sm opacity-70">
            These numbers decide what the Curator proposes. A change applies to the next
            suggestion run; nothing already confirmed is renamed, and the container child
            floor changes only the next queue, never a file already placed.
          </p>
        </div>
        {SPECS.map(spec => {
          const hint = `Default: ${defaults[spec.field]}. ${evidence[spec.field]}`;
          return (
            <Field
              key={spec.field}
              label={spec.label}
              type="number"
              min={spec.min}
              max={spec.max}
              step={spec.step}
              value={String(draft[spec.field])}
              hint={hint}
              disabled={locked}
              onChange={event => {
                const next = Number.parseFloat(event.target.value);
                state.setField(spec.field, Number.isFinite(next) ? next : 0);
              }}
            />
          );
        })}
        <Field
          label="Import area — downloads you drop here are triaged, not treated as a project or a maker"
          type="text"
          value={draft.import_area}
          hint={`Default: ${defaults.import_area}. ${evidence.import_area}`}
          disabled={locked}
          onChange={event => state.setField("import_area", event.target.value)}
        />
        <div className="flex items-center gap-3 flex-wrap">
          {saveReason === null ? (
            <Button size="sm" variant="primary" onClick={() => void state.save()}>
              {saving ? "Saving…" : "Save tunables"}
            </Button>
          ) : (
            <Button size="sm" disabled reason={saveReason} onClick={() => void state.save()}>
              {saving ? "Saving…" : "Save tunables"}
            </Button>
          )}
          <Button size="sm" variant="ghost" {...disabledWithReason(dirty ? null : "No changes to save")} onClick={state.reset}>
            Reset
          </Button>
          {status !== null && <span className="text-xs opacity-80">{status}</span>}
        </div>
      </Panel>
      <Panel gap={4}>
        <div>
          <div className="text-lg font-semibold">Signpost words</div>
          <p className="text-sm opacity-70">
            The built-in English words ship with this build; these are this library's own.
            Additions extend the built-ins and never replace them, and a change applies to the
            next suggestion run.
          </p>
        </div>
        <TextArea
          label="Your signpost words"
          hint="One word per line. These raise a name's rank."
          value={signposts.words.join("\n")}
          disabled={locked}
          onChange={event =>
            state.setSignposts({ ...signposts, words: splitWords(event.target.value) })
          }
        />
        <TextArea
          label="Your anti-signpost words"
          hint="One word per line. These lower a name's rank."
          value={signposts.anti_words.join("\n")}
          disabled={locked}
          onChange={event =>
            state.setSignposts({ ...signposts, anti_words: splitWords(event.target.value) })
          }
        />
        <div className="text-sm opacity-70">
          <p>
            {`Built in: ${signpostDefaults.words.length} signpost words and ${signpostDefaults.anti_words.length} anti-signpost words.`}
          </p>
          <p>{`Signpost words: ${signpostDefaults.words.slice(0, 12).join(", ")}`}</p>
          <p>{`Anti-signpost words: ${signpostDefaults.anti_words.slice(0, 12).join(", ")}`}</p>
        </div>
      </Panel>
    </div>
  );
}
