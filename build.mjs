import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = '/home/antigravity/synapse-wars';
const srcDir = path.join(root, 'src');
const publicDir = path.join(root, 'public');
const bunBin = fs.existsSync('/usr/local/bun/bin/bun') ? '/usr/local/bun/bin/bun' : 'bun';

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

// Validate syntax of classic game scripts and backend ESM modules
for (const file of jsOrder) {
  execFileSync('node', ['--check', path.join(srcDir, file)], { stdio: 'inherit' });
}
for (const mFile of ['server.js', 'backend/store.js', 'backend/firestoreStore.js']) {
  const full = path.join(root, mFile);
  if (fs.existsSync(full)) {
    execFileSync('node', ['--check', full], { stdio: 'inherit' });
  }
}

fs.mkdirSync(publicDir, { recursive: true });

// Bundle Firebase Web SDK ESM module only when node_modules/firebase is installed
const fbEntry = path.join(srcDir, 'firebaseClient.js');
const fbOut = path.join(publicDir, 'firebase-client.js');
let hasFirebaseBundle = false;
if (fs.existsSync(fbEntry) && fs.existsSync(path.join(root, 'node_modules', 'firebase'))) {
  execFileSync(
    bunBin,
    ['build', fbEntry, '--outfile', fbOut, '--target=browser', '--minify'],
    { cwd: root, stdio: 'inherit' }
  );
  hasFirebaseBundle = true;
} else if (fs.existsSync(fbOut)) {
  hasFirebaseBundle = true;
}

const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
const template = fs.readFileSync(path.join(srcDir, 'template.html'), 'utf8');
const bundledJs = jsOrder
  .map((f) => `// ---- ${f} ----\n${fs.readFileSync(path.join(srcDir, f), 'utf8')}`)
  .join('\n\n');

const cloudScriptTag = hasFirebaseBundle
  ? '<script type="module" src="./firebase-client.js"></script>'
  : '';

// 1. Server/Cloud Run build (./public/index.html with online Firebase client)
const cloudHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('<!--__CLOUD_CLIENT__-->', () => cloudScriptTag)
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const publicIndex = path.join(publicDir, 'index.html');
fs.writeFileSync(publicIndex, cloudHtml, 'utf8');
console.log(`Bundled ${publicIndex} (${(cloudHtml.length / 1024).toFixed(1)} KB)`);

// 2. Offline / GitHub Pages standalone fallback (./index.html)
const offlineHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('<!--__CLOUD_CLIENT__-->', '')
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const rootIndex = path.join(root, 'index.html');
fs.writeFileSync(rootIndex, offlineHtml, 'utf8');
console.log(`Bundled ${rootIndex} (${(offlineHtml.length / 1024).toFixed(1)} KB)`);
