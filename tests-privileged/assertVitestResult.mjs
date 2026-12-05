// Fail closed if the mandatory Vitest invocation did not report the real test as passed.
import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const files = report.testResults;
const expectedTitle = "rejects a real file symlink in a valid synthetic backup";
const file = Array.isArray(files) && files.length === 1 ? files[0] : undefined;
const checks = file?.assertionResults;
const test = Array.isArray(checks) && checks.length === 1 ? checks[0] : undefined;
if (
  report.success !== true || report.numTotalTests !== 1 || report.numPassedTests !== 1 ||
  report.numFailedTests !== 0 || report.numPendingTests !== 0 || report.numTodoTests !== 0 ||
  file?.status !== "passed" || !file?.name?.replaceAll("\\", "/").endsWith("/tests-privileged/backupPackageSymlink.test.ts") ||
  test?.title !== expectedTitle || test?.status !== "passed"
) {
  throw new Error("Mandatory real file-symlink test was not reported as the sole passing test");
}
console.log("Mandatory real file-symlink test executed and passed");
