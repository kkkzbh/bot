import './fixtures.js';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OWNED_GROUP_ID, OWNED_USER_ID, OWNERSHIP_TOKEN, createOwnershipJournal, createTempDir, shared, sqlite } from './fixtures.js';

describe('cleanup-probe-chat-state.sh', () => {
  it('restores the owned binding and removes only state at the probe user/group intersection', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const journalPath = createOwnershipJournal(dir);
    const ownershipDir = join(dir, 'probe-ownership');
    const marker = JSON.stringify({
      qqbotProbe: {
        schemaVersion: 1,
        token: OWNERSHIP_TOKEN,
        userId: OWNED_USER_ID,
        groupId: OWNED_GROUP_ID,
      },
    });
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    writeFileSync(dbPath, '');
    execFileSync(
      'sqlite3',
      [
        dbPath,
        `
create table chathub_room (roomId integer primary key, roomName text, conversationId text, roomMasterId text, visibility text, preset text, model text, chatMode text, password text, autoUpdate integer, updatedTime integer);
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chathub_room_member (userId text, roomId integer, roomPermission text, mute integer, primary key (userId, roomId));
create table chathub_room_group_member (groupId text, roomId integer, primary key (groupId, roomId));
create table chathub_user (userId text, defaultRoomId integer, groupId text, primary key (userId, groupId));
create table chatluna_message (id text primary key, parentId text, role text, conversationId text, content blob);
create table reply_delivery_checkpoint (requestId text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'probe-conversation', 'previous-conversation', 200);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'qqbot-probe:${OWNERSHIP_TOKEN}', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chathub_room values (147, 'qqbot-probe:${OWNERSHIP_TOKEN}', 'legacy-probe-conversation', '${OWNED_USER_ID}', 'template_clone', '', '', '', '', 0, 0);
insert into chatluna_conversation values ('legacy-probe-conversation', null, 'qqbot-probe:${OWNERSHIP_TOKEN}', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chathub_room_member values ('${OWNED_USER_ID}', 147, 'owner', 0);
insert into chathub_room_group_member values ('${OWNED_GROUP_ID}', 147);
insert into chathub_user values ('${OWNED_USER_ID}', 147, '${OWNED_GROUP_ID}');
insert into chatluna_message values ('msg-1', null, 'human', 'probe-conversation', 'hello');
insert into chatluna_message values ('msg-2', null, 'human', 'legacy-probe-conversation', 'hello');
insert into reply_delivery_checkpoint values ('reply-probe', 'probe-conversation');
insert into reply_delivery_checkpoint values ('reply-legacy-probe', 'legacy-probe-conversation');
insert into reply_delivery_checkpoint values ('reply-real', 'previous-conversation');
        `,
      ],
      { encoding: 'utf8' },
    );

    execFileSync('bash', [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        QQBOT_KOISHI_DB_PATH: dbPath,
        QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
      },
    });

    expect(sqlite(dbPath, "select count(*) from chathub_room where roomId = 147;")).toBe('0');
    expect(sqlite(dbPath, `select activeConversationId || '|' || coalesce(lastConversationId, '') from chatluna_binding where bindingKey = '${bindingKey}';`)).toBe('previous-conversation|');
    expect(sqlite(dbPath, "select count(*) from chatluna_conversation where id in ('probe-conversation', 'legacy-probe-conversation');")).toBe('0');
    expect(sqlite(dbPath, "select count(*) from chatluna_message where conversationId in ('probe-conversation', 'legacy-probe-conversation');")).toBe('0');
    expect(sqlite(dbPath, "select count(*) from reply_delivery_checkpoint where requestId in ('reply-probe', 'reply-legacy-probe');")).toBe('0');
    expect(sqlite(dbPath, "select count(*) from reply_delivery_checkpoint where requestId = 'reply-real';")).toBe('1');
    expect(sqlite(dbPath, "select count(*) from chathub_room_member where roomId = 147;")).toBe('0');
    expect(sqlite(dbPath, `select count(*) from chathub_user where userId = '${OWNED_USER_ID}' and groupId = '${OWNED_GROUP_ID}';`)).toBe('0');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('refuses to delete an owned room after a foreign member is attached', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const journalPath = createOwnershipJournal(dir);
    const ownershipDir = join(dir, 'probe-ownership');
    const marker = JSON.stringify({
      qqbotProbe: {
        schemaVersion: 1,
        token: OWNERSHIP_TOKEN,
        userId: OWNED_USER_ID,
        groupId: OWNED_GROUP_ID,
      },
    });
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    writeFileSync(dbPath, '');
    sqlite(dbPath, `
create table chathub_room (roomId integer primary key, roomName text, conversationId text, roomMasterId text);
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chathub_room_member (userId text, roomId integer, primary key (userId, roomId));
create table chathub_user (userId text, defaultRoomId integer, groupId text, primary key (userId, groupId));
create table chatluna_message (id text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'probe-conversation', 'previous-conversation', 200);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'probe', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chatluna_conversation values ('legacy-probe-conversation', null, 'legacy', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chathub_room values (147, 'qqbot-probe:${OWNERSHIP_TOKEN}', 'legacy-probe-conversation', '${OWNED_USER_ID}');
insert into chathub_room_member values ('${OWNED_USER_ID}', 147);
insert into chathub_room_member values ('10001', 147);
insert into chathub_user values ('${OWNED_USER_ID}', 147, '${OWNED_GROUP_ID}');
insert into chatluna_message values ('probe-message', 'probe-conversation');
insert into chatluna_message values ('legacy-message', 'legacy-probe-conversation');
    `);

    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          QQBOT_KOISHI_DB_PATH: dbPath,
          QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
        },
      },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('foreign user member');
    expect(sqlite(dbPath, 'select count(*) from chathub_room where roomId=147;')).toBe('1');
    expect(sqlite(dbPath, 'select count(*) from chatluna_message;')).toBe('2');
    expect(existsSync(journalPath)).toBe(true);
  });

  it('refuses cleanup when the conversation or binding ownership marker changed', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const ownershipDir = join(dir, 'probe-ownership');
    const journalPath = createOwnershipJournal(dir);
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    writeFileSync(dbPath, '');
    sqlite(dbPath, `
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chatluna_message (id text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'probe-conversation', null, 200);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'probe', '${OWNED_USER_ID}', '{"qqbotProbe":{"token":"somebody-else"}}', null, 0);
    `);

    expect(() => execFileSync('bash', [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        QQBOT_KOISHI_DB_PATH: dbPath,
        QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
      },
    })).toThrow();
    expect(sqlite(dbPath, `select activeConversationId from chatluna_binding where bindingKey = '${bindingKey}';`)).toBe('probe-conversation');
    expect(sqlite(dbPath, "select count(*) from chatluna_conversation where id = 'probe-conversation';")).toBe('1');
    expect(existsSync(journalPath)).toBe(true);
  });

  it('refuses cleanup when another conversation took over the probe binding', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const ownershipDir = join(dir, 'probe-ownership');
    const journalPath = createOwnershipJournal(dir);
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    const marker = JSON.stringify({
      qqbotProbe: {
        schemaVersion: 1,
        token: OWNERSHIP_TOKEN,
        userId: OWNED_USER_ID,
        groupId: OWNED_GROUP_ID,
      },
    });
    writeFileSync(dbPath, '');
    sqlite(dbPath, `
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chatluna_message (id text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'foreign-conversation', null, 200);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'probe', '${OWNED_USER_ID}', '${marker}', null, 0);
    `);

    const result = spawnSync('bash', [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        QQBOT_KOISHI_DB_PATH: dbPath,
        QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
      },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Active binding is no longer owned');
    expect(sqlite(dbPath, `select activeConversationId from chatluna_binding where bindingKey = '${bindingKey}';`)).toBe('foreign-conversation');
    expect(sqlite(dbPath, "select count(*) from chatluna_conversation where id = 'probe-conversation';")).toBe('1');
    expect(existsSync(journalPath)).toBe(true);
  });

  it('rolls back every deletion when an in-transaction ownership guard fails', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const ownershipDir = join(dir, 'probe-ownership');
    const journalPath = createOwnershipJournal(dir);
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    const marker = JSON.stringify({
      qqbotProbe: {
        schemaVersion: 1,
        token: OWNERSHIP_TOKEN,
        userId: OWNED_USER_ID,
        groupId: OWNED_GROUP_ID,
      },
    });
    writeFileSync(dbPath, '');
    sqlite(dbPath, `
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chatluna_message (id text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'probe-conversation', 'previous-conversation', 200);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'probe', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chatluna_message values ('probe-message', 'probe-conversation');
create trigger refuse_binding_restore before update on chatluna_binding
when old.bindingKey='${bindingKey}'
begin
  select raise(ignore);
end;
    `);

    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          QQBOT_KOISHI_DB_PATH: dbPath,
          QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
        },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('CHECK constraint failed');
    expect(sqlite(dbPath, `select activeConversationId from chatluna_binding where bindingKey='${bindingKey}';`)).toBe('probe-conversation');
    expect(sqlite(dbPath, "select count(*) from chatluna_conversation where id='probe-conversation';")).toBe('1');
    expect(sqlite(dbPath, "select count(*) from chatluna_message where id='probe-message';")).toBe('1');
    expect(existsSync(journalPath)).toBe(true);
  });

  it('finishes journal recovery after the binding was restored but owned rows remain', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    const ownershipDir = join(dir, 'probe-ownership');
    const journalPath = createOwnershipJournal(dir);
    const bindingKey = `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`;
    const marker = JSON.stringify({
      qqbotProbe: {
        schemaVersion: 1,
        token: OWNERSHIP_TOKEN,
        userId: OWNED_USER_ID,
        groupId: OWNED_GROUP_ID,
      },
    });
    writeFileSync(dbPath, '');
    sqlite(dbPath, `
create table chatluna_binding (bindingKey text primary key, activeConversationId text, lastConversationId text, updatedAt integer);
create table chatluna_conversation (id text primary key, bindingKey text, title text, createdBy text, additional_kwargs text, latestMessageId text, updatedAt integer);
create table chatluna_message (id text primary key, conversationId text);
insert into chatluna_binding values ('${bindingKey}', 'previous-conversation', null, 100);
insert into chatluna_conversation values ('probe-conversation', '${bindingKey}', 'probe', '${OWNED_USER_ID}', '${marker}', null, 0);
insert into chatluna_message values ('message-1', 'probe-conversation');
    `);

    execFileSync('bash', [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        QQBOT_KOISHI_DB_PATH: dbPath,
        QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
      },
    });
    expect(sqlite(dbPath, `select activeConversationId from chatluna_binding where bindingKey = '${bindingKey}';`)).toBe('previous-conversation');
    expect(sqlite(dbPath, "select count(*) from chatluna_conversation where id = 'probe-conversation';")).toBe('0');
    expect(sqlite(dbPath, "select count(*) from chatluna_message where conversationId = 'probe-conversation';")).toBe('0');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('refuses a journal for the live acceptance group', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'koishi.db');
    writeFileSync(dbPath, '');
    const ownershipDir = join(dir, 'probe-ownership');
    const journalPath = createOwnershipJournal(dir, {
      groupId: shared.LIVE_ACCEPTANCE_GROUP_ID,
      phase: 'reserved',
      bindingKey: null,
      conversationId: null,
      previousBinding: null,
    });
    const result = spawnSync('bash', [resolve(process.cwd(), 'scripts/probes/cleanup-probe-chat-state.sh'), journalPath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        QQBOT_KOISHI_DB_PATH: dbPath,
        QQBOT_PROBE_OWNERSHIP_DIR: ownershipDir,
      },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Refusing to clean the live acceptance group');
    expect(existsSync(journalPath)).toBe(true);
  });
});
