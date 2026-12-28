import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const jsFiles = readdirSync(path.join(root, 'src'), { recursive: true })
  .filter(file => file.endsWith('.js'))
  .map(file => `src/${file.replaceAll('\\', '/')}`);

test('all relative static JavaScript imports resolve to files in the release', () => {
  const unresolved = [];
  for (const file of jsFiles) {
    const source = read(file);
    for (const match of source.matchAll(/(?:import|export)\s+(?:[\s\S]*?\s+from\s*)?['"](\.\.?\/[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
      if (!existsSync(path.join(root, target))) unresolved.push(`${file} -> ${target}`);
    }
  }
  assert.deepEqual(unresolved, [], `unresolved module imports:\n${unresolved.join('\n')}`);
});

test('every local JavaScript module is present in the service-worker offline shell', () => {
  const worker = read('service-worker.js');
  const shellBlock = worker.match(/const SHELL = \[([\s\S]*?)\];/)?.[1] || '';
  const shell = new Set([...shellBlock.matchAll(/['"]\.\/([^'"]+)['"]/g)].map(match => match[1]));
  const missing = jsFiles.filter(file => !shell.has(file));
  assert.deepEqual(missing, [], `modules absent from offline shell: ${missing.join(', ')}`);
});

test('PWA entry point registers the service worker and loads the app as a module', () => {
  const html = read('index.html');
  const app = read('src/app.js');
  assert.match(html, /<script\s+type="module"\s+src="src\/app\.js"/);
  assert.match(app, /navigator\.serviceWorker\.register\('\.\/service-worker\.js'\)/);
});

test('scanner and ZIP libraries are loaded only when their features are used', () => {
  const html = read('index.html');
  const app = read('src/app.js');
  const imageImport = read('src/services/image-import.js');
  assert.doesNotMatch(html, /<script[^>]+(?:html5-qrcode|zip-full)/);
  assert.match(app, /loadExternalScript\('https:\/\/unpkg\.com\/html5-qrcode/);
  assert.match(imageImport, /if \(window\.zip\) return window\.zip/);
  assert.match(imageImport, /const zip = hasZip \? await loadZipLibrary\(\) : null/);
});
