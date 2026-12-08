/** Process-local authority from the dedicated packaged entry, not metadata alone. */
export const EARLY_ACCESS_FLAVOR = "early-access-20261207";
let verified = false;

export function enterEarlyAccess(isPackaged: boolean, readMetadata: () => string, prepare: () => void, loadMain: () => void): void {
  if (verified || !isPackaged) throw Error("Early Access entry refused");
  const metadata: unknown = JSON.parse(readMetadata());
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      (metadata as { alzabtFlavor?: unknown }).alzabtFlavor !== EARLY_ACCESS_FLAVOR)
    throw Error("Early Access metadata refused");
  prepare();
  verified = true;
  loadMain();
}
export function isVerifiedEarlyAccessEntry(): boolean { return verified; }
