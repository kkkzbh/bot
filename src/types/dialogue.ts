import 'koishi';
import type { Session } from 'koishi';
import type { BaseMessage } from '@langchain/core/messages';
import type { PromptFragment } from '../plugins/shared/prompt-context/index.js';
import type {
  QqbotChatLunaContextOptionsLike,
  QqbotChatLunaRoomLike,
} from '../plugins/shared/chatluna-conversation.js';

/** Features that take part in a chat turn; the reply plugin fixes their order. */
export type DialogueContributorName =
  | 'attachment-archive'
  | 'sticker'
  | 'native-features'
  | 'memory'
  | 'attachment-context';

export interface DialogueTurn {
  session: Session;
  conversationId: string;
  room: QqbotChatLunaRoomLike;
  options: QqbotChatLunaContextOptionsLike & { inputMessage?: BaseMessage };
}

/** Context contributors return prompt fragments; the turn registers them in contributor order. */
export type DialogueContribution = readonly PromptFragment[] | void;

export type DialogueContributor = (turn: DialogueTurn) => DialogueContribution | Promise<DialogueContribution>;

export interface DialogueService {
  register(name: DialogueContributorName, contributor: DialogueContributor): () => void;
}

declare module 'koishi' {
  interface Context {
    qqbotDialogue: DialogueService;
  }
}
