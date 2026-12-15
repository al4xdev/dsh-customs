import { createHash } from 'node:crypto';

// The Docker profile seed copies the official preset declarations without native
// plan mode: managed-plans owns `/plan`, and the TUI fork's externalPlanCommand expects
// no plan-mode row. The filter cuts only the `planning` group out of the literal
// text, so every other row keeps its exact source, `!!js` expressions included,
// rather than a hand-maintained approximation of the tool list.

const hash = data => createHash('sha256').update(data).digest('hex');
const fail = message => { throw Error(message); };
// `!!js` stays tagged data here; it is never evaluated while filtering.
const jsTag = { tag: 'tag:yaml.org,2002:js', resolve: value => ({ __jsExpr: value }) };

function parse(YAML, source) {
  const doc = YAML.parseDocument(source, { customTags: [jsTag], keepSourceTokens: true });
  if (doc.errors.length) fail(`Invalid YAML: ${doc.errors[0].message}`);
  return doc;
}
function yamlValue(YAML, source) { return parse(YAML, source).toJS(); }
function allRows(rows) {
  return rows.flatMap(row => [row, ...(row.group && Array.isArray(row.config) ? allRows(row.config) : [])]);
}

export function filterPreset(source, id, YAML) {
  const doc = parse(YAML, source);
  const rows = doc.contents?.items?.[0]?.get?.('insert');
  if (doc.contents?.items?.length !== 1 || rows?.items?.length !== 1) fail(`Unsupported official ${id} declaration shape`);
  const row = rows.items[0], config = row.get('config'), plugins = config?.get?.('plugins');
  if (row.get('name') !== '@deepseek-ai/dsh-agent-preset' || config?.get?.('id') !== id || !plugins?.items?.length) fail(`Invalid official preset: ${id}`);
  const original = plugins.toJSON();
  const planning = plugins.items.filter(item => item.get?.('id') === 'planning');
  if (id === 'minimal') {
    if (planning.length || allRows(original).some(row => row.name === '@deepseek-ai/dsh-plan-mode')) fail('Minimal unexpectedly owns native planning');
    return { id, untouched: true, originalSha256: hash(source) };
  }
  if (planning.length !== 1) fail(`Expected one planning group in ${id}`);
  const group = planning[0].toJSON();
  if (group.group !== true || group.isolate?.planMode !== true || group.config?.length !== 1 || group.config[0].name !== '@deepseek-ai/dsh-plan-mode') fail(`Refusing mixed/unknown planning group in ${id}`);
  const startLine = offset => source.lastIndexOf('\n', offset) + 1;
  const endLine = offset => {
    let end = offset - 1;
    while (end > 0 && /[\r\n]/.test(source[end])) end--;
    const newline = source.indexOf('\n', end);
    return newline < 0 ? source.length : newline + 1;
  };
  const start = startLine(plugins.items[0].range[0]);
  const end = endLine(plugins.items.at(-1).range[2]);
  const cutStart = startLine(planning[0].range[0]), cutEnd = endLine(planning[0].range[2]);
  const indent = /^ */.exec(source.slice(start))[0].length;
  const content = (source.slice(start, cutStart) + source.slice(cutEnd, end)).split('\n').map(line => line.startsWith(' '.repeat(indent)) ? line.slice(indent) : line).join('\n');
  const retained = yamlValue(YAML, content);
  const expected = original.filter(row => row.id !== 'planning');
  if (JSON.stringify(retained) !== JSON.stringify(expected) || allRows(retained).some(row => row.name === '@deepseek-ai/dsh-plan-mode')) fail(`Preset filter changed non-planning data: ${id}`);
  return { id, content, order: config.get('order'), originalSha256: hash(source), sha256: hash(content), retainedRows: allRows(retained).length };
}
