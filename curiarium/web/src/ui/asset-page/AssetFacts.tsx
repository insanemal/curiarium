import { useId, type ReactElement, type ReactNode } from "react";

// Domain modules, never the `../../lib/api` barrel: App's own suites replace
// that barrel with a fixed object, and a named import the mock lacks throws
// "No export is defined on the mock" in files outside this ticket's touch-set.
import type { Asset } from "../../lib/api/assets";
import type { Folder } from "../../lib/api/folders";
import { fileKindLabel } from "../../lib/assetKinds";
import { folderPath } from "../../lib/folderTree";
import { formatBytes, formatBytesExact } from "../../lib/format";
import { folderHref, projectsHref, unfiledHref } from "../../lib/route";
import { formatMissingSince } from "../asset-grid/assetGridMeta";
import { filesScope } from "../filesScope";
import Link from "../Link";
import { formatUnknown } from "../primitives/unknown";

/**
 * One labelled fact.
 *
 * `parsed` decides which half of the panel the row belongs to, and the marker
 * is an ATTRIBUTE rather than a class name: "what a person entered" and "what
 * the app read out of the file" are claims about provenance, so a test (or a
 * reader of the DOM) must be able to tell them apart without knowing this
 * file's styling. The human half is `AssetDetailsEditor`'s, so every row here
 * is parsed - the prop stays because the marker, not the caller's mood, is the
 * contract.
 */
function FactRow({
  label,
  children,
  parsed = false,
}: {
  label: string;
  children: ReactNode;
  parsed?: boolean;
}): ReactElement {
  return (
    <div
      data-asset-fact={parsed ? undefined : ""}
      data-asset-parsed={parsed ? "" : undefined}
      className="contents"
    >
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The API's `created_via` set, said as a person says it.
 *
 * The raw enum is a column name, not a sentence, and "Library scan" is what the
 * row's door is called in the UI; an unknown or absent value goes through
 * `formatUnknown` instead of inventing a label for a door this build does not
 * know.
 */
export function addedViaLabel(via: string | null | undefined): string {
  switch (via) {
    case "upload":
      return "Upload";
    case "link-import":
      return "Link import";
    case "zip-import":
      return "ZIP import";
    case "mount-import":
      return "Mounted folder import";
    case "scan":
      return "Library scan";
    case "system":
      return "System";
    default:
      return formatUnknown(via);
  }
}

/**
 * The inspector's File section, plus the one line about licence and source.
 *
 * These are the facts about the file itself - what the app read, and what the
 * library recorded about where it came from - and they are all READ-ONLY. The
 * rows a person can edit (name, designer, notes, tags) live in
 * `AssetDetailsEditor`, and the split is structural: an element carries
 * `data-asset-parsed` here or `data-asset-fact` there, never both, because "the
 * app read this" and "a person typed this" are different claims.
 *
 * The size states both forms: the rounded one a reader scans, and the exact
 * byte count beside it, because "5.2 MB" cannot tell 5,423,279 from 5,199,999
 * when a scan is being reconciled.
 *
 * WHERE LICENCE AND SOURCE LIVE is deliberately a one-line sentence rather than
 * a block: `Asset`/`AssetOut` have no licence/licence_url/source_url/description
 * column at all - those are PROJECT columns, and there is no asset->projects
 * reverse read - so the honest answer is that fact plus a link to the Projects
 * destination. It never invents a value and never renders a blank.
 *
 * ATTRIBUTION IS THE SERVER'S, VERBATIM. `created_by` is rendered exactly as the
 * server sends it, and a null becomes `formatUnknown`'s "Not set". It is never
 * the string `local`, and this component reads no session identity at all (no
 * `useSessionRole`, no stored username). With auth disabled `require_auth`
 * returns None, so an uploaded asset is written `created_by = NULL`
 * (`asset_service.py`), while an OPERATION is written `submitted_by = "local"`
 * from the audit context: the two attribution columns disagree, so a client
 * that guessed "local" for a file would be lying about who added it. The
 * operations queue's own `identity.username ?? ""` assumption is a separate bug
 * and must not be copied here. `created_via` gets the same discipline, said
 * through `addedViaLabel` above.
 */
export default function AssetFacts({
  asset,
  folders,
}: {
  asset: Asset;
  folders: readonly Folder[];
}): ReactElement {
  const fileHeadingId = useId();
  const licenceHeadingId = useId();

  // `filesScope` is the one namer of the library root, and the last `folderPath`
  // segment names a folder the same way the trail does. An id the fetched list
  // does not carry falls back to `filesScope`'s "this folder": the folder is
  // real, this page just cannot name it.
  const path = folderPath(folders, asset.folder_id ?? null);
  let folderLink: ReactElement;
  if (asset.folder_id === null || asset.folder_id === undefined) {
    folderLink = (
      <Link to={unfiledHref()}>{filesScope({ folderId: null, unfiled: true, folders }).label}</Link>
    );
  } else {
    const name =
      path[path.length - 1]?.name ??
      filesScope({ folderId: asset.folder_id, unfiled: false, folders }).label;
    folderLink = <Link to={folderHref(asset.folder_id)}>{name}</Link>;
  }

  return (
    <div>
      <section className="inspector-sec" aria-labelledby={fileHeadingId} data-asset-parsed-block="">
        <div className="sec-head">
          <h2 id={fileHeadingId}>File</h2>
        </div>
        <dl className="kv">
          <FactRow parsed label="Filename">
            <span className="font-mono">{asset.filename}</span>
          </FactRow>
          <FactRow parsed label="Kind">
            {fileKindLabel(asset)}
          </FactRow>
          <FactRow parsed label="Size">
            {formatBytes(asset.size)}{" "}
            <span className="text-subtle">({formatBytesExact(asset.size)})</span>
          </FactRow>
          <FactRow parsed label="Folder">
            {folderLink}
          </FactRow>
          <FactRow parsed label="Path">
            <span className="font-mono text-subtle">{formatUnknown(asset.storage_path)}</span>
          </FactRow>
          <FactRow parsed label="Added via">
            {addedViaLabel(asset.created_via)}
          </FactRow>
          <FactRow parsed label="Added by">
            {formatUnknown(asset.created_by)}
          </FactRow>
          {/* Only when the file IS missing: absence is the normal case, and a
              row reading "not missing" on every healthy asset would be noise. */}
          {asset.missing_since && (
            <FactRow parsed label="Missing since">
              {formatMissingSince(asset.missing_since)}
            </FactRow>
          )}
        </dl>
      </section>

      <section
        className="inspector-sec"
        aria-labelledby={licenceHeadingId}
        data-asset-project-facts=""
      >
        <div className="sec-head">
          <h2 id={licenceHeadingId}>Licence &amp; source</h2>
        </div>
        <p className="text-xs text-muted">
          Recorded on projects, not on single files.{" "}
          <Link to={projectsHref()} className="underline underline-offset-2">
            Browse projects
          </Link>
        </p>
      </section>
    </div>
  );
}
