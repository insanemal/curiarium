# Design: one way in

**Status:** proposed on 2026-12-23. Not built, apart from the fixes listed under
[Already fixed](#already-fixed).

The goal is in [DIRECTION.md](../DIRECTION.md): one person can manage a huge library. So a
download should need one decision from you, and nothing else.

## What happens today

Every route was tried on a throwaway copy on 2026-12-23 (6.48.0).

| Route | Result |
|---|---|
| Copy files into the library, then press Scan | **Works.** The Curator runs afterwards by itself |
| ZIP from a direct link | **Works** |
| Undo of a move, a new project or a link import | **Works** |
| A mounted import folder | Read only when the server starts. Files added later wait for a restart |
| A mounted folder in "reference" mode | Files are listed but never reach Review |
| A file still being copied when it is read | The cut-off copy is kept for good, and looks normal |
| A Printables link | Refused by the site |
| A MakerWorld link | Failed without a cookie. A cookie was not tried |
| A Thingiverse link | Saved a picture instead of the model and said it had worked (pictures are now ignored, but this has not been retried on the live site) |
| One file from a direct link | Saved in `Unassigned/`, where the Curator cannot place it |

Three things cost the most work:

1. **Nothing starts by itself.** Only a scan starts the Curator, and only a person starts a
   scan.
2. **Confirming a maker does not place a single new download.** The Curator wants three
   similar neighbours first, even for a maker you have already confirmed.
3. **The queues go stale** after you confirm a maker or move something, until you run the
   Curator again.

## How it should work

1. **One inbox.** The import area you already set in Settings. A copy, a mount, an upload,
   a link and a ZIP all put files there, each download in its own folder. `Unassigned/` is
   no longer used.
2. **The server looks every few minutes.** No restart and no button. "Scan" stays for when
   you don't want to wait.
3. **A file is taken once it has stopped changing.** Its size and date must be the same on
   two looks in a row. If it changes later, it is read again.
4. **Everything is kept.** Read-me files and archives say who made a model, so they are
   never skipped. Only system junk is, and the result names what was skipped.
5. **The Curator follows by itself**, on just the folders that changed: after an import,
   after you confirm a maker, and after a move.
6. **A maker you have confirmed is enough.** Its name in the folder name, the read-me or the
   source page places one download. The three-neighbour rule stays for names you have not
   confirmed.
7. **One row, one decision.** "Create *Sunken Abbey* under *Vellmoor Forge*." Approving it
   unpacks, creates the project and moves it. One undo reverses all of it. When the maker is
   not known, the project stays at the top level.
8. **Results report what was stored**, never what was asked for. Storing nothing is a
   failure.

Links are a convenience on top. Some sites block servers, and that will keep changing. When
one does, the message says so and tells you to download the file and drop it in the inbox. A
saved cookie is allowed ([ADR 0004](../adr/0004-token-and-cookie-threat-model.md)),
but it is worth building only for a site where one is shown to help.

## Order of work

| Slice | What you get |
|---|---|
| 1 | New files are noticed and curated by themselves; half-copied files are left alone |
| 2 | A confirmed maker places a single download |
| 3 | The queues refresh after you confirm or move |
| 4 | Every route uses the inbox, one folder per download, and nothing is skipped silently |
| 5 | One approval unpacks, creates and moves, with one undo |
| 6 | Links: clear refusals, and saved cookies where they help |

Slices 1 and 2 remove most of the manual work. Slice 2 changes where projects are proposed
to go, so it needs a before-and-after list of every affected row.

## Already fixed

- A picture on a model page is never taken as the model.
- An import that stores nothing fails and says what it refused. It no longer leaves an empty
  project.
- The finished message counts the files that were stored.
- A finished scan no longer offers an Undo that always failed.
