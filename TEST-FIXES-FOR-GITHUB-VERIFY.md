# Split TM 2.1.0 — GitHub verification test corrections

The uploaded GitHub Actions log shows that `npm ci` completed successfully. The workflow then failed during `npm run verify` because two test expectations were stale relative to the approved behaviour.

1. `tests/brandOutput.test.ts`: Brand Separate now creates `CSV/<Brand>/<Brand>.csv`. The test now checks the three brand directories and the file inside each directory.
2. `tests/engine.test.ts`: A segment with no `changedate` but a valid `creationdate` must be included when it falls within the active date range. The upper-bound test now expects that segment.

No production application code, dependency declarations, lockfile, UI, exporters, output-combination logic, or folder-resolution logic was changed for this test-only correction.

Run from `split-tm/`:

```powershell
npm ci
npm run verify
npm run build
npm run dist:win
```

The updated tests have not been executed in this packaging environment because local dependency installation timed out. The next GitHub Actions run is required to confirm the corrections.
