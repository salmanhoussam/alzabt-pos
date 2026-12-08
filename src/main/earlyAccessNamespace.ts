/**
 * Cross-generation startup exclusion, finding F-2 (HUSSEIN-P0-STARTUP-EXCLUSION-MAP-20261208):
 * an ordinary entry honours ALZABT_POS_USER_DATA, takes its single-instance lock on its OWN default
 * profile, and would then open whatever the override names. Pointed at an Early Access profile or
 * anchor, it would use that profile without contending with the Early Access lock (a different key).
 *
 * This refuses such an override in THIS generation. It cannot change older ordinary builds; the
 * residual (a deliberate environment variable on an older build) is documented, not solved.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** Every Early Access profile and anchor name, of every generation, starts with this (case-insensitive). */
export const EARLY_ACCESS_NAMESPACE_PREFIX = "alzabt-pos-early-access-";

export interface NamespaceFs {
  exists(path: string): boolean;
  realpath(path: string): string;
}
const nodeFs: NamespaceFs = { exists: existsSync, realpath: (p) => realpathSync.native(p) };

function namesEarlyAccess(path: string): boolean {
  return path.split(/[\\/]+/).some((part) => part.toLowerCase().startsWith(EARLY_ACCESS_NAMESPACE_PREFIX));
}

/**
 * True when the override names an Early Access namespace directly, or reaches one through the
 * operating system (a junction, symbolic link or 8.3 alias on its nearest existing ancestor).
 * Any failure to resolve is treated as a refusal: an override that cannot be checked is not used.
 */
export function overrideTargetsEarlyAccess(requested: string, fs: NamespaceFs = nodeFs): boolean {
  const full = resolve(requested);
  if (namesEarlyAccess(full)) return true;
  try {
    let cursor = full;
    const rest: string[] = [];
    while (!fs.exists(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) return false; // nothing on this path exists; the lexical check above is final
      rest.unshift(basename(cursor));
      cursor = parent;
    }
    return namesEarlyAccess(join(fs.realpath(cursor), ...rest));
  } catch {
    return true;
  }
}
