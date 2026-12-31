import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Extract stable hierarchical test identities from Node's nested TAP output.
 * The file-level subtest is retained, so same-named tests in different files
 * or parent suites cannot mask a newly introduced failure.
 */
export function parseTapFailures(input) {
  const stack = [];
  const failures = new Set();
  for (const line of String(input ?? '').split(/\r?\n/)) {
    const subtest = line.match(/^([ \t]*)# Subtest: (.*)$/);
    if (subtest) {
      const indent = subtest[1].length;
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      stack.push({ indent, name: subtest[2].trim() });
      continue;
    }
    const failed = line.match(/^([ \t]*)not ok (\d+)(?: - (.*))?$/);
    if (!failed) continue;
    const indent = failed[1].length;
    while (stack.length && stack.at(-1).indent > indent) stack.pop();
    const identity = stack.map((item) => item.name);
    const name = (failed[3] || `test #${failed[2]}`).trim();
    if (identity.at(-1) !== name) identity.push(name);
    failures.add(identity.join(' > '));
  }
  return [...failures].sort((left, right) => left.localeCompare(right));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const newline = String.fromCharCode(10);
  process.stdout.write(parseTapFailures(readFileSync(0, 'utf8')).join(newline) + newline);
}
