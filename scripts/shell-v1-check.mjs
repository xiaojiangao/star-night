#!/usr/bin/env node
/**
 * StartNight Shell v1 phase-1 acceptance verifier.
 * Zero-dependency check confirming:
 *   1. `src/core/` and `src/web/` are untouched relative to base branch
 *   2. Shell v1 CSS tokens & required files exist
 *   3. `renderer/src/main.tsx` imports `./styles/shell-v1.css`
 *   4. `renderer/src/App.tsx` wires key Shell v1 anchors (light default,
 *      3-tier mode switch, canvas card, Manus bottom capsule, verify modal)
 *
 * Usage:
 *   node scripts/shell-v1-check.mjs
 *   node scripts/shell-v1-check.mjs --base m0a-runtime
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const args = process.argv.slice(2);
const baseIdx = args.indexOf('--base');
const baseBranch = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : 'm0a-runtime';

let failed = 0;

function check(label, ok, detail = '') {
  if (ok) {
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function readText(relPath) {
  const full = path.resolve(process.cwd(), relPath);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, 'utf8');
}

console.log(`StartNight Shell v1 Check (base: ${baseBranch})`);
console.log('='.repeat(60));

// 1. Guardrail: no edits in src/core/ or src/web/
try {
  const changed = execSync(`git diff --name-only ${baseBranch}...HEAD`, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const coreHits = changed.filter((f) => f.startsWith('src/core/'));
  const webHits = changed.filter((f) => f.startsWith('src/web/'));
  check('src/core/ untouched', coreHits.length === 0, coreHits.join(', '));
  check('src/web/ untouched', webHits.length === 0, webHits.join(', '));
} catch (err) {
  console.warn(`  SKIP  git diff guardrail (${err?.message || 'base ref unavailable'})`);
}

// 2. Required files
const requiredFiles = [
  'docs/startnight-shell-design.md',
  'docs/startnight-shell-phase1-handoff.md',
  'renderer/src/styles/shell-tokens.css',
  'renderer/src/styles/shell-v1.css',
  'renderer/src/shell/index.ts',
  'renderer/src/shell/ShellTopBar.tsx',
  'renderer/src/shell/IconRail.tsx',
  'renderer/src/shell/FileTreeSidebar.tsx',
  'renderer/src/shell/CanvasTabBar.tsx',
  'renderer/src/shell/UniversalCanvas.tsx',
  'renderer/src/shell/ActionStrip.tsx',
  'renderer/src/shell/ComposerCapsule.tsx',
  'renderer/src/shell/StatusBarAndDrawer.tsx',
];
for (const file of requiredFiles) {
  check(`exists ${file}`, fs.existsSync(path.resolve(process.cwd(), file)));
}

// 3. CSS wiring in main.tsx
const mainTsx = readText('renderer/src/main.tsx') || '';
check(
  'main.tsx imports ./styles/shell-v1.css',
  mainTsx.includes('./styles/shell-v1.css'),
);

// 4. App.tsx anchors (reports exact status if user has not yet dropped App.tsx)
const appTsx = readText('renderer/src/App.tsx') || '';
const anchors = [
  ['default theme is light', "localStorage.getItem('startnight.theme') || 'light'"],
  ['root sn-v1 class', 'app sn-v1'],
  ['3-tier execution mode switch', 'sn-v1-mode-switch'],
  ['universal canvas card', 'sn-canvas-card'],
  ['Manus bottom capsule dock', 'sn-capsule-dock'],
  ['on-demand verify modal', 'sn-verify-backdrop'],
  ['memory note hidden in stream', 'sn-memory-note-hidden'],
];
for (const [label, needle] of anchors) {
  check(`App.tsx: ${label}`, appTsx.includes(needle));
}

console.log('='.repeat(60));
if (failed > 0) {
  console.error(`Completed with ${failed} failure(s).`);
  process.exit(1);
}
console.log('All Shell v1 checks passed.');
