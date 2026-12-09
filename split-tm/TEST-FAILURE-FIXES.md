# Split TM 2.1.0 – GitHub Actions test failure corrections

This update addresses the four failures reported by the 9 December 2026 GitHub Actions run.

## Corrections

1. `tests/brandOutput.test.ts`: assertions now follow the configured hierarchy `Format -> Brand -> Source Language` when brand output is Separate. The test checks brand folders first and the source-language folders beneath each brand.
2. `tests/outputConfiguration.test.ts`: assertions now follow `Format -> Approval Status -> Brand -> Source Language` when both Approval Status and Brand are Separate.
3. `tests/languages.test.ts`: TMX output files are selected by their source-language parent directory. Searching the entire path for a language code was ambiguous because generated filenames also contain selected language codes.
4. `tests/outputFolderStructure.test.ts`: the multi-source fixture now uses two TMX files, each with a header `srclang` matching its translation units. A single TMX document has one header-level source language; the previous fixture incorrectly placed a German-source unit under an English-source header.

## Validation status

- TypeScript syntax transpilation passed for all four modified test files.
- Full `npm ci`, `npm run typecheck`, and `npm test` could not be completed in this environment because npm registry requests failed with `EAI_AGAIN` (DNS/network resolution). No claim is made that the full test suite passes. Run `npm ci` followed by `npm run verify` in GitHub Actions or a network-enabled development environment.
