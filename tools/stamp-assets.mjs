// Build the immutable files needed by plain static hosting (no deploy-time build).
// Edit docs/assets/name.js or name.css, then run node tools/stamp-assets.mjs.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const assets = join(docs, 'assets');
const stamped = /^[a-z][a-z0-9-]*\.[0-9a-f]{12}\.(?:js|css)$/;
const assetRefs = /((?:href|src)="\.\/assets\/)([a-z][a-z0-9-]*)(?:\.[0-9a-f]{12})?(\.(?:js|css))(?:\?v=\d+)?"/g;
const imports = /(\b(?:from\s+|import\s*(?:\(\s*)?))(['"])(\.\/)([a-z][a-z0-9-]*)(?:\.[0-9a-f]{12})?(\.js)(?:\?v=\d+)?\2/g;

export function stamp({write = false} = {}) {
  const compiled = new Map();
  const visiting = new Set();

  function compile(name) {
    if (compiled.has(name)) return compiled.get(name).file;
    if (visiting.has(name)) throw new Error('Cyclic asset import: ' + name);
    visiting.add(name);
    const source = readFileSync(join(assets, name), 'utf8');
    const text = name.endsWith('.js') ? source.replace(imports, (whole, declaration, quote, dir, stem, extension) =>
      declaration + quote + dir + compile(stem + extension) + quote
    ) : source;
    if (name.endsWith('.js')) {
      for (const [, path] of text.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)['"](\.\/[^'"]+\.js(?:\?[^'"]*)?)['"]/g)) {
        if (!stamped.test(path.slice(2))) throw new Error(name + ': unsupported module URL ' + path);
      }
    }
    const fingerprint = createHash('sha256').update(text).digest('hex').slice(0, 12);
    const file = name.replace(/\.(js|css)$/, '.' + fingerprint + '.$1');
    visiting.delete(name);
    compiled.set(name, {file, text});
    return file;
  }

  const index = join(docs, 'index.html');
  const source = readFileSync(index, 'utf8');
  const page = source.replace(assetRefs, (whole, prefix, stem, extension) => prefix + compile(stem + extension) + '"');
  if (!compiled.size) throw new Error('No script or stylesheet found to stamp');
  for (const [, path] of page.matchAll(/\b(?:href|src)=(?:"|')(\.\/assets\/[^"'?#]+\.(?:js|css)(?:\?[^"']*)?)(?:"|')/g)) {
    if (!stamped.test(path.slice('./assets/'.length))) throw new Error('index.html: unsupported asset URL ' + path);
  }
  const wanted = new Set([...compiled.values()].map(({file}) => file));
  const changes = [];
  for (const {file, text} of compiled.values()) {
    const path = join(assets, file);
    if (existsSync(path) && readFileSync(path, 'utf8') === text) continue;
    changes.push('assets/' + file);
    if (write) writeFileSync(path, text);
  }
  if (page !== source) {
    changes.push('index.html');
    if (write) writeFileSync(index, page);
  }
  // Older open pages can still request these files. Published filenames are
  // immutable and must remain available until an explicitly planned cleanup.
  for (const file of readdirSync(assets)) {
    if (!stamped.test(file) || wanted.has(file)) continue;
    const fingerprint = file.split('.')[1];
    const actual = createHash('sha256').update(readFileSync(join(assets, file))).digest('hex').slice(0, 12);
    if (actual !== fingerprint) throw new Error('Published asset bytes do not match filename: ' + file);
  }
  return {changes, files: [...wanted]};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const write = !process.argv.includes('--check');
  const {changes, files} = stamp({write});
  if (changes.length && !write) {
    console.error('Run node tools/stamp-assets.mjs; stale files:\n' + changes.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`OK: ${files.length} content-addressed files${changes.length ? ', ' + changes.length + ' changes' : ''}`);
  }
}
