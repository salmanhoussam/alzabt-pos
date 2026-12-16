/**
 * MI-01 R6 scale benchmark config: the repo's OWN vitest config with only `include` REPLACED (not
 * merged: mergeConfig concatenates arrays and would pull in the whole suite) and the test budget raised,
 * the benchmark being one long test. The default suite is untouched.
 */
import base from "../../vitest.config.mts";

export default { ...base, test: { ...base.test, include: ["validation/mi01-r6/merchantMemoryScale.test.ts"], testTimeout: 3_600_000 } };
