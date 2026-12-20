// Minimal glob support for config patterns: **, *, ?, {a,b}.
export function globToRegExp(glob) {
  let re = '', depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else if (ch === '{') { depth++; re += '(?:'; }
    else if (ch === '}' && depth) { depth--; re += ')'; }
    else if (ch === ',' && depth) re += '|';
    else re += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  if (depth) throw new Error(`Unclosed brace in glob: ${glob}`);
  return new RegExp(`^${re}$`);
}

export const matcher = globs => {
  const res = (globs || []).map(globToRegExp);
  return path => res.some(re => re.test(path));
};
