// Bundles src/main.js (+ three.js) into one self-contained dist/index.html.
// Single file matters: the app re-emits its own source as the shareable page.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const r = await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none' });
// Keep the HTML parser from ever seeing a tag-like sequence inside the inline script.
const js = r.outputFiles[0].text.replace(/<(\/?script|!--)/gi, '\\x3c$1');
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', readFileSync('src/index.html', 'utf8').replace('/*APP*/', () => js));
console.log(`dist/index.html ${(js.length / 1024).toFixed(0)} kB`);
