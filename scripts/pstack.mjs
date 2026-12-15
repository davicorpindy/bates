import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

const base = new URL('../vendor/pstack/', import.meta.url);
const files = ['LICENSE', 'skills/poteto-mode/worker.md',
  ...['poteto-mode','how','unslop','principle-prove-it-works'].map(name => `skills/${name}/SKILL.md`)];
const lock = new URL('lock.json', base);
const current = JSON.parse(await readFile(lock, 'utf8'));
const update = process.argv[2] === '--update';

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!res.ok) throw Error(`HTTP ${res.status} for ${url}`);
  return res;
}
const revision = update
  ? (await (await download('https://api.github.com/repos/cursor/plugins/commits/main')).json()).sha
  : current.revision;
if (!/^[a-f0-9]{40}$/.test(revision)) throw Error('Invalid revision');
const staged = new Map();
const sha256 = {};
for (const file of files) {
  const text = update
    ? await (await download(`https://raw.githubusercontent.com/cursor/plugins/${revision}/pstack/${file}`)).text()
    : await readFile(new URL(file,base),'utf8');
  if (!text.trim() || text.length > 250000 || text.includes('\0')) throw Error(file);
  if (file.endsWith('SKILL.md') && !text.includes(`\nname: ${file.split('/')[1]}\n`)) throw Error(file);
  if (file === 'LICENSE' && !text.startsWith('MIT License')) throw Error('Review new license manually');
  sha256[file] = createHash('sha256').update(text).digest('hex');
  staged.set(file,text);
}
if (!isDeepStrictEqual(sha256,current.sha256)) {
  if (!update) throw Error('Vendored pstack differs from lock.json');
  for (const [file,text] of staged) await writeFile(new URL(file,base), text);
  await writeFile(lock, JSON.stringify({revision,sha256},null,2)+'\n');
}
console.log(`Checked ${files.length} pstack files at ${revision}`);
