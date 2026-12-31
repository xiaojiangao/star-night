import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const MAX_MANIFEST_BYTES = 256 * 1024;
const SCRIPT_KEYS = ['build', 'test', 'lint', 'typecheck', 'check'];

async function readRootFile(root, name) {
  const file = path.join(root, name);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_MANIFEST_BYTES) return null;
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function addCommand(commands, label, command, args, source) {
  if (commands.some((item) => item.command === command
    && item.cwd === '.'
    && JSON.stringify(item.args) === JSON.stringify(args))) return;
  commands.push({ label, command, args, cwd: '.', source });
}

function packageManager(names) {
  if (names.has('pnpm-lock.yaml')) return 'pnpm';
  if (names.has('yarn.lock')) return 'yarn';
  if (names.has('bun.lockb') || names.has('bun.lock')) return 'bun';
  return 'npm';
}

function addPackageScripts(commands, manifest, manager) {
  let parsed;
  try { parsed = JSON.parse(manifest); } catch { return; }
  const scripts = parsed?.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return;
  for (const key of SCRIPT_KEYS) {
    if (typeof scripts[key] !== 'string' || !scripts[key].trim()) continue;
    const args = manager === 'npm' ? ['run', key] : ['run', key];
    addCommand(commands, key, manager, args, 'package.json#scripts.' + key);
  }
}

function addPython(commands, names, pyproject, setup) {
  const config = [pyproject, setup].filter(Boolean).join('\n');
  if (names.has('pytest.ini') || names.has('tox.ini') || /pytest|\[tool\.pytest/i.test(config)) {
    addCommand(commands, 'test', 'python', ['-m', 'pytest'], 'Python pytest configuration');
  }
  if (/\[tool\.ruff|ruff\s*=/.test(config)) {
    addCommand(commands, 'lint', 'ruff', ['check', '.'], 'Python Ruff configuration');
  }
}

export async function inspectProject(root) {
  const realRoot = path.resolve(root);
  const entries = await readdir(realRoot, { withFileTypes: true });
  const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
  const commands = [];
  const detected = [];
  const addType = (type, evidence) => {
    if (!detected.includes(type)) detected.push(type);
    void evidence;
  };

  const packageJson = await readRootFile(realRoot, 'package.json');
  if (packageJson !== null) {
    addType('node', 'package.json');
    addPackageScripts(commands, packageJson, packageManager(names));
  }

  const pyproject = await readRootFile(realRoot, 'pyproject.toml');
  const setup = await readRootFile(realRoot, 'setup.cfg');
  if (pyproject !== null || setup !== null || names.has('requirements.txt') || names.has('pytest.ini')) {
    addType('python', 'Python project manifest');
    addPython(commands, names, pyproject, setup);
  }

  if (names.has('pom.xml')) {
    addType('java-maven', 'pom.xml');
    const wrapper = names.has('mvnw') || names.has('mvnw.cmd');
    addCommand(commands, 'test', wrapper ? (names.has('mvnw.cmd') ? 'mvnw.cmd' : './mvnw') : 'mvn', ['test'], wrapper ? 'Maven wrapper' : 'pom.xml');
    addCommand(commands, 'build', wrapper ? (names.has('mvnw.cmd') ? 'mvnw.cmd' : './mvnw') : 'mvn', ['verify'], wrapper ? 'Maven wrapper' : 'pom.xml');
  }

  if (names.has('build.gradle') || names.has('build.gradle.kts') || names.has('settings.gradle') || names.has('settings.gradle.kts')) {
    addType('java-gradle', 'Gradle build file');
    const wrapper = names.has('gradlew') || names.has('gradlew.bat');
    const executable = wrapper ? (names.has('gradlew.bat') ? 'gradlew.bat' : './gradlew') : 'gradle';
    addCommand(commands, 'test', executable, ['test'], wrapper ? 'Gradle wrapper' : 'Gradle build file');
    addCommand(commands, 'build', executable, ['build'], wrapper ? 'Gradle wrapper' : 'Gradle build file');
  }

  if (names.has('cargo.toml')) {
    addType('rust', 'Cargo.toml');
    addCommand(commands, 'check', 'cargo', ['check'], 'Cargo.toml');
    addCommand(commands, 'test', 'cargo', ['test'], 'Cargo.toml');
    addCommand(commands, 'lint', 'cargo', ['clippy', '--all-targets'], 'Cargo.toml');
  }

  if (names.has('go.mod')) {
    addType('go', 'go.mod');
    addCommand(commands, 'test', 'go', ['test', './...'], 'go.mod');
    addCommand(commands, 'build', 'go', ['build', './...'], 'go.mod');
    addCommand(commands, 'lint', 'go', ['vet', './...'], 'go.mod');
  }

  const dotnetProject = entries.find((entry) => entry.isFile() && /\.(sln|csproj|fsproj|vbproj)$/i.test(entry.name));
  if (dotnetProject) {
    addType('dotnet', dotnetProject.name);
    addCommand(commands, 'build', 'dotnet', ['build', dotnetProject.name], dotnetProject.name);
    if (/\.(sln|csproj)$/i.test(dotnetProject.name)) {
      addCommand(commands, 'test', 'dotnet', ['test', dotnetProject.name], dotnetProject.name);
    }
  }

  const manifests = ['package.json', 'pyproject.toml', 'setup.cfg', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Cargo.toml', 'go.mod']
    .filter((name) => names.has(name.toLowerCase()) || (name === 'build.gradle' && names.has('settings.gradle')));
  if (dotnetProject) manifests.push(dotnetProject.name);

  return {
    projectTypes: detected,
    manifests,
    suggestedCommands: commands,
    executed: false,
    note: '命令仅为基于项目根目录清单的确定性建议；未执行。执行前仍须通过 project.command 的现有审批流程。',
  };
}
