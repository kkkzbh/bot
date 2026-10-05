import YAML from 'yaml';

// Deployment-only migration. The natural trigger settings plugin and its listener became one plugin:
// the settings entry keeps its alias, position and values under the listener's package, and the
// separate listener entry goes away. The listener's enabled state decides whether triggering stays on.
const SETTINGS = '@qqbot/natural-trigger-config';
const LISTENER = '@qqbot/triggers-group-natural';

const bare = key => String(key).replace(/^~/, '');
const pluginName = key => bare(key).split(':', 1)[0];

function findEntries(map, name, found = []) {
  if (!YAML.isMap(map)) return found;
  for (const pair of map.items) {
    const key = String(pair.key?.value ?? pair.key);
    if (bare(key).startsWith('group:')) findEntries(pair.value, name, found);
    else if (!key.startsWith('$') && pluginName(key) === name) found.push({ map, pair, key });
  }
  return found;
}

export function migrateNaturalTriggerPlugin(source) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  const plugins = document.get('plugins', true);
  const settings = findEntries(plugins, SETTINGS);
  if (!settings.length) return source;
  const listeners = findEntries(plugins, LISTENER);
  if (settings.length > 1 || listeners.length > 1) {
    throw new Error('Natural trigger configuration has more than one settings or listener entry; reconcile them before deployment.');
  }
  const [entry] = settings;
  const [listener] = listeners;
  if (listener && YAML.isMap(listener.pair.value)
    && listener.pair.value.items.some(item => !String(item.key.value).startsWith('$'))) {
    throw new Error('The natural trigger listener entry has its own settings; reconcile them before deployment.');
  }

  const disabled = !listener || listener.key.startsWith('~');
  const alias = bare(entry.key).slice(SETTINGS.length + 1);
  entry.pair.key = document.createNode(`${disabled ? '~' : ''}${LISTENER}:${alias}`);
  if (listener) {
    if (YAML.isMap(listener.pair.value)) {
      if (!YAML.isMap(entry.pair.value)) entry.pair.value = document.createNode({});
      for (const item of listener.pair.value.items) {
        const key = String(item.key.value);
        if (key !== '$label' && !entry.pair.value.has(key)) entry.pair.value.set(key, item.value);
      }
    }
    listener.map.items.splice(listener.map.items.indexOf(listener.pair), 1);
  }
  return document.toString({ lineWidth: 0 });
}
