import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";

/**
 * Read-only precheck before asking Electron to use the parent as its lock
 * namespace. The admission path performs its own checks again under the lock.
 * This is not an OS ownership check or a handle-bound path lease.
 */
export function validateEarlyAccessLockParent(path: string): string {
  if (!isAbsolute(path)) throw Error("Early Access lock parent refused");
  const full = resolve(path);
  let cursor = parse(full).root;
  for (const component of full.slice(cursor.length).split(/[\\/]+/).filter(Boolean)) {
    cursor = join(cursor, component);
    const stat = lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Early Access lock path refused");
  }
  if (resolve(realpathSync(full)).toLowerCase() !== full.toLowerCase())
    throw Error("Early Access lock path refused");
  return full;
}
