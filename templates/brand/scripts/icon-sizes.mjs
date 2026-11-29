// SPDX-License-Identifier: Apache-2.0
/**
 * Every generated icon must be EXACTLY the pixel size its own name promises.
 *
 * Why this belongs in a brand pack: a wrong-size icon passes every other gate. The pack is complete,
 * the sync `--check` is green because the surface copy equals the generated file, and the generator is
 * deterministic — the only thing wrong is the number of pixels, and the OS then upscales a 32 px layer
 * into a 96 px slot. It is soft on screen, invisible in a diff, and no reviewer catches it.
 *
 * The expected size is derived from the FILE NAME, so adding a size never needs an edit here:
 *
 *   AppList.targetsize-<N>[_altform-*].png     N x N
 *   Square<W>x<H>Logo.targetsize-<N>*.png      N x N
 *   Square<W>x<H>Logo.scale-<P>.png            W*P/100 x H*P/100   (P is a percentage, not a factor)
 *   StoreLogo.scale-<P>.png                    50*P/100 square
 *   Wide310x150Logo.scale-<P>.png              310*P/100 x 150*P/100
 *   <N>x<N>.png                                N x N
 *   <N>x<N>@<M>x.png                           N*M x N*M           (Windows 128x128@2x is 256 px)
 *   icon-<N>.png / icon-<N>-maskable.png       N x N
 *   AppIcon-<N>.png / play-icon-<N>.png        N x N
 *   <name>-<N>.png                             N x N
 *   <name>-<W>x<H>.png                         W x H
 *
 * A file whose name carries no size is skipped on purpose: guessing is how a check starts failing on
 * correct files. A name whose size you deliberately do NOT want to assert goes in SKIP.
 *
 * EDIT THESE TWO TABLES for your pack — they are the only part that is not name-derived:
 *   ICO_LAYERS  the exact layer set each .ico must carry (a missing layer is the same defect as a
 *               wrong one: the OS picks the nearest and scales it).
 *   FIXED       assets whose name carries a role, not a size (Open Graph cards, the Apple touch icon).
 *
 *   node brand/scripts/icon-sizes.mjs           report
 *   node brand/scripts/icon-sizes.mjs --check   exit 1 when a generated icon has the wrong size
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const brand = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(brand, 'dist');
const check = process.argv.includes('--check');

/** The .ico layer sets, ascending. Windows Shell picks the nearest layer for the requested slot. */
const ICO_LAYERS = {
  'web/favicon.ico': [16, 32, 48],
  'windows/icon.ico': [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256],
};

/** MSIX logos whose scale variants carry no width in their name. */
const MSIX_BASE = {
  StoreLogo: [50, 50],
  Wide310x150Logo: [310, 150],
};

/** Assets whose name carries a role, not a size. */
const FIXED = {
  'social/og-default-dark.png': [1200, 630],
  'social/og-default-light.png': [1200, 630],
  'web/apple-touch-icon.png': [180, 180],
};

/** Paths (relative to brand/dist) this check deliberately does not judge. */
const SKIP = new Set();

const pngSize = (buf) =>
  buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : null;

const icoLayers = (buf) => {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const n = buf.readUInt16LE(4);
  if (buf.length < 6 + n * 16) return null;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const w = buf[6 + i * 16];
    out.push(w === 0 ? 256 : w); // 0 means 256 in an ICONDIRENTRY
  }
  return out.sort((a, b) => a - b);
};

/** Expected [width, height] from the file name alone, or null when the name carries no size. */
function expected(name) {
  let m = /^Square(\d+)x(\d+)Logo\.scale-(\d+)\.png$/.exec(name);
  if (m) {
    const p = Number(m[3]) / 100;
    return [Number(m[1]) * p, Number(m[2]) * p];
  }
  m = /^(\w+)\.scale-(\d+)\.png$/.exec(name);
  if (m && MSIX_BASE[m[1]]) {
    const p = Number(m[2]) / 100;
    return [MSIX_BASE[m[1]][0] * p, MSIX_BASE[m[1]][1] * p];
  }
  m = /targetsize-(\d+)/.exec(name);
  if (m) return [Number(m[1]), Number(m[1])];
  m = /^(\d+)x(\d+)@(\d+)x\.png$/.exec(name);
  if (m) return [Number(m[1]) * Number(m[3]), Number(m[2]) * Number(m[3])];
  m = /^(\d+)x(\d+)\.png$/.exec(name);
  if (m) return [Number(m[1]), Number(m[2])];
  m = /-(\d+)x(\d+)\.png$/.exec(name);
  if (m) return [Number(m[1]), Number(m[2])];
  m = /-(\d+)\.png$/.exec(name);
  if (m) return [Number(m[1]), Number(m[1])];
  return null;
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

if (!existsSync(dist)) {
  console.error('brand/dist missing: run node brand/scripts/build.mjs first');
  process.exit(1);
}

const bad = [];
let checked = 0;

for (const rel of Object.keys(ICO_LAYERS)) {
  const file = join(dist, rel);
  if (!existsSync(file)) {
    bad.push(`${rel}: missing (the pack must ship it)`);
    continue;
  }
  checked += 1;
  const got = icoLayers(readFileSync(file));
  const want = ICO_LAYERS[rel];
  if (!got) bad.push(`${rel}: not a readable .ico`);
  else if (got.join() !== want.join())
    bad.push(`${rel}: layers ${got.join('/')} != the declared ${want.join('/')}`);
}

for (const file of walk(dist)) {
  const rel = relative(dist, file).split('\\').join('/');
  if (!rel.endsWith('.png') || ICO_LAYERS[rel] || SKIP.has(rel)) continue;
  const name = rel.split('/').pop();
  const want = FIXED[rel] ?? expected(name);
  if (!want) continue;
  checked += 1;
  const got = pngSize(readFileSync(file));
  if (!got) bad.push(`${rel}: not a readable .png`);
  else if (got[0] !== want[0] || got[1] !== want[1])
    bad.push(`${rel}: ${got[0]}x${got[1]} != ${want[0]}x${want[1]} (the size its name promises)`);
}

if (bad.length) {
  console.error(`generated icons at the wrong size (${bad.length}):\n  ${bad.join('\n  ')}`);
  console.error('\nRun: node brand/scripts/build.mjs   (never hand-resize a generated icon)');
  process.exit(1);
}
console.log(`icon sizes ok (${checked} files: every generated icon is the size its name promises)`);
if (!check) console.log('(report only — pass --check to make a mismatch fail the build)');
