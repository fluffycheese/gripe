import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const failures = [];

function fail(gate, detail) {
  failures.push(`[FAIL] ${gate}: ${detail}`);
}

function walkFiles(dir, ignoreDirs = new Set(['node_modules', '.git', 'dist', 'cases'])) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, ignoreDirs));
    } else {
      results.push(full);
    }
  }
  return results;
}

// 1. Symlink checks: CLAUDE.md and GEMINI.md -> AGENTS.md
for (const linkName of ['CLAUDE.md', 'GEMINI.md']) {
  const full = path.join(ROOT, linkName);
  try {
    const stat = fs.lstatSync(full);
    if (!stat.isSymbolicLink()) {
      fail('Symlinks', `${linkName} must be a symbolic link to AGENTS.md.`);
    } else {
      const target = fs.readlinkSync(full);
      if (target !== 'AGENTS.md') {
        fail('Symlinks', `${linkName} points to "${target}", expected "AGENTS.md".`);
      }
    }
  } catch {
    fail('Symlinks', `Missing required symlink ${linkName} -> AGENTS.md.`);
  }
}

// 2. Zero .yml files
const allRepoFiles = walkFiles(ROOT, new Set(['node_modules', '.git']));
for (const file of allRepoFiles) {
  if (file.endsWith('.yml')) {
    fail('YAML Extension', `Forbidden .yml extension found: ${path.relative(ROOT, file)} (use .yaml).`);
  }
}

// 3. Zero em-dashes across tracked code/docs/tests
const textExtensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.md', '.html', '.css', '.json']);
let filesToScan = [];
try {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean)
    .map((rel) => path.join(ROOT, rel));
  const diskCodeAndDocs = [
    ...walkFiles(path.join(ROOT, 'src')),
    ...walkFiles(path.join(ROOT, 'docs')),
    ...walkFiles(path.join(ROOT, 'scripts'))
  ];
  filesToScan = Array.from(new Set([...tracked, ...diskCodeAndDocs])).filter(
    (f) => fs.existsSync(f) && fs.statSync(f).isFile()
  );
} catch {
  filesToScan = allRepoFiles;
}

const HTML_MDASH_RE = new RegExp(`&${'mdash'};`, 'i');

for (const file of filesToScan) {
  const ext = path.extname(file).toLowerCase();
  if (!textExtensions.has(ext)) continue;
  const rel = path.relative(ROOT, file);
  if (rel.startsWith('dist/') || rel.startsWith('cases/') || rel === 'package-lock.json') continue;
  const content = fs.readFileSync(file, 'utf8');
  if (content.includes('\u2014') || HTML_MDASH_RE.test(content)) {
    fail('Em-Dash Hygiene', `Forbidden em-dash found in ${rel}.`);
  }
}

// 4. Zero browser/extension globals in src/domain/*.ts (excluding __tests__/)
const domainDir = path.join(ROOT, 'src', 'domain');
if (fs.existsSync(domainDir)) {
  const domainFiles = walkFiles(domainDir, new Set(['__tests__', 'node_modules']));
  const forbiddenPattern = /\bchrome\.|\bwindow\b|\bdocument\b|\bindexedDB\b/;
  for (const file of domainFiles) {
    if (!file.endsWith('.ts')) continue;
    const content = fs.readFileSync(file, 'utf8');
    const match = content.match(forbiddenPattern);
    if (match) {
      fail(
        'Pure Domain Boundary',
        `Forbidden browser global token "${match[0]}" found in ${path.relative(ROOT, file)}.`
      );
    }
  }
}

// 5. CONTEXT.md canonical glossary parity in README.md or src/domain/types.ts
const contextPath = path.join(ROOT, 'CONTEXT.md');
const readmePath = path.join(ROOT, 'README.md');
const typesPath = path.join(ROOT, 'src', 'domain', 'types.ts');
if (fs.existsSync(contextPath)) {
  const contextText = fs.readFileSync(contextPath, 'utf8');
  const readmeText = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const typesText = fs.existsSync(typesPath) ? fs.readFileSync(typesPath, 'utf8') : '';
  const combinedTarget = `${readmeText}\n${typesText}`.toLowerCase();

  const termMatches = Array.from(contextText.matchAll(/^\*\*([^*]+)\*\*:/gm)).map((m) =>
    m[1].trim()
  );
  for (const term of termMatches) {
    const compactTerm = term.replace(/\s+/g, '').toLowerCase();
    if (
      !combinedTarget.includes(term.toLowerCase()) &&
      !combinedTarget.includes(compactTerm)
    ) {
      fail('Glossary Parity', `Canonical term "${term}" from CONTEXT.md missing in README.md and src/domain/types.ts.`);
    }
  }
}

