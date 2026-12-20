import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { matcher } from './glob.mjs';

export const REVISION = 1;
const HELPER = fileURLToPath(new URL('./extract.php', import.meta.url));

export const DEFAULT_CONFIG = {
  include: ['**/*.php'],
  exclude: ['**/node_modules/**', '**/.git/**', '**/_archive/**', '**/coverage/**'],
  roles: {
    test: ['**/test/**', '**/tests/**', '**/*Test.php', '**/*.test.php'],
    generated: ['**/vendor/**', '**/third_party/**', '**/third-party/**', '**/generated-*', '**/*.generated.*'],
  },
  php: { constantFiles: [] },
};

export class UsageError extends Error {
  constructor(code, message, evidence) { super(message); this.code = code; this.evidence = evidence; }
}

export function loadConfig(file) {
  if (!file) return DEFAULT_CONFIG;
  let user;
  try { user = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new UsageError('config-invalid', `Cannot read config ${file}: ${e.message}`); }
  const php = user.php ?? {};
  const constantFiles = php.constantFiles ?? [];
  if (typeof php !== 'object' || Array.isArray(php) || Object.keys(php).some(k => k !== 'constantFiles')
    || !Array.isArray(constantFiles) || !constantFiles.every(f => typeof f === 'string' && f && !f.includes('..') && !path.isAbsolute(f))) {
    throw new UsageError('config-invalid', 'php accepts constantFiles only: relative paths without "..".');
  }
  return {
    include: user.include ?? DEFAULT_CONFIG.include,
    exclude: user.exclude ?? DEFAULT_CONFIG.exclude,
    roles: { ...DEFAULT_CONFIG.roles, ...user.roles },
    php: { constantFiles },
  };
}

// Regular files under root (no symlinks), as sorted POSIX paths.
function walk(root, skipDir) {
  const out = [];
  (function visit(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!skipDir(`${r}/`)) visit(path.join(dir, entry.name), r); }
      else if (entry.isFile()) out.push(r);
    }
  })(root, '');
  return out.sort();
}

const lineCount = text => text ? text.split(/\r\n|\n|\r/).length - (/(?:\r\n|\n|\r)$/.test(text) ? 1 : 0) : 0;

function roleOf(file, roles) {
  if (matcher(roles.test)(file)) return 'test';
  if (matcher(roles.generated)(file)) return 'generated';
  return 'source';
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function describeRepository(root) {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top) return { revision: null, baseRevision: null, sourceKind: 'working-tree', root: '.', url: null };
  const head = git(root, ['rev-parse', 'HEAD']);
  const url = git(root, ['remote', 'get-url', 'origin']);
  return {
    revision: null, baseRevision: /^[a-f0-9]{40}$/.test(head ?? '') ? head : null, sourceKind: 'working-tree',
    root: path.relative(fs.realpathSync(top), fs.realpathSync(root)).split(path.sep).join('/') || '.',
    url: url ? url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1') : null, // never record credentials
  };
}

// Reads the PHP sources under root and returns raw facts (schema_version 1).
// Sources are tokenized by the installed PHP CLI; nothing is executed or included.
export function extractFacts(root, config = DEFAULT_CONFIG) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new UsageError('root-invalid', `Not a directory: ${root}`);
  const include = matcher(config.include), exclude = matcher(config.exclude);
  const constantFiles = config.php?.constantFiles ?? [];
  const all = walk(root, exclude);
  const selected = all.filter(f => f.endsWith('.php') && include(f) && !exclude(f));
  const missing = constantFiles.filter(f => !all.includes(f));
  if (missing.length) throw new UsageError('constant-file-missing', 'A php.constantFiles entry is not a file under the root.', { missing });
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const sources = Object.fromEntries(selected.map(f => [f, read(f)]));
  const constants = Object.fromEntries(constantFiles.filter(f => !(f in sources)).map(f => [f, read(f)]));

  const command = process.env.ARCHIFY_PHP || 'php';
  // Run from the helper's own directory: nothing in the analyzed tree is on the PHP side's path.
  const result = spawnSync(command, ['-d', 'memory_limit=1024M', HELPER], {
    cwd: path.dirname(HELPER), input: JSON.stringify({ files: sources, constantFiles: constants }),
    encoding: 'utf8', timeout: 180000, maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new UsageError(result.error?.code === 'ENOENT' ? 'php-unavailable' : 'php-failed',
      'The PHP tokenizer helper could not run. PHP 8.0+ with the tokenizer extension is required (or set ARCHIFY_PHP).',
      { command, exit: result.status, stderr: result.stderr?.trim().split('\n').slice(-8) });
  }
  let output;
  try { output = JSON.parse(result.stdout); } catch { throw new UsageError('php-output-invalid', 'The PHP helper returned invalid JSON.'); }
  const constantErrors = output.parse_errors.filter(e => constantFiles.includes(e.path));
  if (constantErrors.length) throw new UsageError('constant-file-invalid', 'A php.constantFiles entry does not parse with the installed PHP.', { errors: constantErrors });

  const parseErrors = output.parse_errors.filter(e => e.path in sources);
  return withSnapshotId({
    schema_version: 1,
    repository: { ...describeRepository(root), language: 'php', adapter: `archify-php@${output.version}`, adapterRevision: REVISION },
    files: selected.map(f => ({ path: f, sourceText: sources[f], loc: lineCount(sources[f]), role: roleOf(f, config.roles) })),
    packageMarkers: [], imports: output.imports, symbols: [], functions: output.functions, calls: [], unresolved: output.unresolved,
    ...(parseErrors.length ? { parse_errors: parseErrors } : {}),
  });
}

// repository.snapshotId: the digest Archify Code Analysis computes over the facts document without it.
function withSnapshotId(facts) {
  const { snapshotId, ...repository } = facts.repository;
  const digest = createHash('sha256').update(`${JSON.stringify({ ...facts, repository }, null, 2)}\n`).digest('hex');
  return { ...facts, repository: { ...repository, snapshotId: digest } };
}

export const withoutSource = facts => withSnapshotId({ ...facts, files: facts.files.map(({ sourceText, ...file }) => file) });
