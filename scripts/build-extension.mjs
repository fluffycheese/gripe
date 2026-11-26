import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const EXT_SRC = path.join(ROOT, 'src', 'extension');
const DIST_DIR = path.join(ROOT, 'dist');
const ASSETS_IMG_SRC = path.join(ROOT, 'assets', 'img');
const ASSETS_IMG_DIST = path.join(DIST_DIR, 'assets', 'img');

function copyDirRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required source asset directory: ${srcDir}`);
  }
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function buildExtension() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 1. ESM bundles for MV3 service worker and extension UI pages
  await esbuild.build({
    entryPoints: [
      path.join(EXT_SRC, 'background.ts'),
      path.join(EXT_SRC, 'sidepanel.ts'),
      path.join(EXT_SRC, 'dashboard.ts')
    ],
    outdir: DIST_DIR,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    sourcemap: false,
    logLevel: 'info'
  });

  // 2. IIFE bundles for injected OWA scripts (chrome.scripting.executeScript compatibility)
  await esbuild.build({
    entryPoints: [
      path.join(EXT_SRC, 'content-owa.ts'),
      path.join(EXT_SRC, 'main-world-owa-hook.ts')
    ],
    outdir: DIST_DIR,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    sourcemap: false,
    logLevel: 'info'
  });

  // 3. Static extension manifest, HTML, and CSS files
  for (const fileName of [
    'manifest.json',
    'sidepanel.html',
    'sidepanel.css',
    'dashboard.html',
    'dashboard.css'
  ]) {
    fs.copyFileSync(path.join(EXT_SRC, fileName), path.join(DIST_DIR, fileName));
  }

  // 4. Copy brand logo and favicons
  copyDirRecursive(ASSETS_IMG_SRC, ASSETS_IMG_DIST);

  console.log('[GRIPE] Extension bundle built cleanly into dist/.');
}

buildExtension().catch((err) => {
  console.error('[GRIPE] Extension build failed:', err);
  process.exit(1);
});
