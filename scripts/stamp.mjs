/* Writes the file list and a version (a hash of those files) into sw.js. Run after any change. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const files = [];
for (const dir of ['', 'css', 'js', 'fonts', 'icons', 'vendor']) {
  for (const f of fs.readdirSync(path.join(root, dir)).sort()) {
    const rel = path.posix.join(dir, f);
    if (!fs.statSync(path.join(root, rel)).isFile()) continue;
    if (/\.(html|css|js|woff2|png|webmanifest)$/.test(f) && f !== 'sw.js') files.push(rel);
  }
}
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(fs.readFileSync(path.join(root, f)));
const version = hash.digest('hex').slice(0, 10);
const list = ['./', ...files].map((f) => `  '${f}'`).join(',\n');
const sw = path.join(root, 'sw.js');
const text = fs.readFileSync(sw, 'utf8')
  .replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`)
  .replace(/const FILES = \[[\s\S]*?\];/, `const FILES = [\n${list}\n];`);
fs.writeFileSync(sw, text);
console.log(`sw.js: version ${version}, ${files.length + 1} files`);
