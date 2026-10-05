import type { Context } from 'koishi';
import type { DialogueContributor, DialogueContributorName } from '../../types/dialogue.js';

/** Takes part in chat turns while the reply plugin is loaded; the feature itself stays independent of it. */
export function contributeToDialogue(ctx: Context, name: DialogueContributorName, contributor: DialogueContributor): void {
  ctx.inject(['qqbotDialogue'], (scope) => {
    scope.effect(() => scope.qqbotDialogue.register(name, contributor));
  });
}
