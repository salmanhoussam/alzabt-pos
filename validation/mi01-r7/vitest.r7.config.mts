/**
 * MI-01 R7 validation config: the repo's own vitest config with only `include` REPLACED (same pattern
 * as validation/mi01-r6) — the default suite is untouched.
 */
import base from "../../vitest.config.mts";

export default { ...base, test: { ...base.test, include: ["validation/mi01-r7/*.test.ts"], testTimeout: 3_600_000 } };
