// The catalogue SYSTEM vocabulary, and the client's mirror of the server's
// canonicaliser.
//
// A system is WHAT a project's contents are compatible with, which is a
// different fact from the maker (`creator` — WHO the files are from) and from a
// tag (the operator's own shorthand). It is MULTI-VALUED: one system can carry
// two makers, so the two facts cannot be one field.
//
// The server owns the vocabulary and the vocabulary is PER LIBRARY: `GET /systems`
// serves the systems THIS library confirmed (rows in its `system` table, added and
// edited in Review → Makers & Systems) plus the folded aliases the write path
// folds. A fresh install serves an empty set, because nobody has told that library
// what it holds — so this client must render "no suggestions" rather than assume
// any name exists. Nothing here is a hand-written copy of a vocabulary.

import { authHeaders } from "../auth";
import { apiBase } from "./baseUrl";
import { UnauthorizedError, readErrorMessage } from "./http";

/** The served vocabulary: the confirmed display names, and every folded spelling
 *  the write path folds (canonical keys and the operator's aliases) mapped to the
 *  display name. */
export type SystemsVocabulary = {
  canonical: string[];
  aliases: Record<string, string>;
};

/** What the dialog suggests when the vocabulary could not be read: no
 *  suggestions rather than no dialog. A systems field that blocks its own edit
 *  surface because one read failed would be worse than a plain text box. */
export const EMPTY_VOCABULARY: SystemsVocabulary = { canonical: [], aliases: {} };

/**
 * Reads the declared vocabulary. A malformed body is {@link EMPTY_VOCABULARY}
 * rather than a throw for the reason above: the vocabulary only feeds
 * suggestions, so its absence must never be able to block the dialog.
 */
export async function getSystems(): Promise<SystemsVocabulary> {
  const res = await fetch(`${apiBase()}/systems`, { headers: authHeaders() });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to read the system vocabulary"));
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return EMPTY_VOCABULARY;
  }
  const canonical = (body as { canonical?: unknown } | null)?.canonical;
  const aliases = (body as { aliases?: unknown } | null)?.aliases;
  if (!Array.isArray(canonical) || aliases === null || typeof aliases !== "object") {
    return EMPTY_VOCABULARY;
  }
  const names = canonical.filter((entry): entry is string => typeof entry === "string");
  const folded: Record<string, string> = {};
  for (const [key, value] of Object.entries(aliases as Record<string, unknown>)) {
    if (typeof value === "string") folded[key] = value;
  }
  return { canonical: names, aliases: folded };
}

/** Trim and collapse internal whitespace; a non-string is never a value. Exactly
 *  the server's `systems.tidy`, so the two agree about what a value IS. */
export function tidySystem(value: string): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ");
}

/**
 * THE client-side mirror of `systems.canonicalise_systems` on the server: tidy
 * each entry, skip blanks, fold a declared alias to its canonical name, keep
 * anything else exactly as tidied, dedupe case-insensitively keeping the first,
 * and preserve the order the operator stated.
 *
 * It exists ONLY to PREVIEW the spelling that will be stored — what the axis
 * calls "no silent normalisation", so the operator sees an alias they typed
 * (`grim grid`) become the display name they chose (`GrimGrid`) before saving.
 * The server remains the authority and re-canonicalises every write: this
 * function must never be trusted to decide what is stored, and a response's
 * systems are never run through it.
 */
export function canonicaliseSystems(
  values: readonly string[],
  vocabulary: SystemsVocabulary,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    const text = tidySystem(entry);
    if (text === "") continue;
    const folded = text.toLowerCase();
    const emitted = vocabulary.aliases[folded] ?? text;
    const key = emitted.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(emitted);
  }
  return result;
}
