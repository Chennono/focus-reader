// Prepare a new version of the Zotero plugin:  node tools/release-plugin.mjs 1.0.8
// Sets the version in zotero-plugin/manifest.json, adds it to zotero-plugin/updates.json (which
// Zotero reads to find updates), and rebuilds public/focus-reader-bridge.xpi. Then commit, tag
// plugin-v<version> and push: the "Zotero plugin release" workflow publishes the .xpi on GitHub,
// and installed copies of the plugin update themselves.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Chennono/focus-reader';
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
  console.error('Usage: node tools/release-plugin.mjs <version>   e.g. 1.0.8');
  process.exit(1);
}
const manifestFile = path.join(ROOT, 'zotero-plugin/manifest.json');
const updatesFile = path.join(ROOT, 'zotero-plugin/updates.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
if (!newer(version, manifest.version)) {
  console.error(`${version} is not newer than the current version ${manifest.version}`);
  process.exit(1);
}

manifest.version = version;
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');

const id = manifest.applications.zotero.id;
const updates = JSON.parse(fs.readFileSync(updatesFile, 'utf8'));
const list = updates.addons[id].updates;
list.unshift({
  version,
  update_link: `https://github.com/${REPO}/releases/download/plugin-v${version}/focus-reader-bridge.xpi`,
  applications: { zotero: { strict_min_version: manifest.applications.zotero.strict_min_version, strict_max_version: manifest.applications.zotero.strict_max_version } },
});
fs.writeFileSync(updatesFile, JSON.stringify(updates, null, 2) + '\n');

execFileSync('npm', ['run', '--silent', 'build:plugin'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });

console.log(`Plugin ${version} is ready. Next:
  git add -A && git commit -m "Zotero plugin ${version}"
  git tag plugin-v${version}
  git push && git push origin plugin-v${version}`);
