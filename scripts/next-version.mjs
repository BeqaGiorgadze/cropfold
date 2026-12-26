// Sets the version to publish: the one in package.json if it is newer than the
// last release, otherwise one patch above that release. Usage: next-version.mjs v0.3.4
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const parse = (v) => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v || '') || [0, 0, 0, 0]).slice(1).map(Number);
const now = parse(JSON.parse(fs.readFileSync('package.json', 'utf8')).version), last = parse(process.argv[2]);
const i = [0, 1, 2].find((n) => now[n] !== last[n]);
const next = i !== undefined && now[i] > last[i] ? now : [last[0], last[1], last[2] + 1];
const version = next.join('.');
if (version !== now.join('.')) execFileSync('npm', ['version', version, '--no-git-tag-version'], { stdio: 'ignore', shell: process.platform === 'win32' });
console.log(version);
