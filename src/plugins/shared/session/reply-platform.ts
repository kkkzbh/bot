/**
 * Platforms whose sessions go through the QQBot reply pipeline: QQ itself, and the
 * console sandbox (`sandbox:<id>`) used to try replies. QQ-only capabilities such as
 * voice, stickers and group files keep their own `onebot` checks.
 */
export function isReplyChatPlatform(platform: string | undefined): boolean {
  return platform === 'onebot' || Boolean(platform?.startsWith('sandbox:'));
}
