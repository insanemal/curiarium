import type { ReactElement } from "react";

import { libraryHref } from "../lib/route";
import Link from "./Link";

/**
 * What an address this app cannot parse renders: the pathname it was given,
 * verbatim, and one way back. No suggestions list - the app has no idea what the
 * operator meant, and a guess is worse than an honest "not a page". The pathname
 * is rendered as text inside `<code>`, never as markup.
 */
export default function NotFound({ pathname }: { pathname: string }): ReactElement {
  return (
    <section className="not-found">
      <h1>Not found</h1>
      <p>
        <code>{pathname}</code> is not a page in this app.
      </p>
      <p>
        <Link to={libraryHref()}>Go to the library</Link>
      </p>
    </section>
  );
}
