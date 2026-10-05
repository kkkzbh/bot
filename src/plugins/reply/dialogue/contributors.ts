import { registerPromptFragment } from '../../../shared/prompt-context/index.js';
import type {
  DialogueContributor,
  DialogueContributorName,
  DialogueService,
  DialogueTurn,
} from '../../../types/dialogue.js';

/** Ingest contributors may rewrite the input message before the reply run reads it. */
const INGEST_ORDER: readonly DialogueContributorName[] = ['attachment-archive'];

/** Context contributors run concurrently; their fragments are registered in this order. */
const CONTEXT_ORDER: readonly DialogueContributorName[] = [
  'sticker',
  'native-features',
  'memory',
  'attachment-context',
];

export class DialogueContributors implements DialogueService {
  private readonly contributors = new Map<DialogueContributorName, DialogueContributor>();

  register(name: DialogueContributorName, contributor: DialogueContributor): () => void {
    if (!INGEST_ORDER.includes(name) && !CONTEXT_ORDER.includes(name)) {
      throw new Error(`Unknown dialogue contributor: ${name}.`);
    }
    if (this.contributors.has(name)) {
      throw new Error(`Dialogue contributor ${name} is already registered.`);
    }
    this.contributors.set(name, contributor);
    return () => {
      if (this.contributors.get(name) === contributor) this.contributors.delete(name);
    };
  }

  async ingest(turn: DialogueTurn): Promise<void> {
    for (const name of INGEST_ORDER) {
      await this.contributors.get(name)?.(turn);
    }
  }

  async contextualize(turn: DialogueTurn): Promise<void> {
    const contributions = await Promise.all(
      CONTEXT_ORDER.map(async (name) => (await this.contributors.get(name)?.(turn)) ?? []),
    );
    for (const fragment of contributions.flat()) {
      registerPromptFragment(turn.conversationId, fragment);
    }
  }
}
