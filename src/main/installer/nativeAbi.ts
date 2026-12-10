/**
 * WP-I1 (preparation, NOT wired): native ABI deployment check. The packaged application must carry a manifest of every
 * native module built FOR THIS Electron (runtime, NODE_MODULE_VERSION, platform, arch, SHA-256). At start, before any
 * native module loads, the observed files are compared with the manifest; any mismatch refuses to start (maintenance)
 * instead of crashing mid-operation or loading a Node-ABI build. Pure logic: hashing and reading are the caller's.
 */
export interface NativeManifestEntry {
  readonly module: string; readonly file: string; readonly sha256: string;
  readonly runtime: "electron" | "node"; readonly runtimeVersion: string; readonly abi: string; readonly platform: string; readonly arch: string;
}
export interface RuntimeFacts { readonly electron?: string; readonly node: string; readonly modules: string; readonly platform: string; readonly arch: string }
export interface AbiCheck { readonly ok: boolean; readonly problems: ReadonlyArray<string> }
export function checkNativeAbi(manifest: ReadonlyArray<NativeManifestEntry>, runtime: RuntimeFacts, observed: Readonly<Record<string, string>>): AbiCheck {
  const problems: string[] = [];
  if (manifest.length === 0) problems.push("the native manifest is empty");
  const files = new Set<string>();
  for (const m of manifest) {
    if (files.has(m.file)) problems.push(`${m.file}: listed twice`); files.add(m.file);
    if (!/^[0-9a-f]{64}$/.test(m.sha256)) problems.push(`${m.file}: malformed sha256 in the manifest`);
    if (runtime.electron ? m.runtime !== "electron" || m.runtimeVersion !== runtime.electron : m.runtime !== "node" || m.runtimeVersion !== runtime.node)
      problems.push(`${m.file}: built for ${m.runtime} ${m.runtimeVersion}, running ${runtime.electron ? `electron ${runtime.electron}` : `node ${runtime.node}`}`);
    if (m.abi !== runtime.modules) problems.push(`${m.file}: NODE_MODULE_VERSION ${m.abi} != ${runtime.modules}`);
    if (m.platform !== runtime.platform || m.arch !== runtime.arch) problems.push(`${m.file}: ${m.platform}-${m.arch} != ${runtime.platform}-${runtime.arch}`);
    const seen = observed[m.file];
    if (seen === undefined) problems.push(`${m.file}: missing from the package`);
    else if (seen !== m.sha256) problems.push(`${m.file}: hash differs from the manifest`);
  }
  for (const f of Object.keys(observed)) if (!files.has(f)) problems.push(`${f}: a native file not in the manifest`);
  return { ok: problems.length === 0, problems };
}
