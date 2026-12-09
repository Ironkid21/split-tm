# Split TM — Source Language Folder Update

## Behaviour

Every generated output file is now placed inside a folder named after its source language.

The output hierarchy is:

```text
Output/
└── {Selected Format}/
    └── {Approval Status}/   (only when Approval Status = Separate)
        └── {Brand}/         (only when Brand = Separate)
            └── {Source Language}/
                └── Output Files
```

- A separate source-language folder is created for every source language that has matching output records.
- In **Combined** market mode, one file is generated per source language and contains that source's selected target languages.
- In **Individual** market mode, each source-target pair is exported as its own file inside that source language's folder.
- Target languages are not created as folder levels.
- Project folders and market folders are not created.
- Existing format, approval-status, and brand folder rules remain conditional as before.

## Files changed

- `split-tm/src/engine/processor.ts`
- `split-tm/tests/outputFolderStructure.test.ts`
- `split-tm/tests/brandOutput.test.ts`
- `split-tm/tests/run.test.ts`
- `split-tm/tests/languages.test.ts`
- `split-tm/tests/outputConfiguration.test.ts`

The dependency lockfile and production dependencies were not changed.
