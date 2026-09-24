import YAML from 'yaml';

// Deployment-only adoption of the template's plugin groups and labels.
// A flat operator tree is regrouped once; afterwards operator regrouping is preserved and labels only fill gaps.
const bare = key => String(key).replace(/^~/, '');
const isMeta = key => String(key).startsWith('$');
const pluginName = key => bare(key).split(':', 1)[0];
const groupId = key => bare(key).startsWith('group:') ? bare(key).slice(6) : null;
const rootGroup = map => YAML.isMap(map) ? map.items.find(pair => groupId(pair.key.value) === 'qqbot') : undefined;

function templateLayout(template) {
  const root = rootGroup(YAML.parseDocument(template).get('plugins', true));
  if (!root) throw new Error('Console template is missing the qqbot plugin group.');
  const groups = new Map();
  const plugins = new Map();
  (function visit(map, path) {
    for (const pair of map.items) {
      if (isMeta(pair.key.value)) continue;
      const id = groupId(pair.key.value);
      const meta = YAML.isMap(pair.value) ? Object.fromEntries(pair.value.items
        .filter(item => isMeta(item.key.value)).map(item => [String(item.key.value), item.value?.toJSON?.() ?? item.value])) : {};
      if (id === null) plugins.set(pluginName(pair.key.value), { path, label: meta.$label, order: plugins.size });
      else {
        groups.set(id, meta);
        visit(pair.value, [...path, id]);
      }
    }
  })(root.value, []);
  return { groups, plugins, rootMeta: Object.fromEntries(root.value.items
    .filter(item => isMeta(item.key.value)).map(item => [String(item.key.value), item.value?.toJSON?.() ?? item.value])) };
}

export function migrateConsoleLayout(source, template) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  const rootPair = rootGroup(document.get('plugins', true));
  if (!rootPair || !YAML.isMap(rootPair.value)) return source;
  const layout = templateLayout(template);
  const root = rootPair.value;
  let changed = false;

  const flat = !root.items.some(pair => groupId(pair.key.value) !== null);
  if (flat && root.items.some(pair => layout.plugins.get(pluginName(pair.key.value))?.path.length)) {
    const meta = root.items.filter(pair => isMeta(pair.key.value) && String(pair.key.value) !== '$collapsed');
    const plugins = root.items.filter(pair => !isMeta(pair.key.value));
    const tree = { children: new Map(), pairs: [] };
    for (const pair of plugins) {
      const path = layout.plugins.get(pluginName(pair.key.value))?.path ?? [];
      let node = tree;
      for (const id of path) {
        if (!node.children.has(id)) node.children.set(id, { children: new Map(), pairs: [] });
        node = node.children.get(id);
      }
      node.pairs.push(pair);
    }
    const order = [...layout.groups.keys()];
    const rank = pair => layout.plugins.get(pluginName(pair.key.value))?.order ?? Infinity;
    const build = (node, groupMeta = {}) => {
      const map = document.createNode(groupMeta);
      map.flow = false;
      const groups = [...node.children.entries()].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
      for (const [id, child] of groups) map.items.push(document.createPair(`group:${id}`, build(child, layout.groups.get(id))));
      map.items.push(...[...node.pairs].sort((a, b) => rank(a) - rank(b)));
      return map;
    };
    const rebuilt = build(tree);
    rebuilt.items.unshift(...meta);
    rootPair.value = rebuilt;
    changed = true;
  }

  function label(map, text) {
    if (!text || map.has('$label')) return;
    map.flow = false;
    map.items.unshift(document.createPair('$label', text));
    changed = true;
  }
  (function visit(pair) {
    const id = groupId(pair.key.value);
    const text = id === 'qqbot' ? layout.rootMeta.$label
      : id !== null ? layout.groups.get(id)?.$label
      : layout.plugins.get(pluginName(pair.key.value))?.label;
    if (text && (pair.value == null || (YAML.isScalar(pair.value) && pair.value.value == null))) pair.value = document.createNode({});
    if (!YAML.isMap(pair.value)) return;
    label(pair.value, text);
    if (id !== null) for (const child of pair.value.items) if (!isMeta(child.key.value)) visit(child);
  })(rootPair);
  return changed ? document.toString({ lineWidth: 0 }) : source;
}
