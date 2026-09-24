/** Native scheduled runs own their context, tool policy and delivery. */
export function ownsQqReplyTransport(invocation?: { source: { kind: string } }): boolean {
  return invocation?.source.kind !== 'trigger';
}
