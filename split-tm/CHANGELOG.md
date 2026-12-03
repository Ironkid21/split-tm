## 2.1.0 — Large-TMX performance and date-filter upgrade

- The Modified Date filter now uses each unit's valid TMX `changedate`; when it is missing or invalid, that unit falls back to `creationdate`. Units with neither usable date are excluded only when a date filter is active.
- Replaced the per-translation-unit JavaScript object index with chunked typed-array metadata storage and interned string/array dictionaries. Segment text remains streamed and is not retained in the scan index.
- Facet values and date ranges are accumulated during scanning instead of rescanning all metadata to build the filter panels.
- Moved TMX scanning, filter previews and export processing to a dedicated Node worker thread so heavy workloads do not block Electron's main/UI coordination thread.
- Filter previews calculate overall and per-brand counts in one pass. Output combinations are planned in one metadata pass, and multiple selected formats share each combination's selection plan.
- Large metadata scans yield periodically; skipped-record details are capped in memory while total skipped counts remain accurate.
- Preserved the approved output hierarchy (Format → optional Approval Status → optional Brand), existing file-combination behaviour, filename rules, language handling and exporters.
- Added regression coverage for per-unit date fallback, compact-index chunk boundaries and multi-selection planning.

## 2.0.0 — Modified-date filtering

- Changed the date filter to use the TMX `changedate` (Modified Date) instead of `creationdate` (Creation Date).
- Updated the filter label and available date range to use modified dates.
- Updated the processing log to identify the selected range as a modified-date range.
- Added regression coverage confirming that creation dates are ignored and entries without a modified date do not match a date filter.

## 2.0.0 — Output folder hierarchy refinement

- Added the output directory hierarchy: Format → optional Approval Status → optional Brand.
- Format folders are created only for formats that produce output files.
- Approval Status and Brand folders are conditional on their respective Separate Files settings.
- Project, language, and market remain file-level dimensions only and are never used as directory levels.
- Output directories are created lazily, so empty combinations do not leave empty folders; failed runs clean up the run directory.
- Added regression coverage for all four Approval/Brand folder-mode combinations and multi-format output.

## 2.0.0

### Follow-up fix
- Preserve TMX translation-unit order when asynchronous streaming callbacks complete at different speeds.
- Add a regression test that verifies asynchronous callbacks cannot reorder exported records.

- Split the Select step into a dedicated Filters page and an Output Configuration page; filter choices are retained when navigating Back.
- Added independent Brand, Market, Approval Status and Project output controls, with simultaneous Excel, CSV, Markdown and TMX exports.
- Added a complete output configuration to the run result and completion summary.
- Preserved Unicode letters in generated filename tokens and made filename collision suffixes human-readable (`(2)`, `(3)`, …).
- Corrected empty-source skip accounting for mixed TMX and tabular exports.
- Added async streaming backpressure so large CSV, Markdown and TMX exports do not ignore writable-stream pressure.
- Prevented an earlier file scan from overwriting the result of a newer file selection.
- Updated application version to 2.0.0.

## 1.5.3

- Updated Multiple Market Output panel labels and descriptions to match the requested behaviour.
- Individual Market Files exports one file per selected source-target pair; Single Combined File preserves combined multilingual output.
- Collapsed the long target-market list by default, added a Choose markets / Hide markets control, and removed numeric counts from target-market entries.
- Shows Multiple Market Output when more than one target market is selected.

## 1.5.2

- Added a separate language-market output mode: combined multilingual output or individual bilingual files per source-target pair.
- Individual market filenames include the brand prefix and source/target language codes (for example, `Defender_en-GB_it-IT`).
- Removed selected-brand chips/counts from the brand output selector and aligned brand/language output panels side by side when both apply.

# Changelog

## 1.5.1
- Added Multiple Market Output choices: Individual Market Files and Single Combined File.
- Removed the selected-market list and record counts from the output-mode panel; processing logic remains unchanged.


## 1.5.0
- Version number set to 1.5.0. No functional changes since 0.5.0 (new interface style, Multiple Brand output mode).

## 0.5.0
- **New interface style** (see `DESIGN.md`): stark black, monochrome greys, thin spaced uppercase headlines, 2 px corners, wireframe 3D (cube, globe, grid floor) and a single signal accent used for the main action, the active step and progress.
- Overpass typeface bundled locally (OFL); no network use, content-security policy unchanged apart from `font-src 'self'`.
- Interactive control borders raised to meet WCAG 3:1; reduced-motion respected.
- Behaviour, file formats and the log are unchanged.

## 0.4.0
- **Multiple Brand output mode:** with 2+ Brands selected, choose *Single File* (combined, each unit once) or *Separate Files* (one file per Brand). Works for TMX, Excel, CSV and Markdown; one Run ID and one run folder per run.
- Completion screen lists every generated file with its record count; *Close* button added.
- Log: `Output Mode`, `Output File Count`, `Output File Records` columns (older logs are extended automatically, history kept).
- Failed runs no longer leave partly written files behind.
- Date filter uses the creation date only.
- Platform layer made testable; Windows, macOS and Linux locations covered by tests.

## 0.3.0
- Streaming two-pass engine (index + export), no input copies on disk; multiple source languages, All-to-All, skipped-record logging, CSV formula protection, Developer Tools policy by build channel.

## 0.2.0
- Run management, central processing log, upgrade handling, packaging.

## 0.1.0
- Core engine, filters, four output formats, desktop UI.


## 2.0.0 follow-up fix
- Preserved TMX translation-unit order during asynchronous streaming export to prevent rows from being reordered.
- Added a regression test for delayed asynchronous unit callbacks.
