import { build } from 'esbuild';
import { mkdir, copyFile, lstat, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { thirdPartyLicenses } from '../../session-notes/scripts/licenses.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'dist');
try {
  if ((await lstat(out)).isSymbolicLink()) throw new Error('Refusing to build into a linked directory.');
  try { await lstat(path.join(out, 'data')); throw new Error('Refusing to build over plugin data. Move it to a safe location first.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const styles = ['../session-notes/src/styles.css', 'src/styles.css'].map(file => readFile(path.join(root, file), 'utf8'));
const [frontend] = await Promise.all([
  build({ absWorkingDir: root, entryPoints: ['src/main.js'], outfile: path.join(out, 'main.js'), bundle: true, minify: true, legalComments: 'eof', format: 'esm', platform: 'browser', target: 'es2022', metafile: true }),
  build({ entryPoints: [path.join(root, 'src/backend.cjs')], outfile: path.join(out, 'backend.cjs'), bundle: true, format: 'cjs', platform: 'node', target: 'node22' }),
  ...['manifest.json', 'LICENSE', 'FSRS-LICENSE.txt', 'README.md'].map(file => copyFile(path.join(root, file), path.join(out, file))),
  // The cue editor's own rules come first, so Flashcards can size and frame it.
  Promise.all(styles).then(css => writeFile(path.join(out, 'styles.css'), css.join('\n'))),
]);
await writeFile(path.join(out, 'THIRD-PARTY-LICENSES.txt'), thirdPartyLicenses(root, frontend.metafile));
console.log(`Built ${out}`);
