// Light-weight scanning of workflow YAML. We don't need a full YAML parser to
// find `uses:` lines, `runs-on:` values and `secrets.X` references.

/** Strip YAML comments (naive but fine for workflow files). */
function stripComments(text) {
  return text
    .split('\n')
    .map((line) => {
      const i = line.search(/(^|\s)#/);
      return i === -1 ? line : line.slice(0, i);
    })
    .join('\n');
}

export function findUses(text) {
  const out = [];
  const lines = stripComments(text).split('\n');
  lines.forEach((line, i) => {
    const m = line.match(/^\s*-?\s*uses:\s*['"]?([^'"\s]+)['"]?/);
    if (!m) return;
    const ref = m[1];
    if (ref.startsWith('./') || ref.startsWith('docker://')) return;
    const at = ref.lastIndexOf('@');
    const path = at === -1 ? ref : ref.slice(0, at);
    const version = at === -1 ? null : ref.slice(at + 1);
    const action = path.split('/').slice(0, 2).join('/');
    out.push({ ref, action, path, version, line: i + 1 });
  });
  return out;
}

/** Major version of a ref like v3, v3.1.0, 3 -> 3. SHAs and branches -> null. */
export function majorOf(version) {
  if (!version) return null;
  const m = version.match(/^v?(\d+)(\.|$)/);
  return m ? Number(m[1]) : null;
}

export function findRunners(text) {
  const out = [];
  const lines = stripComments(text).split('\n');
  lines.forEach((line, i) => {
    const m = line.match(/^\s*runs-on:\s*(.+)$/);
    if (!m) return;
    const value = m[1].trim();
    const labels = value.startsWith('[')
      ? value.replace(/[[\]]/g, '').split(',')
      : [value];
    for (const l of labels) {
      const label = l.trim().replace(/^['"]|['"]$/g, '');
      if (label) out.push({ label, line: i + 1 });
    }
  });
  return out;
}

/** Secret names referenced as secrets.NAME or secrets['NAME']. */
export function findSecretRefs(text) {
  const names = new Set();
  const clean = stripComments(text);
  for (const m of clean.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1].toUpperCase());
  for (const m of clean.matchAll(/secrets\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g)) names.add(m[1].toUpperCase());
  return names;
}

/** `secrets: inherit` passes every secret to a reusable workflow. */
export function inheritsSecrets(text) {
  return /^\s*secrets:\s*inherit\s*$/m.test(stripComments(text));
}

/** Dynamic access like secrets[matrix.x] or toJSON(secrets) hides references. */
export function hasDynamicSecretAccess(text) {
  const clean = stripComments(text);
  return /toJSON\(\s*secrets\s*\)/i.test(clean) || /secrets\[\s*[^'"\s]/.test(clean);
}
