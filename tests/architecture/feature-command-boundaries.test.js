import { expect, it } from 'vitest';
import { checkFeatureCommandSource, checkFeatureCommandTree } from '../../scripts/build/check-feature-command-boundaries.mjs';

it('rejects registrations, sends and history wiring outside their owner', () => {
  const violations = checkFeatureCommandSource('src/plugins/example/index.ts', `
    ctx.command('example').action(handler);
    ctx.nativeFeatureChat.registerCapability(capability);
    bridge.sendReply(session, value);
    new FeatureCommands(ctx, metadata, async session => { await session.send('reply'); });
  `);
  expect(violations).toHaveLength(4);
  expect(checkFeatureCommandSource('src/plugins/example/index.ts', `
    new FeatureCommands(ctx, metadata, async () => featureReply(card, contextText)).add('example', 'Example', () => 'show');
  `)).toEqual([]);
});

it('keeps every first-party command inside the common boundary', () => {
  expect(checkFeatureCommandTree(process.cwd())).toEqual([]);
});
