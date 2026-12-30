import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(root, 'src');
const publicDir = path.join(root, 'public');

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

// 1. Validate syntax of all frontend scripts and backend ESM modules
for (const file of jsOrder) {
  execFileSync('node', ['--check', path.join(srcDir, file)], { stdio: 'inherit' });
}

const vpsClientSrc = path.join(srcDir, 'vpsClient.js');
if (fs.existsSync(vpsClientSrc)) {
  execFileSync('node', ['--check', vpsClientSrc], { stdio: 'inherit' });
}

for (const mFile of [
  'server.js',
  'backend/store.js',
  'backend/sqlStore.js',
  'backend/authService.js',
  'backend/realtimeHub.js',
]) {
  const full = path.join(root, mFile);
  if (fs.existsSync(full)) {
    execFileSync('node', ['--check', full], { stdio: 'inherit' });
  }
}

fs.mkdirSync(publicDir, { recursive: true });

// 2. Copy lightweight zero-dependency VPS client (Email + MAX Auth + SSE Multiplayer)
const vpsClientOut = path.join(publicDir, 'vps-client.js');
let clientScriptTag = '';
if (fs.existsSync(vpsClientSrc)) {
  fs.copyFileSync(vpsClientSrc, vpsClientOut);
  clientScriptTag = '<script src="./vps-client.js"></script>';
}

const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
const template = fs.readFileSync(path.join(srcDir, 'template.html'), 'utf8');
const bundledJs = jsOrder
  .map((f) => `// ---- ${f} ----\n${fs.readFileSync(path.join(srcDir, f), 'utf8')}`)
  .join('\n\n');

// 3. Server / VPS production build (./public/index.html — zero Google/Firebase dependencies!)
const serverHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('<!--__CLOUD_CLIENT__-->', () => clientScriptTag)
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const publicIndex = path.join(publicDir, 'index.html');
fs.writeFileSync(publicIndex, serverHtml, 'utf8');
console.log(`Bundled ${publicIndex} (${(serverHtml.length / 1024).toFixed(1)} KB)`);

// 4. Offline / GitHub Pages standalone build (./index.html)
const offlineHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('<!--__CLOUD_CLIENT__-->', '')
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const rootIndex = path.join(root, 'index.html');
fs.writeFileSync(rootIndex, offlineHtml, 'utf8');
console.log(`Bundled ${rootIndex} (${(offlineHtml.length / 1024).toFixed(1)} KB)`);
