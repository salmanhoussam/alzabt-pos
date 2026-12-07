/**
 * BUILD PREPARATION ONLY. This configuration deliberately refuses to load.
 * Its identity settings are proposals, not proof of filesystem/registry/process isolation.
 * Do not remove either this barrier or the NSIS !error without a separately reviewed worker,
 * effective generated NSIS script, pre-hook effects, runtime identity and restore holds.
 * Never use on a merchant host. No installer or packaged app execution is authorized.
 */
const standard = require('../package.json').build;
module.exports = {
  extends: null,
  appId: 'com.alzabt.pos.syntheticvalidation20261207',
  productName: 'Alzabt POS SYNTHETIC VALIDATION ONLY',
  executableName: 'Alzabt-POS-SYNTHETIC-VALIDATION-ONLY',
  extraMetadata: {
    name: 'alzabt-pos-synthetic-validation-20261207',
    productName: 'Alzabt POS SYNTHETIC VALIDATION ONLY',
    alzabtFlavor: 'synthetic-validation-20261207',
    main: 'dist/main/main/syntheticValidationEntry.js',
  },
  npmRebuild: false,
  forceCodeSigning: false,
  directories: { output: 'release/synthetic-validation-20261207' },
  // Preserve the central application's ordinary payload selection, including its exclusions.
  files: [...standard.files],
  asarUnpack: [...standard.asarUnpack],
  win: { target: 'nsis', signExecutable: false, signAndEditExecutable: false },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    packElevateHelper: false,
    allowToChangeInstallationDirectory: false,
    include: 'build/synthetic-validation-hold.nsh',
    artifactName: 'Alzabt-POS-SYNTHETIC-VALIDATION-ONLY-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
    guid: 'aa6d0158-0ec9-4d2f-8d6f-57f9a3e1b204',
    createDesktopShortcut: false,
    createStartMenuShortcut: false,
    shortcutName: 'Alzabt POS SYNTHETIC VALIDATION ONLY',
  },
  publish: null,
};
throw new Error('Synthetic validation packaging is held pending worker isolation, runtime identity, and effective NSIS review.');
