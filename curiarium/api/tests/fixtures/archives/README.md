# Archive reader fixtures

Both RAR fixtures in this directory are **our own bytes**. Nothing here was produced
by `unrar`, WinRAR or 7-Zip.

- `sample-rar5.rar` is a RAR5 container holding `README.txt` and
  `models/part.stl`. It is the output of the hand-written encoder `rar5_bytes()` in
  `curiarium/api/tests/test_archive_readers.py` (a main header block, one file-header
  block per member with its CRC32, then the stored data, then the end-of-archive
  block), checked in as a small binary so a real RAR5 file exists in the tree.
- RAR4 is **synthesised in-test** by the same module's `rar4_bytes()`: a marker block,
  a main header and one file header per member with CRC32s, stored (not compressed).

The tests read both through `proposal_engine.open_archive()` and `bsdtar` (version
3.8.11 was used to prove the synthesis). `unrar` is never invoked; the engine has no
RAR decoder of its own and deliberately runs no extractor other than `bsdtar`.

7z fixtures are built at test time with `py7zr` (`py7zr.SevenZipFile(path, "w")` +
`writestr(...)`) and are not checked in.
