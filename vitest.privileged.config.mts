import { defineConfig } from "vitest/config";

// Kept out of the local default suite: creating a Windows file symlink requires privilege.
// An absent test file is an error (Vitest's default: passWithNoTests is false).
export default defineConfig({
  test: {
    include: ["tests-privileged/backupPackageSymlink.test.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 30000,
    passWithNoTests: false,
  },
});
