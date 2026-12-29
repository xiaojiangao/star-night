#!/usr/bin/env node
import path from 'node:path';
import { runProjectCommand } from './core/project-command-runner.js';

const HELP = [
  'StarNight project developer CLI',
  '',
  'Usage:',
  '  npm run dev:project -- inspect [--root <project>]',
  '  npm run dev:project -- run [options] -- <executable> [args...]',
  '',
  'Options:',
  '  --root <path>       Project root (default: current directory)',
  '  --cwd <path>        Working directory relative to project root',
  '  --timeout <ms>      Command timeout (default: 300000; max: 900000)',
  '  --max-output <bytes> Captured bytes per stream (default: 262144)',
  '  --env KEY=VALUE     Add a bounded, non-protected environment variable',
  '',
].join('\n');

function parse(argv) {
  const [action, ...rest] = argv;
  const options = { root: process.cwd(), cwd: '.', env: {} };
  let commandIndex = rest.indexOf('--');
  const optionArgs = commandIndex >= 0 ? rest.slice(0, commandIndex) : rest;
  const commandArgs = commandIndex >= 0 ? rest.slice(commandIndex + 1) : [];
  for (let i = 0; i < optionArgs.length; i += 1) {
    const value = optionArgs[i + 1];
    if (optionArgs[i] === '--root' && value) { options.root = path.resolve(value); i += 1; }
    else if (optionArgs[i] === '--cwd' && value) { options.cwd = value; i += 1; }
    else if (optionArgs[i] === '--timeout' && value) { options.timeoutMs = Number(value); i += 1; }
    else if (optionArgs[i] === '--max-output' && value) { options.maxOutputBytes = Number(value); i += 1; }
    else if (optionArgs[i] === '--env' && value) {
      const split = value.indexOf('=');
      if (split < 1) throw new Error('--env 必须使用 KEY=VALUE 格式。');
      options.env[value.slice(0, split)] = value.slice(split + 1);
      i += 1;
    } else {
      throw new Error('未知参数：' + optionArgs[i]);
    }
  }
  return { action, options, commandArgs };
}

async function inspect(root) {
  const { readdir, stat } = await import('node:fs/promises');
  const names = await readdir(root);
  const markers = [
    ['package.json', 'Node.js'],
    ['pom.xml', 'Java / Maven'],
    ['build.gradle', 'Java / Gradle'],
    ['build.gradle.kts', 'Java / Gradle Kotlin DSL'],
    ['pyproject.toml', 'Python'],
    ['requirements.txt', 'Python'],
    ['Cargo.toml', 'Rust'],
    ['go.mod', 'Go'],
    ['CMakeLists.txt', 'C / C++ / CMake'],
    ['.sln', 'Microsoft .NET'],
  ];
  const detected = markers.filter(([name]) => names.includes(name)).map(([, type]) => type);
  if (names.some((name) => name.toLowerCase().endsWith('.sln'))) detected.push('Microsoft .NET');
  const info = await stat(root);
  if (!info.isDirectory()) throw new Error('项目根目录不是文件夹。');
  process.stdout.write(JSON.stringify({
    root: path.resolve(root),
    name: path.basename(path.resolve(root)),
    detectedTypes: [...new Set(detected)],
    topLevelEntries: names.slice(0, 80),
    truncated: names.length > 80,
  }, null, 2) + '\n');
}

async function main() {
  const parsed = parse(process.argv.slice(2));
  if (!parsed.action || parsed.action === 'help' || parsed.action === '--help') {
    process.stdout.write(HELP);
    return;
  }
  if (parsed.action === 'inspect') {
    await inspect(parsed.options.root);
    return;
  }
  if (parsed.action !== 'run') throw new Error('暂不支持的操作：' + parsed.action);
  if (!parsed.commandArgs.length) throw new Error('run 后必须通过 -- 提供可执行文件和参数。\n' + HELP);
  const [command, ...args] = parsed.commandArgs;
  const result = await runProjectCommand({
    ...parsed.options,
    command,
    args,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.stderr.write('\n[StarNight] ' + (result.success ? '完成' : '失败')
    + ' · exit=' + result.exitCode + ' · ' + result.durationMs + ' ms'
    + (result.stdoutTruncated || result.stderrTruncated ? ' · 输出已截断' : '') + '\n');
  if (!result.success) process.exitCode = result.exitCode || 1;
}

main().catch((error) => {
  process.stderr.write('[StarNight] ' + (error.code || 'ERROR') + ': ' + error.message + '\n');
  process.exitCode = 1;
});
