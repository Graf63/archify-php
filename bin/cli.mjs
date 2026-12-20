#!/usr/bin/env node
// archify-php: PHP dependency facts and folder diagrams for Archify, tokenized by
// the installed PHP CLI. The analyzed project is never executed. See README.md.
import fs from 'node:fs';
import { loadConfig, extractFacts, withoutSource, UsageError } from '../src/facts.mjs';
import { dependencyDiagram } from '../src/diagram.mjs';

const USAGE = `Usage:
  archify-php facts <root> [--config file] [--out facts.json] [--no-source]
  archify-php diagram <root> [--config file] [--out deps.architecture.json] [--depth 1] [--max 20] [--max-edges 30] [--include-generated] [--include-tests]

facts    writes raw facts (files, include and class dependencies, functions) in
         Archify Code Analysis' raw-facts format (schema_version 1). Each file's
         source text is included unless --no-source is given.
diagram  writes an Archify architecture diagram of folder dependencies.
         Render it with: node <archify>/bin/archify.mjs render architecture deps.architecture.json
`;

const args = process.argv.slice(2);
const [command] = args;
const valued = new Set(['--config', '--out', '--depth', '--max', '--max-edges']);
const value = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const number = (flag, fallback) => {
  const raw = value(flag);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) { process.stderr.write(`${flag} needs a positive integer\n`); process.exit(2); }
  return n;
};
const root = args.slice(1).find((arg, i) => !arg.startsWith('--') && !valued.has(args[i]));
if (args.includes('--help') || !['facts', 'diagram'].includes(command) || !root) {
  process.stderr.write(USAGE);
  process.exit(args.includes('--help') ? 0 : 2);
}

try {
  const facts = extractFacts(root, loadConfig(value('--config')));
  const output = command === 'facts'
    ? (args.includes('--no-source') ? withoutSource(facts) : facts)
    : dependencyDiagram(facts, {
      depth: number('--depth', 1), max: number('--max', 20), maxEdges: number('--max-edges', 30),
      includeGenerated: args.includes('--include-generated'), includeTests: args.includes('--include-tests'),
      output: (value('--out') || 'deps.architecture.json').replace(/\\/g, '/').split('/').pop().replace(/\.json$/i, '') + '.html',
    });
  const json = `${JSON.stringify(output, null, 2)}\n`;
  if (value('--out')) fs.writeFileSync(value('--out'), json); else process.stdout.write(json);
  if (facts.parse_errors?.length) process.stderr.write(`${facts.parse_errors.length} file(s) could not be parsed; see parse_errors in the facts.\n`);
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  process.stderr.write(`${JSON.stringify({ error: { code: error.code, message: error.message, ...(error.evidence ? { evidence: error.evidence } : {}) } }, null, 2)}\n`);
  process.exit(2);
}
