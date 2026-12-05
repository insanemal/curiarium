import { FileQuestion } from "lucide-react";
import type { ReactElement } from "react";

import { BRAND_NAME } from "../lib/brand";
import { libraryHref } from "../lib/route";
import Link from "./Link";
import Empty from "./primitives/Empty";
import PageHeader from "./primitives/PageHeader";

/**
 * What an address this app cannot parse renders: the pathname it was given,
 * verbatim, and one way back. No suggestions list - the app has no idea what the
 * operator meant, and a guess is worse than an honest "not a page". The pathname
 * is rendered as text inside `<code>`, never as markup.
 *
 * The hint is keyed on what the operator actually typed, because a suggestion
 * has to be TRUE for the address in hand. Measured against the production
 * bundle over the repo's own nginx config: `/assets/<x>` is answered by nginx's
 * `location /assets/` with a raw 404 and never reaches this page, so prose about
 * `/assets/…` would be unreachable advice. What does land here is a pathname of
 * exactly `/asset` (no id) and any unparseable one, so only the singular/plural
 * asset shapes get the sentence about where asset pages live; `/wibble` gets
 * the plain one. Never both, never a menu of guesses.
 *
 * The title is the destination's `h1`, owned by `PageHeader` like every other
 * screen's: this page is a destination too, so it has exactly one heading and
 * the header's focus contract applies to it. No trail, no command, no meta -
 * there is nothing above, beside or to do on an address that is not a page.
 */
export default function NotFound({ pathname }: { pathname: string }): ReactElement {
  const hint = assetHint(pathname);

  return (
    <section className="not-found">
      <PageHeader title="Not found" />
      <Empty
        icon={FileQuestion}
        // The parseable <code> is the point, so the bold line is rendered as the
        // primitive's own title slot content rather than through `title` (which
        // is a string and would flatten the element to one text node).
        title=""
        action={<Link to={libraryHref()}>Go to the library</Link>}
      >
        <p className="t">
          Nothing at <code>{pathname}</code>
        </p>
        <p>
          This address isn’t a page in {BRAND_NAME}.
          {hint === null ? "" : ` ${hint}`}
        </p>
      </Empty>
    </section>
  );
}

/**
 * The one sentence that is true for this address, or nothing.
 *
 * `/asset` with no id is the trap the route parser answers with `notFound`; the
 * plural is the same mistake one keystroke over. Every other pathname - the
 * common case, a typo or a stale bookmark - gets no suggestion at all.
 */
function assetHint(pathname: string): string | null {
  const assetShaped =
    pathname === "/asset" || pathname === "/assets" || pathname.startsWith("/assets/");
  return assetShaped ? "Asset pages live at /asset/<id>." : null;
}
