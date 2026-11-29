/** Everything the library accepts, in one place: the pickers' `accept` list
 *  used to be duplicated between the header bar and the project attacher. */
export const UPLOAD_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.bmp,.gif,.svg,.stl,.step,.stp,.3mf,.lbrn,.lbrn2,.zip";

/** A zip-only picker: the member choice happens in the shared prompt. */
export const ZIP_ACCEPT = ".zip";

/**
 * `webkitdirectory`/`directory` are not React props, so the folder picker is
 * turned into a directory browser on the node itself.
 */
export function applyDirectoryAttributes(input: HTMLInputElement | null): void {
  if (!input) return;
  input.setAttribute("webkitdirectory", "");
  input.setAttribute("directory", "");
}
