import YAML from 'yaml';

const bare = key => String(key).replace(/^~/, '');

function findPlugin(map, path = []) {
  if (!YAML.isMap(map)) return [];
  return map.items.flatMap(pair => {
    const key = String(pair.key?.value ?? pair.key);
    if (bare(key).startsWith('group:')) return findPlugin(pair.value, [...path, key]);
    return bare(key).split(':', 1)[0] === '@qqbot/nte' ? [{ key, value: pair.value, path }] : [];
  });
}

/** Add the new feature once; existing aliases, disablement and operator values retain ownership. */
export function addNtePlugin(source, template) {
  const document = YAML.parseDocument(source);
  const defaults = YAML.parseDocument(template);
  if (document.errors.length || defaults.errors.length) throw new Error('Cannot add NTE to invalid Koishi YAML.');
  const templates = findPlugin(defaults.get('plugins', true));
  if (!templates.length) return source;
  if (templates.length !== 1) throw new Error('The Koishi template must contain exactly one NTE plugin.');
  const entries = findPlugin(document.get('plugins', true));
  if (entries.length > 1) throw new Error('NTE is configured more than once; reconcile its plugin entries before deployment.');
  if (entries.length) return source;
  const [entry] = templates;
  let target = document.get('plugins', true);
  if (!YAML.isMap(target)) throw new Error('Koishi plugins must be a mapping.');
  for (const group of entry.path) {
    const matched = target.items.find(pair => bare(pair.key?.value ?? pair.key) === bare(group));
    if (!matched) target.set(group, document.createNode({}));
    const child = matched ? matched.value : target.get(group, true);
    if (!YAML.isMap(child)) throw new Error(`Koishi group ${group} must be a mapping.`);
    target = child;
  }
  target.set(entry.key, document.createNode(entry.value.toJSON()));
  return document.toString({ lineWidth: 0 });
}
