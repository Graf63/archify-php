// Folder-level dependency diagram (Archify architecture JSON IR, schema_version 1)
// built from raw facts: one component per folder, one connection per folder pair,
// labelled with the number of resolved file-level dependencies.
const ROOT = '(root)';

const moduleOf = (file, depth) => {
  const parts = file.split('/').slice(0, -1);
  return parts.length ? parts.slice(0, depth).join('/') : ROOT;
};
const idOf = mod => mod === ROOT ? 'root' : `m-${mod.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function dependencyDiagram(facts, { depth = 1, max = 20, maxEdges = 30, output = 'deps.architecture.html', includeGenerated = false, includeTests = false } = {}) {
  const role = new Map(facts.files.map(f => [f.path, f.role]));
  // tests depend on everything: left in, they turn the diagram into one hub
  const kept = file => role.has(file)
    && (includeGenerated || role.get(file) !== 'generated')
    && (includeTests || role.get(file) !== 'test');
  const sizes = new Map();
  for (const f of facts.files) if (kept(f.path)) { const m = moduleOf(f.path, depth); sizes.set(m, (sizes.get(m) ?? 0) + 1); }

  const pairs = new Map(); // "from\0to" -> count of distinct file pairs
  const seen = new Set();
  for (const edge of facts.imports) {
    if (!edge.resolved || !edge.to || !kept(edge.from) || !kept(edge.to)) continue;
    const from = moduleOf(edge.from, depth), to = moduleOf(edge.to, depth);
    const filePair = `${edge.from}\0${edge.to}`;
    if (from === to || seen.has(filePair)) continue;
    seen.add(filePair);
    const key = `${from}\0${to}`;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }

  const traffic = new Map([...sizes.keys()].map(m => [m, 0]));
  for (const [key, n] of pairs) for (const m of key.split('\0')) traffic.set(m, traffic.get(m) + n);
  const modules = [...sizes.keys()].sort((a, b) => traffic.get(b) - traffic.get(a) || sizes.get(b) - sizes.get(a) || a.localeCompare(b)).slice(0, max);
  const shown = new Set(modules);
  const allEdges = [...pairs].filter(([key]) => key.split('\0').every(m => shown.has(m))).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const edges = allEdges.slice(0, maxEdges);

  const notes = [];
  const omitted = allEdges.length - edges.length;
  if (omitted) notes.push(`${omitted} lightest ${omitted === 1 ? 'dependency' : 'dependencies'} omitted`);
  return {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: {
      title: sizes.size > modules.length ? `PHP folder dependencies (top ${modules.length} of ${sizes.size})` : 'PHP folder dependencies',
      output,
      ...(notes.length ? { subtitle: notes.join('; ') } : {}),
    },
    layout: { mode: 'auto' },
    components: modules.map(m => ({
      // full path: at depth 2+, a bare last segment ("unit", "src") is ambiguous
      id: idOf(m), type: 'backend', label: m, sublabel: plural(sizes.get(m), 'file'),
    })),
    connections: edges.map(([key, n]) => {
      const [from, to] = key.split('\0');
      return { id: `${idOf(from)}--${idOf(to)}`, from: idOf(from), to: idOf(to), label: String(n) };
    }),
  };
}
