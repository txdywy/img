// Check stamped references/contents against source, and syntax-check JS and the worker.
import {readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stamp} from './stamp-assets.mjs';

const docs = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const assets = join(docs, 'assets');
const {changes, files} = stamp();
const problems = changes.map(path => 'Stale artifact: ' + path);
for (const file of [join(docs, 'sw.js'), ...readdirSync(assets).filter(name => name.endsWith('.js')).map(name => join(assets, name))]) {
  try {
    execFileSync(process.execPath, ['--check', file], {stdio: 'pipe'});
  } catch (error) {
    problems.push(`${relative(docs, file)}: ${String(error.stderr).trim()}`);
  }
}
if (problems.length) {
  console.error(problems.join('\n') + '\nRun node tools/stamp-assets.mjs after editing assets.');
  process.exit(1);
}
console.log(`OK: ${files.length} content-addressed assets, script and worker syntax verified`);
