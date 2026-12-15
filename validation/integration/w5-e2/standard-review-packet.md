# W5 E2-A — Standard unpacked preflight / independent review packet

Status: STATIC PREFLIGHT COMPLETED; PACKAGING NOT ADMITTED.
Exact executable source remains C5 c3eefa2c80d8c22364af7343dde629327beb4844 (tree 46954b7590993e8792cbc6eb039b4f12561f958f). This documentation successor does not change that executable source or confer any authorization. Review predecessor f0b9c7110f079d433089024fb1a2772255b5fa76. Recommended scope for a future admission: Standard x64, unpacked only, in a disposable approved environment, without launch, installer, signing, publication or merchant data. Owner and independent reviewer must approve scope before packaging. Preview, Early Access, Synthetic and Trial are outside this proposed E2 run.

## Evidence reused

C5 run 49578230676, artifact 16901125476 SHA-256 be13c04114f682c311c2c6efb838e35afe4e29f944abf939afd2f62693dbff68; compiled artifact 16901330336 SHA-256 44fad51eaa386ef079365405f82ce79b2eebd8cf91e8748ddcc8b8888f9640c1. Both archives rechecked locally; exact 329-file path, size and SHA-256 manifest verified. 4232 passed, seven skips, 321 files; three additional mocked Trial cases. No new Vitest execution in this review; no claim of independent review.

## Static declared Standard payload projection

From current package.json blob bcf36d94a5641073f38fdbdc8cb1fad7f77867f6 and verified C5 dist: 281 included and 48 excluded files (24 explicit basename exclusion pairs). This is a declared-rule projection, not a run of the actual builder matcher. Local read-only TypeScript 5.8.3 parser (not the project's locked 5.9.3 compiler) parsed the 138 included CommonJS .js files under dist/main with zero syntax diagnostics. Counted 408 literal require call sites. Zero unresolved relative literal require targets among the compiled file inventory; nine resolve to excluded Demo modules, all in dist/main/main/main.js.

| Compiled line | Excluded target | Context to verify |
| --- | --- | --- |
| 788 | demoPreviewPorts | registerIpc demo branch, syntheticBuildAllowed guard |
| 827 | demoDevMain | syntheticBuildAllowed startup branch |
| 917 | demoDevMain | registerSyntheticLifecycle, requires syntheticEnvironment and allowed build |
| 926 | demoRuntime | startSyntheticTill, caller reachability must be verified |
| 952, 984 | demoJourneyProbe | syntheticEnvironment branches inside startSyntheticTill |
| 1262 | demoProfile | entryState callback after syntheticEnvironment check |
| 1282, 1284 | demoDevMain / demoJourneyProbe | syntheticEnvironment and syntheticBuildAllowed branch |

No nonliteral direct require calls were seen by this narrow scan. It does NOT resolve require aliases, createRequire, dynamic import, runtime path creation, worker assets, renderer bundle imports, or arbitrary call-graph reachability. Included files alone do not prove entry isolation. Review these conditions against Standard packaged metadata and actual ASAR before relying on them. Standard projects the held Trial entry and other non-Standard entry modules; explicit final payload policy/reachability review remains open. No exclusions changed.

## Declared production dependency graph (lockfile analysis)

Lock blob 4f9001452ed7e79cda0a1fa2213d83bcb544c660; locked SHA-256 reference 03ce0d490009c99ef7b574a528d30153f589b93b47d954badfce1a9b3e4731c5. Static traversal from five root production dependencies, following dependencies and optionalDependencies with Node-style ancestor package path resolution and Windows x64 os/cpu filters: 22 reachable non-root package paths, no missing declared dependency edges, no excluded platform edge in this traversal. Peer requirements recorded separately; not a resolver or actual installed tree.

| Package path (under node_modules) | Version |
| --- | --- |
| @tesseract.js-data/ara | 1.0.0 |
| @tesseract.js-data/eng | 1.0.0 |
| @types/emscripten | 1.41.6 |
| better-sqlite3 | 13.0.3 |
| bmp-js | 0.1.0 |
| idb-keyval | 6.3.0 |
| is-electron | 2.2.2 |
| is-url | 1.2.4 |
| node-addon-api | 8.9.2 |
| node-fetch | 2.7.0 |
| opencollective-postinstall | 2.0.3 |
| regenerator-runtime | 0.13.11 |
| tagged-tag | 1.0.0 |
| tesseract.js | 5.1.1 |
| tesseract.js-core | 5.1.1 |
| tr46 | 0.0.3 |
| wasm-feature-detect | 1.6.1 |
| webidl-conversions | 3.0.1 |
| whatwg-url | 5.0.0 |
| zlibjs | 0.3.1 |
| zxing-wasm | 3.1.5 |
| zxing-wasm/node_modules/type-fest | 5.10.0 |

Tesseract.js hasInstallScript is true in this closure. Peer declarations: node-fetch -> encoding ^0.1.0; zxing-wasm -> @types/emscripten >=1.39.6. Peer resolution, secondary download provenance, native prebuild selection and final builder pruning remain open; no claim of a 22-package packaged app. Direct literal external non-builtin requests in scanned JS are electron, better-sqlite3, zxing-wasm/reader and zxing-wasm/writer. OCR resources and indirect module loading require separate effective verification.

## Independent reviewer decision checklist

1. Verify exact C5 source/tree and both archives, full report identity and seven known skips; compare the 23-path cumulative candidate delta from W4, including changed workflow paths and held Trial entry. Do not count repeats as new tests.
2. Assess Standard implicit GUID continuity (derived 069d885f-7fe3-5e70-89af-9c43433003b5; historical installed registry still unverified). Preserve current implicit identity. Assess the two remaining strict identity findings; do not weaken the validator.
3. Review nine Demo references and all flavor entry reachability, metadata, output isolation, lock and effective file selection. Decide whether additional source changes are required before Standard unpacked admission. Record Trial stale non-installed smoke path as an open held-route defect.
4. Approve exact environment, package tarballs, secondary builder inputs and provenance; assess extraction tools actually used, native module ABI and payload dependency closure. Earlier Node native load and NSIS extractor probes are not Electron-runtime or builder-selected-tool evidence.
5. Audit workflow trigger, permissions and unchanged Stage B inventory guard. Independent approval and owner approval are required to change any relevant hold; no pin changes in this packet.
6. For future approved Standard E2: bind exact source and compile manifest, use fresh isolated output, record actual effective config/tool inputs, inspect packaged metadata, ASAR members and unpacked native/assets without launching. Refuse installer/signing/publish and unrelated flavor paths. E3/E4 verify actual bytes and dependency layout; E5 runtime requires distinct A1/A2 admission.
7. Provide a finding-by-finding verdict (ACCEPTED / FIX REQUIRED / NOT PROVEN), exact evidence refs, and scope of any approval. If any prerequisite is missing, keep packaging held.

The S1 runtime README (blob 2e54d4220df4964c1d95a86a3e200394ac0f9f2f) explicitly does not authorize runtime or packaging, and the Stage B workflow (blob ec106550aacbaa23ccd6643b6232ae2d3b51a857) retains its unconditional hold. No real VM, Electron app, builder, NSIS or installer was run by this review. No new runtime authorization. Independent review still pending.
