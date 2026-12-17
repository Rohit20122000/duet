'use strict';
// Builds the portable Windows app: dist/Duet-win32-x64/Duet.exe, then zips it.
// Works from Windows, macOS or Linux (no Wine needed: the icon and version
// info are written into Duet.exe with resedit).
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

async function main() {
  const { packager } = require('@electron/packager');
  const root = path.join(__dirname, '..');
  const pkg = require(path.join(root, 'package.json'));
  const out = path.join(root, 'dist');

  const [appDir] = await packager({
    dir: root,
    out,
    name: 'Duet',
    executableName: 'Duet',
    platform: 'win32',
    arch: 'x64',
    overwrite: true,
    asar: true,
    prune: true,
    appVersion: pkg.version,
    ignore: [/^\/test($|\/)/, /^\/shots($|\/)/, /^\/dist($|\/)/, /^\/scripts($|\/)/, /^\/\.git/, /\.md$/],
  });
  console.log('Packaged:', appDir);

  // Keep only English language packs (the UI is English); saves about 45 MB.
  const locDir = path.join(appDir, 'locales');
  for (const f of fs.readdirSync(locDir)) if (!/^en-(US|GB)\.pak$/.test(f)) fs.unlinkSync(path.join(locDir, f));

  // Icon + version info, written straight into the exe.
  const ResEdit = require('resedit');
  const PELibrary = require('pe-library');
  const exePath = path.join(appDir, 'Duet.exe');
  const exe = PELibrary.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PELibrary.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'assets', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, iconFile.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [maj, min, patch] = pkg.version.split('.').map(Number);
  vi.setFileVersion(maj, min, patch, 0, 1033);
  vi.setProductVersion(maj, min, patch, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'Duet',
    ProductName: 'Duet',
    CompanyName: 'Duet contributors',
    InternalName: 'Duet',
    OriginalFilename: 'Duet.exe',
    LegalCopyright: `© ${new Date().getFullYear()} Duet contributors (MIT License)`,
    FileVersion: pkg.version,
    ProductVersion: pkg.version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('Set icon and version info');

  // Security switches baked into Duet.exe: it cannot be used as a plain Node.js
  // runtime, ignores NODE_OPTIONS and debugger flags, and only runs the app from its archive.
  const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
  await flipFuses(exePath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableCookieEncryption]: true,
  });
  console.log('Hardened Duet.exe (fuses)');

  // Short read-me next to the exe.
  fs.writeFileSync(path.join(appDir, 'START HERE.txt'), [
    'Duet - Claude and GPT working together',
    '',
    '1. Double-click Duet.exe.',
    '   If Windows SmartScreen says "Windows protected your PC", click "More info", then "Run anyway".',
    '   (The app is not code-signed, so Windows does not recognise it yet.)',
    '2. Open Settings in Duet and connect Claude and GPT:',
    '   - Chat: paste an Anthropic and an OpenAI API key (cheapest), or',
    '   - Sign in to Claude Code and Codex on this PC (needed for building software).',
    '3. Building also needs Git for Windows: https://git-scm.com/download/win',
    '',
    'Keep this whole folder together. You can move it anywhere, for example C:\\Apps\\Duet.',
    '',
  ].join('\r\n'));

  const zip = path.join(out, `Duet-${pkg.version}-win-x64.zip`);
  try { fs.unlinkSync(zip); } catch { /* none */ }
  try {
    execSync(`cd "${out}" && zip -qr -9 "${path.basename(zip)}" "${path.basename(appDir)}"`);
    console.log('Zipped:', zip, `${(fs.statSync(zip).size / 1e6).toFixed(1)} MB`);
  } catch {
    console.log('No zip tool found; the app folder is ready to use as it is:', appDir);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
