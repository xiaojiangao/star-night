#!/usr/bin/env node
/**
 * Read-only Git branch audit helper for StarNight.
 * Never deletes branches automatically — prints grouped status and optional
 * copy-paste archive-tag / cleanup commands when run with `--emit-cleanup`.
 *
 * Usage:
 *   node scripts/branch-audit.mjs
 *   node scripts/branch-audit.mjs --base m0a-runtime --emit-cleanup
 */

import { execSync } from 'node:child_process';

const args = process.argv.slice(2);
const baseIdx = args.indexOf('--base');
const baseBranch = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : 'm0a-runtime';
const emitCleanup = args.includes('--emit-cleanup');

function git(cmd) {
  return execSync(`git ${cmd}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function classify(name) {
  if (name === baseBranch || name === 'main' || name === 'master') return 'protected';
  if (name === 'feat/shell-v1' || name.startsWith('integration/')) return 'active';
  if (name === 'feat/experience-driven-runtime-v1-integrated') return 'active';
  if (name.startsWith('archive/')) return 'archive';
  if (name.startsWith('feat/round12-') || name.startsWith('fix/round12-')) return 'experiment-round12';
  if (/^feat\/experience-runtime-first-v\d+$/.test(name)) return 'experiment-runtime-first';
  if (name.includes('experience') || name.includes('work-plan') || name.includes('workflow')) {
    return 'experience-stack';
  }
  return 'other';
}

function main() {
  const raw = git(
    'for-each-ref --sort=-committerdate --format="%(refname:short)|%(objectname:short)|%(committerdate:short)|%(subject)" refs/remotes/origin',
  );

  const mergedSet = new Set(
    git(`branch -r --merged origin/${baseBranch}`)
      .split('\n')
      .map((line) => line.trim().replace(/^origin\//, ''))
      .filter(Boolean),
  );

  const rows = raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [fullName, sha, date, ...rest] = line.split('|');
      const name = fullName.replace(/^origin\//, '');
      return { name, sha, date, subject: rest.join('|') };
    })
    .filter((r) => r.name && r.name !== 'HEAD')
    .map((r) => ({
      ...r,
      group: classify(r.name),
      merged: mergedSet.has(r.name),
    }));

  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }

  console.log(`Branch Audit (base: origin/${baseBranch}, total: ${rows.length})`);
  console.log('='.repeat(72));

  const order = [
    'protected',
    'active',
    'experiment-runtime-first',
    'experiment-round12',
    'experience-stack',
    'archive',
    'other',
  ];

  for (const g of order) {
    const items = groups.get(g) || [];
    if (!items.length) continue;
    console.log(`\n[${g}] (${items.length})`);
    for (const it of items) {
      const m = it.merged ? 'merged  ' : 'unmerged';
      console.log(`  ${it.date}  ${m}  ${it.sha}  ${it.name}`);
    }
  }

  if (emitCleanup) {
    const candidates = rows.filter(
      (r) =>
        r.group === 'experiment-round12' ||
        r.group === 'experiment-runtime-first',
    );
    console.log('\nSuggested archive + delete commands (review before running):');
    console.log('-'.repeat(72));
    for (const c of candidates) {
      const tag = `archive/${c.name.replace(/\//g, '-')}`;
      console.log(`git tag ${tag} origin/${c.name}`);
    }
    if (candidates.length) {
      console.log('# Push archive tags first:');
      console.log('git push origin --tags');
      console.log('# Then delete archived remote branches if no longer needed:');
      for (const c of candidates) {
        console.log(`git push origin --delete ${c.name}`);
      }
    }
  }
}

try {
  main();
} catch (err) {
  console.error('branch-audit failed:', err?.message || err);
  process.exit(1);
}
