import type { ReactElement } from "react";

import PageHeader from "./primitives/PageHeader";
import Panel from "./primitives/Panel";

/** Mirrors the notice AuditLog shows for a 403, so both read the same. */
const FORBIDDEN_NOTICE = "Administrator access required.";

/**
 * The clean stand-in for a page this account may not open. The API is still
 * the gate; this only replaces a raw 403 with an honest explanation.
 *
 * The title is the `h1` `PageHeader` renders, so the screen has exactly one
 * heading and the header's focus contract covers it. There is no second copy of
 * the words "Not permitted", and no trail or command: the page this account may
 * not open has nothing above it and nothing to do on it.
 *
 * A destination whose body is a refusal (Settings' three admin sections) already
 * renders its own title, so it passes `heading={false}` and this screen leaves
 * the page's one `h1` where the destination put it.
 */
type Props = {
  /** Whether this state names itself with a `PageHeader`. */
  heading?: boolean;
};

export default function NotPermitted({ heading = true }: Props): ReactElement {
  return (
    <>
      {heading ? <PageHeader title="Not permitted" /> : null}
      <Panel>
        <p className="text-sm text-muted">{FORBIDDEN_NOTICE}</p>
      </Panel>
    </>
  );
}
