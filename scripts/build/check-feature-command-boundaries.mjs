import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const commandOwner = 'src/plugins/shared/feature-commands.ts';
const historyOwner = 'src/plugins/native-feature-chat/index.ts';

/** Enforce ownership structurally so new commands cannot omit help or history wiring. */
export function checkFeatureCommandSource(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const violations = [];
  let declaresCommands = false;
  const sends = [];
  function report(node, reason) {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    violations.push(`${path}:${line + 1}: ${reason}`);
  }
  function visit(node) {
    if (ts.isNewExpression(node) && node.expression.getText(file) === 'FeatureCommands') declaresCommands = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (method === 'command' && path !== commandOwner) report(node, 'Register commands through FeatureCommands.');
      if (method === 'registerCapability' && path !== commandOwner) report(node, 'FeatureCommands owns command knowledge registration.');
      if ((method === 'sendReply' || method === 'recordExchange')
        && path !== commandOwner && path !== historyOwner) report(node, 'FeatureCommands owns command delivery and history.');
      if (method === 'send') sends.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (declaresCommands) for (const node of sends) report(node, 'Command handlers return replies; shared delivery sends them.');
  return violations;
}

export function checkFeatureCommandTree(root) {
  const violations = [];
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith('.ts')) violations.push(...checkFeatureCommandSource(relative(root, path).split('\\').join('/'), readFileSync(path, 'utf8')));
    }
  }
  visit(join(root, 'src'));
  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const violations = checkFeatureCommandTree(root);
  if (violations.length) { console.error(violations.join('\n')); process.exitCode = 1; }
  else console.log('Feature command ownership checks passed.');
}
