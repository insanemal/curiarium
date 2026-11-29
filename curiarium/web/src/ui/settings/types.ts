export type Section = "root" | "slicer" | "engraving" | "theme" | "network" | "previews" | "storage" | "imports" | "sessions" | "mfa" | "users";

/** Every section token, so the URL's token can be recognised without a second
 *  list to keep in step. `root` is the Settings menu itself. */
export const SECTIONS: readonly Section[] = [
  "root",
  "slicer",
  "engraving",
  "theme",
  "network",
  "previews",
  "storage",
  "imports",
  "sessions",
  "mfa",
  "users",
];

/** Whether a URL token names a section. Anything else is an unknown section the
 *  screen replaces with `/settings`. */
export function isSection(token: string): token is Section {
  return (SECTIONS as readonly string[]).includes(token);
}
