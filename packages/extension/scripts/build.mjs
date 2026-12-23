#!/usr/bin/env node
/**
 * Builds both Chrome MV3 (`dist/chrome`) and Firefox Desktop + Android MV3 (`dist/firefox`)
 * from a single TypeScript codebase, embedding the compiled @psnlx/web dashboard inside each bundle.
 * Pass `--package` to also produce store-ready `.zip` (Chrome) and `.xpi` (Firefox) archives in `release/`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const pkgDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(pkgDir, '../..');
const webDist = path.join(repoRoot, 'packages/web/dist');
const iconsSrc = path.join(pkgDir, 'public/icons');
const doPackage = process.argv.includes('--package');

if (!fs.existsSync(webDist)) {
  throw new Error(`Missing @psnlx/web build output at ${webDist}. Run "pnpm build:web" first.`);
}

// Precompute CRC-32 lookup table for pure-Node cross-platform ZIP/XPI creation (works on Windows, macOS & Linux!)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, baseDir = dir) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, baseDir));
    } else if (entry.isFile()) {
      // Strictly POSIX forward slashes inside ZIP/XPI (required by Chrome Web Store & Firefox AMO)
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      out.push({ full, rel });
    }
  }
  return out;
}

function createZipArchive(sourceDir, outPath) {
  const files = collectFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Fixed DOS timestamp (2026-01-01 00:00:00) for deterministic builds
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const { full, rel } of files) {
    const nameBuf = Buffer.from(rel, 'utf8');
    const raw = fs.readFileSync(full);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const sum = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, body);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // Unix creator + 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file permissions
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + body.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outPath, Buffer.concat([...localParts, centralBuf, eocd]));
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
    const ver = manifestJson.version || '9.4.0';
    const ext = target === 'firefox' ? 'xpi' : 'zip';
    const archive = path.join(relDir, `psnlx-${target}-v${ver}.${ext}`);
    fs.rmSync(archive, { force: true });
    createZipArchive(outDir, archive);
    console.log(`Packaged -> ${path.relative(repoRoot, archive)}`);
  }
}

await buildTarget('chrome');
await buildTarget('firefox');
