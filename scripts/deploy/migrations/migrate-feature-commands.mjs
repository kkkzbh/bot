import YAML from 'yaml';

// Deployment-only move to native feature commands. Each plugin's group whitelist
// becomes its Koishi plugin filter, and bare group triggering is retired: the root
// prefix is cleared so group commands are addressed with @, as the template does.
const COMMAND_PLUGINS = ['@qqbot/zyh', '@qqbot/hbu-second-class', '@qqbot/hbu-jw', '@qqbot/chaoxing', '@qqbot/genshin'];
// An empty summary whitelist enabled every group, so it needs no filter.
const SUMMARY_PLUGIN = '@qqbot/group-summary';
const RETIRED_FIELDS = ['allowedGroups', 'naturalTriggerEnabled', 'naturalTriggerGroups'];

const direct = { $eq: [{ $: 'isDirect' }, true] };

export function featureFilter(groups) {
  return groups.length ? { $or: [direct, { $in: [{ $: 'guildId' }, groups] }] } : direct;
}

function parseGroups(value, plugin) {
  if (value == null || value === '') return [];
  const items = Array.isArray(value) ? value : typeof value === 'number' ? [value] : typeof value === 'string' ? value.split(',') : null;
  if (!items || (typeof value === 'string' && value.includes('${{'))) {
    throw new Error(`Cannot migrate ${plugin}.allowedGroups: expected literal group ids.`);
  }
  const groups = items.map(item => String(item).trim().replace(/^(?:group|guild):/, '')).filter(Boolean);
  for (const group of groups) {
    if (!/^[^:\s,]+$/.test(group)) throw new Error(`Cannot migrate ${plugin}.allowedGroups: invalid group id ${JSON.stringify(group)}.`);
  }
  return [...new Set(groups)];
}

export function migrateFeatureCommands(source) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  let changed = false;
  function visit(group) {
    if (!YAML.isMap(group)) return;
    for (const pair of group.items) {
      const key = String(pair.key.value).replace(/^~/, '');
      if (key.startsWith('group:')) { visit(pair.value); continue; }
      const plugin = key.split(':')[0];
      if (!COMMAND_PLUGINS.includes(plugin) && plugin !== SUMMARY_PLUGIN) continue;
      const settings = pair.value;
      if (!YAML.isMap(settings) || !RETIRED_FIELDS.some(field => settings.has(field))) continue;
      const groups = parseGroups(settings.toJSON().allowedGroups, plugin);
      for (const field of RETIRED_FIELDS) settings.delete(field);
      changed = true;
      if (plugin === SUMMARY_PLUGIN && !groups.length) continue;
      if (settings.has('$filter')) {
        throw new Error(`Cannot migrate ${plugin}: it has both allowedGroups and a plugin filter; reconcile them before deployment.`);
      }
      const at = settings.items.filter(item => String(item.key.value).startsWith('$')).length;
      settings.items.splice(at, 0, document.createPair('$filter', featureFilter(groups)));
    }
  }
  visit(document.get('plugins', true));
  if (!changed) return source;
  if (!document.has('prefix')) {
    const at = document.contents.items.findIndex(pair => String(pair.key.value) === 'plugins');
    document.contents.items.splice(Math.max(at, 0), 0, document.createPair('prefix', []));
  }
  return document.toString({ lineWidth: 0 });
}
