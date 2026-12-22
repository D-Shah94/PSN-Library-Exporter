#!/usr/bin/env node
/**
 * Builds both Chrome MV3 (`dist/chrome`) and Firefox Desktop + Android MV3 (`dist/firefox`)
 * from a single TypeScript codebase, embedding the compiled @psnlx/web dashboard inside each bundle.
 * Pass `--package` to also produce store-ready `.zip` (Chrome) and `.xpi` (Firefox) archives in `release/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import esbuild from 'esbuild';

const pkgDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(pkgDir, '../..');
const webDist = path.join(repoRoot, 'packages/web/dist');
const iconsSrc = path.join(pkgDir, 'public/icons');
const doPackage = process.argv.includes('--package');

if (!fs.existsSync(webDist)) {
  throw new Error(`Missing @psnlx/web build output at ${webDist}. Run "pnpm build:web" first.`);
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function buildTarget(target) {
  const outDir = path.join(pkgDir, 'dist', target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // Bundle background service worker / script (ESM)
  await esbuild.build({
    entryPoints: [path.join(pkgDir, 'src/background/serviceWorker.ts')],
    outfile: path.join(outDir, 'background.js'),
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
  });

  // Bundle content script (IIFE so it runs cleanly in all frames on Chrome & Firefox!)
  await esbuild.build({
    entryPoints: [path.join(pkgDir, 'src/content/contentMain.ts')],
    outfile: path.join(outDir, 'content.js'),
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
  });

  // Bundle wizard panel script (ESM)
  await esbuild.build({
    entryPoints: [path.join(pkgDir, 'src/panel/panel.ts')],
    outfile: path.join(outDir, 'panel.js'),
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
  });

  // Copy manifest, panel HTML/CSS, verified PNG icons, and embedded dashboard
  fs.copyFileSync(
    path.join(pkgDir, 'manifests', `manifest.${target}.json`),
    path.join(outDir, 'manifest.json'),
  );
  fs.copyFileSync(path.join(pkgDir, 'src/panel/panel.html'), path.join(outDir, 'panel.html'));
  fs.copyFileSync(path.join(pkgDir, 'src/panel/panel.css'), path.join(outDir, 'panel.css'));
  copyDir(iconsSrc, path.join(outDir, 'icons'));
  copyDir(webDist, path.join(outDir, 'dashboard'));

  // Remove PWA service worker inside extension dashboard (extensions don't need/want nested SWs)
  const nestedSw = path.join(outDir, 'dashboard/sw.js');
  if (fs.existsSync(nestedSw)) fs.unlinkSync(nestedSw);

  console.log(`Built ${target} MV3 extension -> ${path.relative(repoRoot, outDir)}`);

  if (doPackage) {
    const relDir = path.join(repoRoot, 'release');
    fs.mkdirSync(relDir, { recursive: true });
    const manifestJson = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    const ver = manifestJson.version || '9.0.0';
    const ext = target === 'firefox' ? 'xpi' : 'zip';
    const archive = path.join(relDir, `psnlx-${target}-v${ver}.${ext}`);
    fs.rmSync(archive, { force: true });
    execFileSync('zip', ['-r', '-q', archive, '.'], { cwd: outDir });
    console.log(`Packaged -> ${path.relative(repoRoot, archive)}`);
  }
}

await buildTarget('chrome');
await buildTarget('firefox');
