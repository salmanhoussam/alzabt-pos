/**
 * Held Early Access preparation. This permits a single fresh profile creation,
 * not a restart or adoption. The caller must independently establish that the
 * supplied parent is the current Windows user's intended app-data directory.
 * Path checks are not atomic against concurrent same-user replacement.
 */
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";

export const EARLY_ACCESS_PROFILE = "Alzabt-POS-Early-Access-20261207";

function ordinaryCanonicalDirectory(path: string): string {
  if (!isAbsolute(path)) throw Error("Early Access profile parent refused");
  const full = resolve(path);
  let cursor = parse(full).root;
  for (const component of full.slice(cursor.length).split(/[\\/]+/).filter(Boolean)) {
    cursor = join(cursor, component);
    const stat = lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Early Access path refused");
  }
  if (resolve(realpathSync(full)).toLowerCase() !== full.toLowerCase()) throw Error("Early Access path refused");
  return full;
}

/**
 * Never opens a database or repairs a pre-existing directory. Once it succeeds,
 * a second call fails, including after a partial initialization or crash.
 */
export function createFreshEarlyAccessProfile(parent: string): string {
  const safeParent = ordinaryCanonicalDirectory(parent);
  const profile = join(safeParent, EARLY_ACCESS_PROFILE);
  mkdirSync(profile); // non-recursive, exclusive: EEXIST always refuses
  ordinaryCanonicalDirectory(profile);
  return profile;
}
