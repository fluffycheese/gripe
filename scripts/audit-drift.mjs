import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const DEFAULT_MODELS = ['gemini-3.8-flash-low', 'gemini-4-argon-high'];

function readPackageJson() {
  const pkgPath = path.join(ROOT, 'package.json');
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

function isExecutableFile(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveAgyBinary() {
  const override = process.env.AGY_BIN?.trim();
  if (override && isExecutableFile(override)) return override;

  const pathNames = process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of pathNames) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }

  const home = os.homedir();
  const user = process.env.USER || path.basename(home);
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'agy', 'agy.exe'),
          path.join(home, '.local', 'bin', 'agy.exe'),
          path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'agy.cmd')
        ]
      : [
          '/run/current-system/sw/bin/agy',
          path.join(home, '.nix-profile', 'bin', 'agy'),
          `/etc/profiles/per-user/${user}/bin/agy`,
          path.join(home, '.local', 'bin', 'agy'),
          '/usr/local/bin/agy',
          '/usr/bin/agy'
        ];

  for (const c of candidates) {
    if (isExecutableFile(c)) return c;
  }
  return null;
}

function runNpmJson(args) {
  try {
    const stdout = execFileSync('npm', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000
    });
    return { ok: true, data: stdout.trim() ? JSON.parse(stdout) : {} };
  } catch (err) {
    // npm outdated exits 1 when outdated packages exist; stdout still contains valid JSON
    const stdout = err && typeof err === 'object' && 'stdout' in err ? String(err.stdout || '') : '';
    if (stdout.trim().startsWith('{')) {
      try {
        return { ok: true, data: JSON.parse(stdout) };
      } catch {
        // fall through
      }
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const pkg = readPackageJson();
const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

console.log('=== GRIPE Dependency & Model Drift Audit ===');
console.log(`Pinned packages (${Object.keys(deps).length}): ${Object.keys(deps).join(', ')}`);

const outdatedRes = runNpmJson(['outdated', '--json']);
if (!outdatedRes.ok) {
  console.log(`npm outdated: skipped/offline (${outdatedRes.error})`);
} else {
  const entries = Object.entries(outdatedRes.data || {});
  if (entries.length === 0) {
    console.log('npm outdated: all packages up to date.');
  } else {
    console.log('npm outdated:');
    for (const [name, info] of entries) {
      console.log(`  - ${name}: current=${info.current}, wanted=${info.wanted}, latest=${info.latest}`);
    }
  }
}

const auditRes = runNpmJson(['audit', '--omit=dev', '--json']);
if (!auditRes.ok) {
  console.log(`npm audit (--omit=dev): skipped/offline (${auditRes.error})`);
} else {
  const vulns = auditRes.data?.metadata?.vulnerabilities || {};
  console.log(
    `npm audit (--omit=dev): critical=${vulns.critical ?? 0}, high=${vulns.high ?? 0}, moderate=${vulns.moderate ?? 0}, low=${vulns.low ?? 0}`
  );
}

const agyPath = resolveAgyBinary();
if (!agyPath) {
  console.log('agy models: agy binary not found on this host (skipped).');
} else {
  try {
    const modelsOut = execFileSync(agyPath, ['models'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000
    });
    for (const slug of DEFAULT_MODELS) {
      const found = modelsOut.includes(slug);
      console.log(`agy model "${slug}": ${found ? 'VERIFIED' : 'NOT LISTED in agy models'}`);
    }
  } catch (err) {
    console.log(`agy models: failed to query (${err instanceof Error ? err.message : String(err)})`);
  }
}
