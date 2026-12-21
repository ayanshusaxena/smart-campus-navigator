import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const publicToken = process.env.MAPBOX_PUBLIC_TOKEN?.trim();

if (!publicToken || !/^pk\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(publicToken)) {
  throw new Error('MAPBOX_PUBLIC_TOKEN must contain a Mapbox public token.');
}

let firebaseConfig;
try {
  firebaseConfig = JSON.parse(process.env.FIREBASE_WEB_CONFIG || '');
} catch {
  throw new Error('FIREBASE_WEB_CONFIG must contain the Firebase Web App config as a JSON object.');
}

const required = ['apiKey', 'authDomain', 'projectId', 'appId'];
const allowed = [...required, 'storageBucket', 'messagingSenderId', 'measurementId', 'databaseURL'];
if (!firebaseConfig || typeof firebaseConfig !== 'object' || Array.isArray(firebaseConfig)
    || required.some(key => typeof firebaseConfig[key] !== 'string' || !firebaseConfig[key].trim())
    || Object.entries(firebaseConfig).some(([key, value]) => !allowed.includes(key) || typeof value !== 'string')) {
  throw new Error('FIREBASE_WEB_CONFIG must contain only the Firebase public Web App configuration fields.');
}

// Copy only the application assets. Never copy the Git-ignored developer configs,
// Firebase tooling, audit, or private credentials into the static release.
const pages = ['index.html', 'admin.html', 'path-builder.html', 'manifest.json', 'sw.js', 'map.geojson'];
const assets = ['css', 'icons', 'street-view'];

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

for (const file of pages) cpSync(join(root, file), join(output, file));
for (const dir of assets) cpSync(join(root, dir), join(output, dir), { recursive: true });

const localConfigs = new Set(['firebase.local.js', 'mapbox.local.js']);
const scripts = join(output, 'js');
mkdirSync(scripts);
for (const entry of readdirSync(join(root, 'js'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.js') && !localConfigs.has(entry.name)) {
    cpSync(join(root, 'js', entry.name), join(scripts, entry.name));
  }
}

writeFileSync(join(scripts, 'firebase.local.js'), `window.FIREBASE_CONFIG = ${JSON.stringify(firebaseConfig)};\n`);
writeFileSync(join(scripts, 'mapbox.local.js'), `window.MAPBOX_PUBLIC_TOKEN = ${JSON.stringify(publicToken)};\n`);

console.log('Static release created in dist/ with generated public browser configuration.');
