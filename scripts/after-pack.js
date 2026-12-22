'use strict';

const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const { rcedit } = require('rcedit');
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const iconPath = path.resolve(__dirname, '../assets/icon.ico');
  const version = context.packager.appInfo.version || '1.0.0';

  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: 'StudyIdiot',
      FileDescription: 'StudyIdiot — Offline Study-Time Tracker',
      InternalName: 'StudyIdiot',
      OriginalFilename: 'StudyIdiot.exe'
    },
    'file-version': version,
    'product-version': version
  });
};
