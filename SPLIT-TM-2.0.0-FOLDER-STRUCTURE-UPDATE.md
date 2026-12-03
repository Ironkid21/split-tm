# Split TM 2.0.0 — Output Folder Structure Update

## Scope
This is a targeted output-path change. Existing output combination logic, file exporters, selection logic, and UI are unchanged.

## Resulting hierarchy

```text
Output/
└── {Format}/
    └── {Approval Status}/   # only when Approval Status = Separate Files
        └── {Brand}/         # only when Brand = Separate Files
            └── Output Files
```

- Format folder names: `Excel`, `TMX`, `CSV`, `Markdown`.
- Approval Status folder is added only when `approvalMode` is `separate`.
- Brand folder is added only when `brandMode` is `separate`.
- Project, language, and market are not directory levels. Existing filename generation remains unchanged.
- Directories are created only after a non-empty output combination has been selected and a file is about to be written.
- Failed runs remove the newly created run directory and its partial output.

## Files changed

- `split-tm/src/engine/processor.ts` — output directory resolution and lazy directory creation.
- `split-tm/tests/run.test.ts` — updated expected format folder.
- `split-tm/tests/brandOutput.test.ts` — updated expected brand folder location.
- `split-tm/tests/languages.test.ts` — updated expected format folder location.
- `split-tm/tests/outputConfiguration.test.ts` — updated multi-format folder expectations.
- `split-tm/tests/outputFolderStructure.test.ts` — new coverage for all four conditional folder combinations.
- `split-tm/CHANGELOG.md` — enhancement entry.

No UI, exporter, file-combination, or selection implementation was changed.

## Validation status

The source changes and folder-path logic were inspected, and lightweight structural sanity checks passed. Full Vitest/typecheck/build validation was not run in this environment because project dependencies are not installed. Run `npm ci` followed by `npm run verify` and `npm run build` before packaging.
