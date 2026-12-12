import type { ReactElement } from "react";

import type { Project } from "../../lib/api/projects";
import OperationPanel from "../operations/OperationPanel";
import { PLACEMENT_ACTION_LABEL } from "../operations/operationView";
import Dialog from "../primitives/Dialog";

type Props = {
  /** The library-relative scope: "" covers the whole library, a project's own
   *  root moves just that project. */
  target: string;
  canContribute: boolean;
  onClose: () => void;
};

/**
 * "Move projects under their makers", as a dialog: the operations workflow
 * `relocate` behind one verb, with the server's plan in it.
 *
 * It is the panel, not the panel plus a preview: `OperationPanel` already owns
 * the plan read, the review, the ONE action and the progress popup, so the
 * dialog adds a head and a way out and nothing else. A second step here would be
 * a second plan over one intent (the same mistake the project page's "What will
 * happen" dialog was built to avoid).
 *
 * It does NOT close itself on `onSubmitted`/`onChanged`: the operator must be
 * able to read what the run did, and the same panel is where the result stays
 * legible. Closing is `onClose`, i.e. the operator's own act.
 *
 * A dialog mounted without contribute is an empty card: every control in
 * `OperationPanel` writes, so it renders null below contributor and only the
 * close button is left. Hosts therefore gate the MOUNT on `canContribute` too -
 * the door does not exist for a viewer, and this dialog is never opened over
 * one.
 */
export default function PlaceDialog({ target, canContribute, onClose }: Props): ReactElement {
  return (
    <Dialog
      labelledBy="place-dialog-title"
      size="m"
      onClose={onClose}
      head={<h2 id="place-dialog-title">{PLACEMENT_ACTION_LABEL}</h2>}
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <OperationPanel
        workflow="relocate"
        target={target}
        canContribute={canContribute}
        dataPrefix="place"
      />
    </Dialog>
  );
}

/** Whether a value is a string with something in it. Untrusted JSON passes
 *  through here, so a string is the type test - the same rule
 *  `project-enrich/enrichCandidate.ts` states for its own marker read. */
function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The library-relative root a project's files live under, from its `_bundle`
 * marker, or null when it has none.
 *
 * `metadata_json` is untrusted JSON, so a `_bundle` that is not an object - or a
 * key that is not a non-blank string - is no root rather than a throw. A project
 * with no root cannot be moved by scope, and the door shows no button for it.
 */
export function placeTargetFor(project: Project): string | null {
  const bundle: unknown = project.metadata_json?._bundle;
  if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle)) return null;
  const key = (bundle as Record<string, unknown>).key;
  return isNonBlankString(key) ? key.trim() : null;
}
