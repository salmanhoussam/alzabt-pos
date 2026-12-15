/** W5 E1-C3: held Trial identity only. No runtime or lifecycle admission.
 * Historical identity: 2652d013d1f25df7e6c0b54d0443f8f83dae8f8b.
 * Use the current standard payload exclusions as a conservative candidate, NOT
 * the historical Trial payload. Runtime isolation and the effective payload
 * must be reviewed before the hold can be considered for removal.
 */
const standard = require('../package.json').build;
module.exports = {
  extends: null,
  appId: 'com.alzabt.pos.trial.testonly',
  productName: 'Alzabt POS TRIAL TEST ONLY',
  extraMetadata: {
    name: 'alzabt-pos-trial',
    productName: 'Alzabt POS TRIAL TEST ONLY',
    main: 'dist/main/main/trialHeldEntry.js',
  },
  npmRebuild: false,
  directories: { output: 'release/trial-test-only' },
  files: [...standard.files],
  asarUnpack: [...standard.asarUnpack],
  win: { target: 'nsis' },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowToChangeInstallationDirectory: false,
    include: 'build/trial-w5-hold.nsh',
    artifactName: 'Alzabt-POS-TRIAL-TEST-ONLY-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
    guid: 'd12ac5c3-1e6f-4ff5-a3e9-1fa742309a2e',
    allowElevation: false,
    packElevateHelper: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: false,
  },
  publish: null,
};
throw new Error('W5 Trial packaging is held pending runtime and lifecycle review.');
