import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function computeNextVersion(currentVersion, targetArg) {
  const cleanCurrent = String(currentVersion || '').trim().replace(/^v/i, '');
  const match = SEMVER_RE.exec(cleanCurrent);
  if (!match) {
    throw new Error(`Invalid current package.json version: "${currentVersion}"`);
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  const rawArg = String(targetArg || '').trim();
  if (!rawArg) {
    throw new Error('Usage: bun run version:bump <patch|minor|major|X.Y.Z>');
  }

  if (rawArg === 'patch') {
    return `${major}.${minor}.${patch + 1}`;
  }
  if (rawArg === 'minor') {
    return `${major}.${minor + 1}.0`;
  }
  if (rawArg === 'major') {
    return `${major + 1}.0.0`;
  }

  const explicit = rawArg.replace(/^v/i, '');
  if (!SEMVER_RE.test(explicit)) {
    throw new Error(
      `Invalid target version "${targetArg}". Expected patch, minor, major, or X.Y.Z`,
    );
  }
  return explicit;
}

export function bumpVersionContent(pkgJsonRaw, buildGradleRaw, targetArg) {
  const pkg = JSON.parse(pkgJsonRaw);
  const prevVersion = pkg.version;
  const nextVersion = computeNextVersion(prevVersion, targetArg);

  const versionCodeMatch = /(^\s*versionCode\s+)(\d+)/m.exec(buildGradleRaw);
  const versionNameMatch = /(^\s*versionName\s+")([^"]+)(")/m.exec(buildGradleRaw);

  if (!versionCodeMatch || !versionNameMatch) {
    throw new Error(
      'Could not find versionCode and versionName inside android/app/build.gradle',
    );
  }

  const prevVersionCode = Number(versionCodeMatch[2]);
  const nextVersionCode = prevVersionCode + 1;

  pkg.version = nextVersion;
  const trailingNewline = pkgJsonRaw.endsWith('\n') ? '\n' : '';
  const nextPkgJsonRaw = `${JSON.stringify(pkg, null, 2)}${trailingNewline}`;

  const nextBuildGradleRaw = buildGradleRaw
    .replace(/(^\s*versionCode\s+)\d+/m, `$1${nextVersionCode}`)
    .replace(/(^\s*versionName\s+")[^"]+(")/m, `$1${nextVersion}$2`);

  return {
    prevVersion,
    nextVersion,
    prevVersionCode,
    nextVersionCode,
    nextPkgJsonRaw,
    nextBuildGradleRaw,
  };
}

export function bumpVersionInRepo(repoRoot, targetArg) {
  const pkgPath = path.join(repoRoot, 'package.json');
  const gradlePath = path.join(repoRoot, 'android', 'app', 'build.gradle');

  const pkgRaw = fs.readFileSync(pkgPath, 'utf-8');
  const gradleRaw = fs.readFileSync(gradlePath, 'utf-8');

  const result = bumpVersionContent(pkgRaw, gradleRaw, targetArg);

  fs.writeFileSync(pkgPath, result.nextPkgJsonRaw, 'utf-8');
  fs.writeFileSync(gradlePath, result.nextBuildGradleRaw, 'utf-8');

  return result;
}

const isCliEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  const arg = process.argv[2];
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const res = bumpVersionInRepo(repoRoot, arg);
    console.log(
      `Bumped Lapwork ${res.prevVersion} (code ${res.prevVersionCode}) -> ${res.nextVersion} (code ${res.nextVersionCode})`,
    );
    console.log('Updated package.json and android/app/build.gradle');
    console.log(
      `Next step: git add package.json android/app/build.gradle && git commit -m "chore: release v${res.nextVersion}" && git push origin main`,
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
