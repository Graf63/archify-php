import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractFacts, loadConfig, withoutSource } from '../src/facts.mjs';
import { dependencyDiagram } from '../src/diagram.mjs';
import { globToRegExp } from '../src/glob.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'php-basic');
const CLI = path.join(here, '..', 'bin', 'cli.mjs');
const edge = (facts, from, to) => facts.imports.find(i => i.from === from && i.to === to);
const tree = (t, files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archify-php-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
};
const configFile = (t, config) => {
  const root = tree(t, { 'config.json': JSON.stringify(config) });
  return path.join(root, 'config.json');
};

test('includes, class references and function calls become file dependencies', () => {
  const facts = extractFacts(FIXTURE);
  assert.equal(facts.schema_version, 1);
  assert.equal(facts.repository.language, 'php');
  assert.match(facts.repository.adapter, /^archify-php@8\./);
  assert.equal(edge(facts, 'index.php', 'config/paths.php').kind, 'require');
  assert.equal(edge(facts, 'index.php', 'lib/util.php').kind, 'require', 'define() path constant');
  assert.equal(edge(facts, 'index.php', 'inc/head.php').conditional, true);
  assert.ok(facts.imports.some(i => i.from === 'index.php' && i.specifier === '<computed>' && !i.resolved), 'variable include is never guessed');
  assert.deepEqual(edge(facts, 'pages/home.php', 'base/BasePage.php').names, ['BasePage', 'Cacheable']);
  assert.deepEqual(edge(facts, 'src/Mail/Mailer.php', 'lib/util.php').names, ['format_label()']);
});

test('functions are measured and parse failures stay explicit', () => {
  const facts = extractFacts(FIXTURE);
  const render = facts.functions.find(f => f.name === 'render');
  assert.deepEqual([render.complexity, render.nesting], [6, 2]);
  assert.deepEqual(facts.parse_errors.map(e => e.path), ['broken.php']);
});

test('snapshotId is the digest of the facts document without it', () => {
  for (const facts of [extractFacts(FIXTURE), withoutSource(extractFacts(FIXTURE))]) {
    const { snapshotId, ...repository } = facts.repository;
    const digest = createHash('sha256').update(`${JSON.stringify({ ...facts, repository }, null, 2)}\n`).digest('hex');
    assert.equal(snapshotId, digest);
  }
  assert.ok(withoutSource(extractFacts(FIXTURE)).files.every(f => !('sourceText' in f)));
});

test('an include in a control condition always runs; a braceless body is conditional', t => {
  const root = tree(t, {
    'a.php': "<?php\nif (include __DIR__ . '/b.php') { echo 1; }\nif ($y) include __DIR__ . '/c.php';\n",
    'b.php': '<?php\n', 'c.php': '<?php\n',
  });
  const facts = extractFacts(root);
  assert.equal(edge(facts, 'a.php', 'b.php').conditional, undefined);
  assert.equal(edge(facts, 'a.php', 'c.php').conditional, true);
});

test('php.constantFiles resolves constants declared outside the sources and must parse', t => {
  const root = tree(t, {
    'paths.origin': "<?php\nconst APP_PATH = '/srv/site/app/';\n",
    'app/sub/a.php': "<?php\nrequire_once APP_PATH . 'b.php';\n", 'app/b.php': '<?php\n',
    'bad.origin': '<?php\nconst X = ;\n',
  });
  const facts = extractFacts(root, loadConfig(configFile(t, { php: { constantFiles: ['paths.origin'] } })));
  assert.ok(edge(facts, 'app/sub/a.php', 'app/b.php'));
  assert.throws(() => extractFacts(root, loadConfig(configFile(t, { php: { constantFiles: ['bad.origin'] } }))), { code: 'constant-file-invalid' });
  assert.throws(() => extractFacts(root, loadConfig(configFile(t, { php: { constantFiles: ['nope.php'] } }))), { code: 'constant-file-missing' });
  assert.throws(() => loadConfig(configFile(t, { php: { constantFiles: ['../x.php'] } })), { code: 'config-invalid' });
});

test('exclude and roles come from the config', t => {
  const root = tree(t, { 'a.php': '<?php\n', 'vendor/lib/v.php': '<?php\n', 'skip/s.php': '<?php\n', 'tests/FooTest.php': '<?php\n' });
  const facts = extractFacts(root, loadConfig(configFile(t, { exclude: ['skip/**'] })));
  assert.deepEqual(facts.files.map(f => [f.path, f.role]), [['a.php', 'source'], ['tests/FooTest.php', 'test'], ['vendor/lib/v.php', 'generated']]);
});

test('diagram: folders become components and counted file dependencies become connections', () => {
  const ir = dependencyDiagram(extractFacts(FIXTURE));
  assert.equal(ir.diagram_type, 'architecture');
  const ids = new Set(ir.components.map(c => c.id));
  assert.ok(ir.components.every(c => /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(c.id)));
  assert.ok(ir.connections.every(c => ids.has(c.from) && ids.has(c.to) && Number(c.label) > 0));
  assert.ok(ir.connections.some(c => c.from === 'root' && c.to === 'm-lib'));
  assert.equal(new Set(ir.connections.map(c => c.id)).size, ir.connections.length);
  const capped = dependencyDiagram(extractFacts(FIXTURE), { max: 2, maxEdges: 1 });
  assert.equal(capped.components.length, 2);
  assert.ok(capped.connections.length <= 1);
  const deep = dependencyDiagram(extractFacts(FIXTURE), { depth: 2 });
  assert.ok(deep.components.some(c => c.label === 'src/Mail'));
});

test('diagram: test files are left out unless asked for', t => {
  const root = tree(t, { 'lib/B.php': '<?php class B {}\n', 'app/a.php': '<?php new B();\n', 'tests/BTest.php': '<?php new B();\n' });
  const facts = extractFacts(root);
  assert.deepEqual(dependencyDiagram(facts).components.map(c => c.label).sort(), ['app', 'lib']);
  assert.ok(dependencyDiagram(facts, { includeTests: true }).connections.some(c => c.from === 'm-tests'));
});

test('glob patterns', () => {
  assert.ok(globToRegExp('**/vendor/**').test('vendor/a/b.php'));
  assert.ok(globToRegExp('**/*.{php,inc}').test('a/b.inc'));
  assert.ok(!globToRegExp('src/*.php').test('src/a/b.php'));
});

test('CLI: writes facts and diagrams, and reports a missing PHP explicitly', t => {
  const out = path.join(tree(t, {}), 'deps.architecture.json');
  const ok = spawnSync(process.execPath, [CLI, 'diagram', FIXTURE, '--out', out], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).meta.output, 'deps.architecture.html');
  const missing = spawnSync(process.execPath, [CLI, 'facts', FIXTURE], { encoding: 'utf8', env: { ...process.env, ARCHIFY_PHP: path.join(os.tmpdir(), 'no-such-php') } });
  assert.equal(missing.status, 2);
  assert.equal(JSON.parse(missing.stderr).error.code, 'php-unavailable');
  assert.equal(spawnSync(process.execPath, [CLI], { encoding: 'utf8' }).status, 2);
});
