import type { ReactElement } from "react";

import { BRAND_MARK, BRAND_NAME } from "../lib/brand";
import { libraryHref } from "../lib/route";
import Link from "./Link";

/**
 * The one wordmark: the name as text, its single letter in a mark. The mark is
 * `aria-hidden`, so the link's accessible name is exactly "Curiarium".
 */
export default function Wordmark(): ReactElement {
  return (
    <Link to={libraryHref()} className="brand">
      <span className="brand-mark" aria-hidden="true">
        {BRAND_MARK}
      </span>
      <span>{BRAND_NAME}</span>
    </Link>
  );
}
