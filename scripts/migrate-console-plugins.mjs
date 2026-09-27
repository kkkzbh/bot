import YAML from 'yaml';

// Deployment-only adoption of plugins added to the template after the operator YAML was adopted.
// A plugin already present in any form, including disabled (~), keeps the operator's configuration.
export const ADOPTED_PLUGINS = ['sandbox', '@qqbot/group-summary', '@qqbot/memory'];

// Service bindings added to an already adopted plugin; each missing key is copied from the template.
export const BACKFILLED_PLUGIN_FIELDS = { '@qqbot/memory': ['embeddingBaseUrl', 'embeddingApiKey'] };

const bare = key => String(key).replace(/^~/, '');
const pluginName = key => bare(key).split(':', 1)[0];
const groupId = key => bare(key).startsWith('group:') ? bare(key).slice(6) : null;

function findPlugin(map, name, path = []) {
  if (!YAML.isMap(map)) return null;
  for (const [index, pair] of map.items.entries()) {
    const key = String(pair.key?.value ?? pair.key);
    const id = groupId(key);
    if (id !== null) {
      const found = findPlugin(pair.value, name, [...path, id]);
      if (found) return found;
    } else if (!key.startsWith('$') && pluginName(key) === name) {
      return { map, index, pair, path };
    }
  }
  return null;
}

function findGroup(map, id) {
  if (!YAML.isMap(map)) return null;
  for (const pair of map.items) {
    const key = String(pair.key?.value ?? pair.key);
    if (groupId(key) === null) continue;
    if (groupId(key) === id) return pair.value;
    const found = findGroup(pair.value, id);
    if (found) return found;
  }
  return null;
}

export function adoptConsolePlugins(source, template) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  const plugins = document.get('plugins', true);
  const templatePlugins = YAML.parseDocument(template).get('plugins', true);
  let changed = false;
  for (const name of ADOPTED_PLUGINS) {
    if (findPlugin(plugins, name)) continue;
    const entry = findPlugin(templatePlugins, name);
    if (!entry) continue;
    const target = findGroup(plugins, entry.path.at(-1)) ?? findGroup(plugins, 'qqbot');
    if (!target) throw new Error(`Cannot place the ${name} plugin: the qqbot plugin group is missing.`);
    const previous = entry.map.items[entry.index - 1];
    const anchor = previous ? target.items.findIndex(pair => bare(pair.key?.value ?? pair.key) === bare(previous.key?.value ?? previous.key)) : -1;
    const pair = document.createPair(entry.pair.key.value, entry.pair.value?.toJSON?.() ?? {});
    target.items.splice(anchor < 0 ? target.items.length : anchor + 1, 0, pair);
    changed = true;
  }
  for (const [name, fields] of Object.entries(BACKFILLED_PLUGIN_FIELDS)) {
    const current = findPlugin(plugins, name);
    const entry = findPlugin(templatePlugins, name);
    if (!current || !entry || !YAML.isMap(entry.pair.value)) continue;
    if (!YAML.isMap(current.pair.value)) current.pair.value = document.createNode({});
    for (const field of fields) {
      if (current.pair.value.has(field) || !entry.pair.value.has(field)) continue;
      current.pair.value.set(field, entry.pair.value.get(field));
      changed = true;
    }
  }
  return changed ? document.toString() : source;
}