// 6. README.md ADR parity for docs/adr/*.md
const adrDir = path.join(ROOT, 'docs', 'adr');
if (fs.existsSync(adrDir) && fs.existsSync(readmePath)) {
  const readmeText = fs.readFileSync(readmePath, 'utf8');
  for (const entry of fs.readdirSync(adrDir)) {
    if (!entry.endsWith('.md')) continue;
    if (!readmeText.includes(entry)) {
      fail('ADR Parity', `ADR file "${entry}" is not referenced in README.md.`);
    }
  }
}

// 7. Documentation budgets
const componentsDir = path.join(ROOT, 'docs', 'components');
if (fs.existsSync(componentsDir)) {
  for (const entry of fs.readdirSync(componentsDir)) {
    if (!entry.endsWith('.md')) continue;
    const full = path.join(componentsDir, entry);
    const content = fs.readFileSync(full, 'utf8');
    const lines = content.split(/\r?\n/).length;
    const bytes = Buffer.byteLength(content, 'utf8');
    if (lines > 220 || bytes > 20480) {
      fail('Doc Budget', `docs/components/${entry} exceeds budget (${lines} lines / ${bytes} bytes; max 220 lines / 20480 bytes).`);
    }
    for (let sec = 1; sec <= 6; sec++) {
      if (!new RegExp(`^## ${sec}\\.`, 'm').test(content)) {
        fail('Component Spec Structure', `docs/components/${entry} missing required section "## ${sec}."`);
      }
    }
  }
}

const agentsDir = path.join(ROOT, 'docs', 'agents');
if (fs.existsSync(agentsDir)) {
  for (const entry of fs.readdirSync(agentsDir)) {
    if (!entry.endsWith('.md')) continue;
    const full = path.join(agentsDir, entry);
    const content = fs.readFileSync(full, 'utf8');
    const lines = content.split(/\r?\n/).length;
    const bytes = Buffer.byteLength(content, 'utf8');
    if (lines > 140 || bytes > 10240) {
      fail('Doc Budget', `docs/agents/${entry} exceeds budget (${lines} lines / ${bytes} bytes; max 140 lines / 10240 bytes).`);
    }
  }
}

// 8. Required CSS variables in src/extension/{sidepanel,dashboard}.css whenever present
const REQUIRED_CSS_VARS = [
  '--bg-app',
  '--bg-panel',
  '--bg-elevated',
  '--bg-glass',
  '--border',
  '--border-accent',
  '--accent-cyan',
  '--accent-blue',
  '--accent-indigo',
  '--gradient-primary',
  '--emerald',
  '--amber',
  '--crimson',
  '--purple',
  '--text-primary',
  '--text-secondary',
  '--text-muted',
  '--font-display',
  '--font-sans',
  '--font-mono',
  '--radius-card',
  '--radius-control',
  '--radius-pill'
];

for (const cssName of ['sidepanel.css', 'dashboard.css']) {
  const cssPath = path.join(ROOT, 'src', 'extension', cssName);
  if (fs.existsSync(cssPath)) {
    const cssText = fs.readFileSync(cssPath, 'utf8');
    for (const cssVar of REQUIRED_CSS_VARS) {
      if (!cssText.includes(cssVar)) {
        fail('Style Guide CSS Tokens', `${cssName} missing required CSS variable ${cssVar}.`);
      }
    }
  }
}

// 9. Required dist/ assets whenever scripts/build-extension.mjs or dist/ exists
const buildScriptExists = fs.existsSync(path.join(ROOT, 'scripts', 'build-extension.mjs'));
const distDir = path.join(ROOT, 'dist');
if (buildScriptExists || fs.existsSync(distDir)) {
  const requiredDistAssets = [
    'manifest.json',
    'background.js',
    'content-owa.js',
    'main-world-owa-hook.js',
    'sidepanel.html',
    'sidepanel.js',
    'sidepanel.css',
    'dashboard.html',
    'dashboard.js',
    'dashboard.css',
    path.join('assets', 'img', 'logo-transparent1.png')
  ];
  for (const relAsset of requiredDistAssets) {
    if (!fs.existsSync(path.join(distDir, relAsset))) {
      fail('Extension Build Output', `Missing required dist asset: dist/${relAsset}`);
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('[PASS] All GRIPE static audit gates passed.');
