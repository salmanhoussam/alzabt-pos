/** Held Early Access identity. Neither this config nor its NSIS include is released for compilation. */
const standard = require('../package.json').build;
module.exports = {
  extends: null,
  appId: 'com.alzabt.pos.earlyaccess20261207',
  productName: 'Alzabt POS EARLY ACCESS',
  executableName: 'Alzabt-POS-EARLY-ACCESS',
  extraMetadata: {
    name: 'alzabt-pos-early-access-20261207',
    productName: 'Alzabt POS EARLY ACCESS',
    alzabtFlavor: 'early-access-20261207',
    main: 'dist/main/main/earlyAccessEntry.js',
  },
  npmRebuild: false,
  forceCodeSigning: false,
  directories: { output: 'release/early-access-20261207' },
  files: [...standard.files],
  asarUnpack: [...standard.asarUnpack],
  win: { target: 'nsis', signExecutable: false, signAndEditExecutable: false },
  nsis: {
    oneClick: true, perMachine: false, allowElevation: false, packElevateHelper: false,
    allowToChangeInstallationDirectory: false,
    include: 'build/early-access-installer.nsh',
    artifactName: 'Alzabt-POS-EARLY-ACCESS-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false, runAfterFinish: false,
    guid: '2f5d5647-137c-4c43-ae34-5c0f020fef90',
    createDesktopShortcut: false, createStartMenuShortcut: false,
  },
  publish: null,
};
throw new Error('Early Access packaging is held pending profile, restart, lifecycle, and security review.');
