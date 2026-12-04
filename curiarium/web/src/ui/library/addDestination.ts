/**
 * Where an Add files pick lands, and what the dialog calls it.
 *
 * The dialog states its destination in a sentence ("Adding to Engineering."), so
 * the destination is a value with a label rather than two loose props. A project
 * destination carries the project's id because the library source adds
 * MEMBERSHIP (`POST /project/{id}/assets`) rather than bytes, and the attacher
 * needs the name for its own confirmations.
 */
export type AddDestination = {
  /** The library folder a pick uploads into; null for the library root. */
  folderId: string | null;
  /** What the dialog calls the destination. */
  label: string;
  /** Set for a project destination: the library source is offered, and a pick
   *  joins the project instead of landing in a folder. Absent (or null) for every
   *  Library destination, which is why it is optional: a `{folderId, label}` pair
   *  from `filesScope` is a destination too. */
  project?: { id: string; name: string } | null;
};

/** The library's own scopes: the root, a folder, or the Unfiled row. */
export function libraryDestination(folderId: string | null, label: string): AddDestination {
  return { folderId, label, project: null };
}

/**
 * A project destination.
 *
 * `folderId` is null because adding to a project uploads into the library root
 * first and then records membership - the project is not a folder, and saying
 * otherwise would put the bytes somewhere nobody chose.
 */
export function projectDestination(projectId: string, projectName: string): AddDestination {
  return {
    folderId: null,
    label: projectName,
    project: { id: projectId, name: projectName },
  };
}
