# Reply history reconciliation

This contract covers the shared ChatLuna history writer used by native features and automation, and its delivery reconciliation tests. The QQ main dialogue owns its active context and visible-message projection separately; see [dialogue core](dialogue-core.md).

Implementation: `src/plugins/shared/chatluna-history.ts`; regression coverage: `tests/reply-history-sqlite.test.ts` and the ChatLuna history tests.

## Ownership and ordering

ChatLuna serializes model execution with its conversation lock. QQ delivery
finishes after that lock is released. Native features, scheduled messages and
realtime input can append history before delivery reconciliation obtains the
lock. A request therefore owns a range of history, rather than the current tail.

The range begins at its human message carrying `chatluna.requestId`. It ends at
the next foreign request owner or human/system boundary. Each external write
batch receives its own history request ID, including standalone assistant
notifications. Human updates
accepted during model execution carry the same request ID and remain in that
range. Model execution holds the lock while persisting these messages, so
external writers cannot interleave inside the range.

Every external history writer acquires the same conversation lock. Lock
ownership is not supplied as a boolean or mode by callers. Reconciliation also
acquires that lock and reloads the committed history before locating the range.

## Transaction and replay

Reconciliation retains the request's human inputs, replaces its internal
assistant/tool output with confirmed visible text, and reconnects the first
successor. Cancellation removes the request range. Earlier messages and later
exchanges retain their IDs, content, metadata, timestamps and order. The
conversation's latest pointer remains on the later exchange when one exists.
Relinking updates only `parentId`; it does not round-trip unrelated nullable
JSON fields through the database driver. These writes and removals commit in
one database transaction.

The final assistant row has a deterministic request-scoped ID and a stable
timestamp. Repeating an already committed reconciliation performs no writes,
including no timestamp update. QQ checkpoints record reconciliation intent
before history changes and become reconciled afterwards. Recovery uses the
saved intent and confirmed receipts; it does not resend messages. A genuinely
missing retained request remains a recovery error. A previously committed
cancellation can be recognized from its saved drop intent.

## Cache behavior

History writes refresh the existing ChatInterface's history under the lock.
They preserve the model interface, chat counters and other per-interface state.
Replacing the interface is reserved for configuration changes or explicit cache
clearing.

Model-side KV reuse depends on the rendered input prefix. Reconciliation leaves
the prefix before the affected request unchanged. Finalizing raw tool output
into confirmed visible text can change the input from that request onwards;
the later suffix cannot be claimed as a reusable prefix across that change.
Repeated recovery leaves the finalized history unchanged. Stable row IDs alone
do not prove provider cache hits: actual hit rates must be measured from the
provider's cache usage counters. The regression tests verify prefix equality,
stable replay, retained successors and interface reuse without claiming a
provider-side hit rate.

## Regression coverage

- A native exchange and realtime input arrive between model completion and
  delivery reconciliation.
- Retain and cancel operations preserve later exchanges and the earlier prefix.
- Aggregated human inputs remain associated with their request.
- Failure while reconnecting successors rolls the transaction back.
- Restart/replay preserves finalized rows and conversation timestamps.
- History refresh preserves the model interface and subsequent parent links.
- The real SQLite driver recovers a failed delivery checkpoint, preserves raw
  successor columns including SQL NULL, and replays without changing rows.
