export const FIXTURE_NAMES = new Set([
  'normal',
  'multi',
  'out_of_scope',
  'absolute_path',
  'traversal',
  'malformed',
  'empty',
]);

function appendDiff(relativePath, content, marker) {
  const text = String(content ?? '').replace(/\r\n/g, '\n');
  const trailingNewline = text.endsWith('\n');
  const lines = text.split('\n');
  if (trailingNewline) lines.pop();
  const header = `--- a/${relativePath}\n+++ b/${relativePath}\n`;
  if (!lines.length) {
    return `${header}@@ -0,0 +1,1 @@\n+${marker}\n`;
  }
  const last = lines[lines.length - 1];
  return `${header}@@ -${lines.length},1 +${lines.length},2 @@\n ${last}\n+${marker}\n`;
}

function markerFor(fixture, relativePath) {
  return `// candidate fixture (${fixture}): ${relativePath}`;
}

export function createFixtureCandidateProvider({ fixture = 'normal' } = {}) {
  if (!FIXTURE_NAMES.has(fixture)) {
    throw Object.assign(new Error(`未知候选 Diff fixture：${fixture}`), {
      code: 'FIXTURE_UNKNOWN',
    });
  }
  return {
    id: `fixture:${fixture}`,
    fixture,
    async generate({ files }) {
      const ordered = [...files];
      if (fixture === 'empty') return { files: [] };
      if (fixture === 'malformed') {
        return {
          files: [{
            path: ordered[0]?.path ?? 'src/unknown.js',
            diff: '@@ this is not a unified diff',
          }],
        };
      }
      if (fixture === 'out_of_scope') {
        return {
          files: [{
            path: 'outside/candidate.js',
            diff: appendDiff('outside/candidate.js', 'const x = 1;\n', markerFor(fixture, 'outside/candidate.js')),
          }],
        };
      }
      if (fixture === 'absolute_path') {
        const absolute = process.platform === 'win32'
          ? 'C:\\outside\\candidate.js'
          : '/tmp/outside-candidate.js';
        return {
          files: [{
            path: absolute,
            diff: appendDiff(absolute, 'const x = 1;\n', markerFor(fixture, absolute)),
          }],
        };
      }
      if (fixture === 'traversal') {
        return {
          files: [{
            path: '../outside/candidate.js',
            diff: appendDiff('../outside/candidate.js', 'const x = 1;\n', markerFor(fixture, '../outside/candidate.js')),
          }],
        };
      }

      const paths = fixture === 'multi' ? ordered.slice(0, 2) : ordered.slice(0, 1);
      return {
        files: paths.map((item) => ({
          path: item.path,
          diff: appendDiff(
            item.path,
            item.content,
            markerFor(fixture, item.path),
          ),
        })),
      };
    },
  };
}
