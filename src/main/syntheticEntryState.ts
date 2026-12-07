/** Process-local signal set only by the synthetic package's entry before main is loaded. */
export const SYNTHETIC_VALIDATION_FLAVOR = "synthetic-validation-20261207";
let verified = false;

export function enterSyntheticValidation(isPackaged: boolean, readMetadata: () => string, loadMain: () => void): void {
  if (verified || !isPackaged) throw new Error("Synthetic validation entry refused");
  const metadata: unknown = JSON.parse(readMetadata());
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      (metadata as { alzabtFlavor?: unknown }).alzabtFlavor !== SYNTHETIC_VALIDATION_FLAVOR) {
    throw new Error("Synthetic validation metadata refused");
  }
  verified = true;
  loadMain();
}

export function isVerifiedSyntheticEntry(): boolean { return verified; }

/** These policies do not establish an isolated profile or operating-system boundary. */
export function effectiveUserDataOverride(syntheticEnvironment: boolean, syntheticEntry: boolean, requested: string | undefined): string | undefined {
  return syntheticEnvironment || syntheticEntry ? undefined : requested;
}
export function allowPackagedAutostart(isPackaged: boolean, ownerPreview: boolean, syntheticEntry: boolean): boolean {
  return isPackaged && !ownerPreview && !syntheticEntry;
}
