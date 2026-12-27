import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = '/home/antigravity/synapse-wars';
const srcDir = path.join(root, 'src');

const jsOrder = [
  'config.js',
  'audio.js',
  'terrain.js',
  'entities.js',
  'ai.js',
  'renderer.js',
  'game.js',
  'ui.js',
];

// Validate syntax of every JS module before bundling
for (const file of jsOrder) {
  const full = path.join(srcDir, file);
  execFileSync('node', ['--check', full], { stdio: 'inherit' });
}

const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
const template = fs.readFileSync(path.join(srcDir, 'template.html'), 'utf8');
const bundledJs = jsOrder
  .map((f) => `// ---- ${f} ----\n${fs.readFileSync(path.join(srcDir, f), 'utf8')}`)
  .join('\n\n');

const outputHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const outFile = path.join(root, 'index.html');
fs.writeFileSync(outFile, outputHtml, 'utf8');
console.log(`Bundled ${outFile} (${(outputHtml.length / 1024).toFixed(1)} KB)`);
