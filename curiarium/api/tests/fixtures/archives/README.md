# Archive reader fixtures

`sample-rar5.rar` is **our own bytes**. It was not produced by `unrar`, WinRAR or
7-Zip: it is the output of the hand-written encoder `rar5_bytes()` in
`curiarium/api/tests/test_archive_readers.py` (a main header block, one file-header
block per member with its CRC32, then the stored data, then the end-of-archive
block), checked in as a small binary so a real RAR5 file exists in the tree. RAR4 is
**synthesised in-test** by the same module's `rar4_bytes()`: a marker block, a main
header and one file header per member with CRC32s, stored (not compressed).

`sample-7z.7z` is the one fixture in this directory that an extractor produced, and
it is recorded here because that is a fact a reader should not have to guess at. It
was authored ONCE, by hand, at authoring time:

```console
$ cd src && /usr/bin/7z a -t7z -bso0 -bsp0 sample-7z.7z README.txt models/part.stl __MACOSX/._part.stl
```

- tool: `7-Zip 26.06 (x64)` (Copyright (c) 1999-2026 Igor Pavlov, 2026-11-06);
- `src/README.txt` is 72 bytes of prose, `src/models/part.stl` is a 126-byte ASCII
  STL (`solid part` …), and `src/__MACOSX/._part.stl` is a 24-byte AppleDouble-shaped
  sidecar so the junk predicate has something to refuse;
- the result is 389 bytes, sha256
  `f62ae41a209f517bc9fcc87ece2729a6840e35d5d12d41d05ced8cdbf1407e20`.

**No test invokes an extractor.** The suite reads this file only through
`proposal_engine.open_archive()` / `open_archive_stream()`, which runs the one binary
`shutil.which("bsdtar")` returns — never `7z`, never `unrar`, never `shell=True`. A
committed fixture is not a test invoking an extractor, and the point of checking the
bytes in is that `py7zr` is an OPTIONAL dependency: a host without it must still be
able to test the `.7z` path. Where a test needs a `.7z` this file is copied and its
own members are asserted, so a corrupted binary is a red rather than a silently
different archive.

The same rule covers a `.7z` a test wants to be *unreadable*: a truncated copy of
this file, made in a temp directory, is the refusal case.

The tests read both RAR fixtures through `proposal_engine.open_archive()` and
`bsdtar` (version 3.8.11 was used to prove the synthesis and the escaping rules).
`unrar` is never invoked; the engine has no RAR decoder of its own and deliberately
runs no extractor other than `bsdtar`.
