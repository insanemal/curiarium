import type { ReactElement } from "react";

import { libraryHref } from "../lib/route";
import Link from "./Link";
import PageHeader from "./primitives/PageHeader";

/**
 * What an address this app cannot parse renders: the pathname it was given,
 * verbatim, and one way back. No suggestions list - the app has no idea what the
 * operator meant, and a guess is worse than an honest "not a page". The pathname
 * is rendered as text inside `<code>`, never as markup.
 *
 * The title is the destination's `h1`, owned by `PageHeader` like every other
 * screen's: this page is a destination too, so it has exactly one heading and
 * the header's focus contract applies to it. No trail, no command, no meta -
 * there is nothing above, beside or to do on an address that is not a page.
 */
export default function NotFound({ pathname }: { pathname: string }): ReactElement {
  return (
    <section className="not-found">
      <PageHeader title="Not found" />
      <p>
        <code>{pathname}</code> is not a page in this app.
      </p>
      <p>
        <Link to={libraryHref()}>Go to the library</Link>
      </p>
    </section>
  );
}
