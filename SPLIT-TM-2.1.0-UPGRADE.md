# Split TM 2.1.0 — Consolidated Upgrade

## Included changes

### 1. Modified Date fallback
- Use a valid TMX `changedate` for each translation unit.
- If `changedate` is missing or invalid, use that unit's `creationdate`.
- If both are missing or invalid, the unit has no usable filter date and is excluded only when a date range is active.
- The date range shown in the UI and the processing log use the same effective date rule.

### 2. Large TMX / 8 GB laptop optimisation
- Translation-unit metadata is stored in chunked typed arrays with interned string and array dictionaries, rather than one JavaScript object per segment.
- Segment text is still streamed from the original TMX/ZIP inputs; it is not kept in the metadata index.
- Filter facets and date bounds are accumulated during scan.
- Scan, preview, filtering and export work run in a dedicated worker thread.
- Preview totals and per-brand totals are computed in one pass.
- Output combination plans are built in one metadata pass; selected formats share a combination plan.
- Large scans periodically yield, and skipped-record samples are capped while the total count is retained.

### 3. Preserved behaviour
- Existing filters and language selection, including All-to-All.
- Existing Brand, Market, Approval Status and Project output combinations.
- Existing Excel, CSV, Markdown and TMX exporters.
- Approved folder hierarchy: Format → optional Approval Status → optional Brand.
- No Project, Language or Market folder levels.
- Existing file naming and collision handling.

## Memory design estimate
The compact fixed-width index stores 9 32-bit fields per translation unit (36 bytes). Approximate fixed index storage, excluding interned metadata dictionaries and normal application/runtime memory:

| Translation units | Fixed-width index |
|---:|---:|
| 12 million | ~412 MiB |
| 24 million | ~824 MiB |
| 36 million | ~1.21 GiB |

These are design estimates, not measured end-to-end RAM benchmarks. Actual memory depends on unique metadata values, number of brands/projects/languages, input ZIPs and selected output combinations. The 8 GB target still needs validation on a representative 8 GB Windows laptop using 12M/24M/36M real datasets.

## Verification
Run from `split-tm/`:

```powershell
npm ci
npm run verify
npm run build
npm run smoke
```

Before release, benchmark peak RAM and elapsed time on a real 8 GB laptop with representative 12M, 24M and 36M segment TMX files. Do not interpret the fixed-index estimate as a benchmark or a guarantee.
