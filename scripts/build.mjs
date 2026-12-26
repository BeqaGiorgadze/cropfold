// Builds dist/Cropfold-Setup.exe. Runs on Windows, and on Linux without Wine.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url), onWindows = process.platform === 'win32';
const v = JSON.parse(fs.readFileSync('node_modules/koffi/package.json')).version;
if (!fs.existsSync('node_modules/@koromix/koffi-win32-x64')) execFileSync('npm', ['i', '--no-save', '--force', `@koromix/koffi-win32-x64@${v}`], { stdio: 'inherit', shell: onWindows });
if (process.platform === 'linux') {
  // electron-builder can read the uninstaller out of the installer itself, but only
  // turns that on for macOS. Turn it on here too, so Wine is not needed.
  require('app-builder-lib/out/util/macosVersion').isMacOsCatalina = () => true;
}
const { build, Platform, Arch } = require('electron-builder');
await build({ targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never' });
