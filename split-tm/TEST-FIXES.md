# CI test fixture correction — output configuration

## Latest CI failure

`tests/outputConfiguration.test.ts` expected the review/B output to be inside the `de-DE` source-language directory, but the generated output was under `en-GB`.

## Root cause

The test's original single TMX fixture declared `srclang="en-GB"` in its header but placed the second translation unit's German text (`de-DE`) before its English text (`en-GB`). TMX declares the source language at the document header level. The parser therefore correctly interpreted `en-GB` as the source language for both units, and the output path was correct for that malformed fixture.

## Correction

The output-configuration test now uses two valid TMX documents:

- `english.tmx` declares `srclang="en-GB"` and contains an English-to-French unit.
- `german.tmx` declares `srclang="de-DE"` and contains a German-to-English unit.

Both are loaded into the same dataset and processed in one run. The assertions continue to verify the intended hierarchy:

`Format → Approval Status → Brand → Source Language → Output Files`

No production code was changed for this failure because the parser's use of the TMX header source language is correct.

## Validation

The supplied GitHub Actions run had 82 passing tests and this one failing test. A local dependency installation was attempted, but could not complete because the package registry was unreachable and the required `zip-stream` package was not present in the local npm cache. The corrected test therefore still needs a fresh CI run to confirm the full suite.
