import { build } from 'esbuild';
import { copyFile, mkdir, readFile, lstat, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
process.chdir(resolve(import.meta.dirname, '..'));
for (const name of ['dist', 'dist/data']) {
  try {
    const stat = await lstat(name);
    if (name !== 'dist' || stat.isSymbolicLink() || !stat.isDirectory())
      throw Error('Unsafe plugin output ' + name);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
await rm('dist', { recursive: true, force: true });
await mkdir('dist/engine', { recursive: true });
const src = await readFile('node_modules/chessboard-element/lib/wikipedia-pieces-svg.js', 'utf8');
const pieces = Object.fromEntries(
  [...src.matchAll(/([wb][A-Z]): svg \x60([\s\S]*?)\x60/g)].map(([, k, s]) => [
    k,
    s
      .replace(/\s+/g, ' ')
      .replace(/#ffffff/gi, '#fffdf4')
      .replaceAll('#000000', '#202321'),
  ])
);
if (Object.keys(pieces).length !== 12) throw Error('Unbekannter Figurensatz');
await build({
  entryPoints: ['src/main.jsx'],
  outfile: 'dist/main.js',
  format: 'esm',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.svg': 'text' },
  define: { CHESS_PIECES: JSON.stringify(pieces) },
});
await build({
  entryPoints: ['src/backend.js'],
  outfile: 'dist/backend.cjs',
  format: 'cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
});
const engine = 'stockfish-19-lite-single';
for (const ext of ['js', 'wasm'])
  await copyFile(
    'node_modules/stockfish/bin/' + engine + '.' + ext,
    'dist/engine/' + engine + '.' + (ext === 'js' ? 'cjs' : ext)
  );
await copyFile('src/fish-worker.cjs', 'dist/engine/worker.cjs');
for (const f of ['manifest.json', 'LICENSE', 'README.md']) await copyFile(f, 'dist/' + f);
const fonts = [
  ['SchachSans', '@fontsource-variable/dm-sans', 'dm-sans', '100 1000', 'wght'],
  ['SchachMono', '@fontsource/jetbrains-mono', 'jetbrains-mono', '400', '400'],
];
let css = '';
for (const [name, dir, font, weight, style] of fonts) {
  const data = await readFile('node_modules/' + dir + '/files/' + font + '-latin-' + style + '-normal.woff2');
  css +=
    '@font-face{font-family:' +
    name +
    ';font-weight:' +
    weight +
    ';font-display:swap;src:url(data:font/woff2;base64,' +
    data.toString('base64') +
    ') format("woff2")}\n';
}
await writeFile('dist/styles.css', css + (await readFile('src/styles.css', 'utf8')));
const notices = [];
for (const f of [
  'stockfish/Copying.txt',
  'chess.js/LICENSE',
  'chessboard-element/LICENSE.md',
  'preact/LICENSE',
  'lucide/LICENSE',
  ...fonts.map((f) => f[1] + '/LICENSE'),
])
  notices.push(f + '\n' + (await readFile('node_modules/' + f, 'utf8')));
await writeFile('dist/NOTICE.txt', notices.join('\n\n'));
