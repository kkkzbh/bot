import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReplyPromptCompilerInput, compileReplyPromptEnvelope } from '../src/plugins/reply/prompt/compiler.js';
import {
  beginPromptAssemblyTurn,
  clearPromptAssemblyTurn,
  compilePromptEnvelope,
  registerPromptFragment,
} from '../src/plugins/shared/prompt-context/index.js';
import { resolveChatlunaSiblingPackageRoot, resolveChatlunaSourceRoot } from './helpers/chatluna-paths.js';


describe('chatluna prompt pollution regression', () => {
  afterEach(() => {
    clearPromptAssemblyTurn('conv-prompt-pollution');
  });

  it('keeps reference fragments out of system messages', () => {
    beginPromptAssemblyTurn('conv-prompt-pollution');
    registerPromptFragment('conv-prompt-pollution', {
      source: 'qqbot_turn_context',
      title: 'User Turn Metadata',
      authority: 'reference',
      trust: 'trusted',
      ttl: 'turn',
      channel: 'required',
      payload: {
        kind: 'json',
        value: {
          user_name: '小祥',
          local_time: '2026-03-21 12:00:00',
        },
      },
    });

    const envelope = compilePromptEnvelope('conv-prompt-pollution');
    expect(envelope?.messages.map((message) => message.role)).toEqual(['human']);
    expect(
      envelope?.messages.some((message) =>
        String(message.content).includes('Respond naturally according to your system prompt'),
      ),
    ).toBe(false);
  });

  it('builds agent reply prompt messages without legacy finish-tool protocol text', () => {
    const envelope = compileReplyPromptEnvelope(
      buildReplyPromptCompilerInput(
        {
          input: {
            text: '只回复一句',
            imageParts: [{ type: 'image_url', image_url: { url: 'https://example.com/input.png' } }],
            hasImageInput: true,
            imageCount: 1,
            hasVoiceInput: false,
            displayName: '小祥',
            userId: 'u1',
            isDirect: true,
          },
          capabilitySnapshot: null,
          continuationContext: null,
        },
        [
          {
            source: 'qqbot_turn_context',
            title: 'User Turn Metadata',
            authority: 'reference',
            trust: 'trusted',
            ttl: 'turn',
      channel: 'required',
            payload: {
              kind: 'text',
              value: '现在是晚上',
            },
          },
        ],
      ),
    );

    expect(envelope?.messages.map((message) => message.role)).toEqual(['system', 'system', 'system', 'human']);
    expect(envelope?.messages.some((message) => String(message.content).includes('submit_reply_plan'))).toBe(false);
    expect(envelope?.messages.some((message) => String(message.content).includes('submit_working_state'))).toBe(false);
    expect(envelope?.messages.some((message) => String(message.content).includes('qqbot_reply_chat_style'))).toBe(false);
  });

  it('uses a chatluna build without pseudo natural-language after_user_message injection', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const executorSource = readFileSync(join(packageRoot, 'src/llm-core/agent/legacy-executor.ts'), 'utf8');

    expect(executorSource).toContain('after_user_message');
    expect(executorSource).toContain('mergeFinalResponseInstructionAfterUserMessage');
    expect(executorSource).not.toContain('AGENT_AFTER_USER_PROMPT');
    expect(executorSource).not.toContain('Respond naturally according to your system prompt');
  });

  it('keeps qqbot request extensions wired through agent chat chain construction', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const pluginChainSource = readFileSync(join(packageRoot, 'src/llm-core/chain/agent_chat_chain.ts'), 'utf8');

    expect(pluginChainSource).toContain('toolMask,');
    expect(pluginChainSource).toContain('copyQqbotRequestExtensions(requests, message)');
  });

  it('removes the legacy reply_plan module and switches executor to the final response contract', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const executorSource = readFileSync(join(packageRoot, 'src/llm-core/agent/legacy-executor.ts'), 'utf8');

    expect(existsSync(join(packageRoot, 'src/llm-core/agent/reply_plan.ts'))).toBe(false);
    expect(executorSource).not.toContain('finishContract.maxRetries');
    expect(executorSource).not.toContain('finishContract.retryMessage');
    expect(executorSource).toContain("type: 'json_schema'");
    expect(
      executorSource.includes('qqbot_final_response_contract')
      || executorSource.includes('qqbot_final_response_schema'),
    ).toBe(true);
  });

  it('removes plugin chat chain whole-turn retry loop', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const pluginChainSource = readFileSync(join(packageRoot, 'src/llm-core/chain/agent_chat_chain.ts'), 'utf8');

    expect(pluginChainSource).not.toContain('for (let i = 0; i < 3; i++)');
    expect(pluginChainSource).toContain('response = await request()');
  });

  it('wires the reply output contract through the plugin request path', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const pluginChainSource = readFileSync(join(packageRoot, 'src/llm-core/chain/agent_chat_chain.ts'), 'utf8');
    const executorSource = readFileSync(join(packageRoot, 'src/llm-core/agent/legacy-executor.ts'), 'utf8');

    expect(pluginChainSource).toContain("'qqbot_final_response_contract'");
    expect(pluginChainSource).toContain("'qqbot_final_response_schema'");
    expect(pluginChainSource).toContain("'qqbot_final_response_instruction'");
    expect(pluginChainSource).toContain("'overrideRequestParams'");
    expect(executorSource).toContain("type: 'json_schema'");
    expect(executorSource).toContain('buildFinalResponseOverrideRequestParams');
    expect(
      executorSource.includes('mergeFinalResponseInstructionAfterUserMessage')
      || executorSource.includes('qqbot_final_response_instruction'),
    ).toBe(true);
    expect(executorSource).not.toContain('buildFinalResponseMessage');
    expect(executorSource).not.toContain("tool_choice: 'none'");
    expect(executorSource).not.toContain('finalResponseMode');
    expect(executorSource).toContain('buildAgentPlanningConfig');
    expect(executorSource).toContain('const planningConfig = buildAgentPlanningConfig(input, config)');
    expect(executorSource).toContain('overrideRequestParams');
  });

  it('keeps provider-aware structured reply request overrides wired into the reply chain', () => {
    const generationSource = readFileSync(join(process.cwd(), 'src/plugins/reply/voice/generation.ts'), 'utf8');

    expect(generationSource).toContain('buildReplyOutputContract');
    expect(generationSource).toContain('mergeReplyOverrideRequestParams');
    expect(generationSource).toContain('overrideRequestParams');
  });

  it('keeps the linked OpenAI-like adapter wired for responses mode when requested by qqbot', () => {
    const sharedAdapterRoot = resolveChatlunaSiblingPackageRoot('shared-adapter');
    const openAiAdapterRoot = resolveChatlunaSiblingPackageRoot('adapter-openai-like');
    const sharedAdapterRequesterSource = readFileSync(join(sharedAdapterRoot, 'src', 'requester.ts'), 'utf8');
    const sharedAdapterControlSource = readFileSync(join(sharedAdapterRoot, 'src', 'internal_control.ts'), 'utf8');
    const openAIRequesterSource = readFileSync(join(openAiAdapterRoot, 'src', 'requester.ts'), 'utf8');

    expect(sharedAdapterRequesterSource).toContain('splitModelRequestOverrides');
    expect(sharedAdapterRequesterSource).toContain('.providerPayload');
    expect(sharedAdapterControlSource).toContain("key.startsWith('qqbot_')");
    expect(sharedAdapterControlSource).toContain('internalControl');
    expect(openAIRequesterSource).toContain('splitModelRequestOverrides');
    expect(openAIRequesterSource).toContain("internalControl.requestMode === 'responses'");
    expect(openAIRequesterSource).toContain("responseApiCompletion(");
  });

  it('keeps transient qqbot request controls out of persisted ChatLuna message metadata', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const historySource = readFileSync(join(packageRoot, 'src/llm-core/memory/message/database_history.ts'), 'utf8');

    expect(historySource).toContain('TRANSIENT_ADDITIONAL_KWARG_KEYS');
    expect(historySource).toContain("'qqbot_final_response_contract'");
    expect(historySource).toContain("'qqbot_input_content_meta'");
    expect(historySource).toContain("'qqbot_request_budget_policy'");
    expect(historySource).toContain('delete additionalArgs[key]');
  });

  it('uses a chatluna context manager build that accepts plain prompt message objects', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const contextManagerSource = readFileSync(join(packageRoot, 'src/llm-core/prompt/context_manager.ts'), 'utf8');

    expect(contextManagerSource).toContain('interface PlainPromptMessage');
    expect(contextManagerSource).toContain('isPlainPromptMessage');
    expect(contextManagerSource).toContain('createMessageFromPlainObject');
  });

  it('suppresses tool call thought rendering in qqbot agent reply mode', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const requestModelSource = readFileSync(join(packageRoot, 'src/middlewares/conversation/request_conversation.ts'), 'utf8');

    expect(requestModelSource).toContain('context.options.inputMessage?.additional_kwargs');
    expect(requestModelSource).toContain('qqbot_reply_mode ===');
    expect(requestModelSource).toContain("'agent'");
    expect(requestModelSource).toContain('return');
  });

  it('keeps reply request_conversation cleanup hooks wired through the request path', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const requestModelSource = readFileSync(join(packageRoot, 'src/middlewares/conversation/request_conversation.ts'), 'utf8');
    const chainSource = readFileSync(join(packageRoot, 'src/chains/chain.ts'), 'utf8');
    const generationSource = readFileSync(join(process.cwd(), 'src/plugins/reply/voice/generation.ts'), 'utf8');

    expect(requestModelSource).toContain('maybeHandleReplyRequestModelError');
    expect(requestModelSource).toContain('handleRequestModelError');
    expect(requestModelSource).toContain('e.setUserMessage(userMessage)');
    expect(chainSource).toContain('error.getUserMessage()');
    expect(generationSource).toContain('registerReplyRunRequestModelGuard');
    expect(generationSource).toContain('suppressReplyErrorNotice(session);');
    expect(generationSource).toContain('setReplyRequestModelErrorHandler(session, undefined);');
    expect(generationSource).toContain("executorBuilder.after('request_conversation');");
  });

  it('keeps multimodal content structured through request_conversation and shared-adapter boundaries', () => {
    const packageRoot = resolveChatlunaSourceRoot();
    const sharedAdapterRoot = resolveChatlunaSiblingPackageRoot('shared-adapter');
    const readChatMessageSource = readFileSync(join(packageRoot, 'src/middlewares/chat/read_chat_message.ts'), 'utf8');
    const requestModelSource = readFileSync(join(packageRoot, 'src/middlewares/conversation/request_conversation.ts'), 'utf8');
    const conversationRuntimeSource = readFileSync(join(packageRoot, 'src/services/conversation_runtime.ts'), 'utf8');
    const sharedAdapterSource = readFileSync(join(sharedAdapterRoot, 'src', 'utils.ts'), 'utf8');

    expect(readChatMessageSource).toContain("image_url: { url: imageUrl }");
    expect(readChatMessageSource).toContain('addTextPart(message, `[image:${imageText}]`)');
    expect(requestModelSource).toContain('qqbot_input_content_meta');
    expect(requestModelSource).toContain('ensureImageContentIntegrity');
    expect(requestModelSource).toContain('originContent.map(async (message) =>');
    expect(requestModelSource).not.toContain('sortContentByType(');
    expect(conversationRuntimeSource).toContain('serializeQqbotHumanMessageContent');
    expect(sharedAdapterSource).toContain('raw.detail');
    expect(sharedAdapterSource).not.toContain("detail: 'low'");
  });

  it('keeps tool-call history content as strings for OpenAI-compatible request payloads', () => {
    const sharedAdapterRoot = resolveChatlunaSiblingPackageRoot('shared-adapter');
    const sharedAdapterSource = readFileSync(join(sharedAdapterRoot, 'src', 'utils.ts'), 'utf8');
    const sharedAdapterBundle = readFileSync(join(sharedAdapterRoot, 'lib', 'index.mjs'), 'utf8');

    expect(sharedAdapterSource).toContain("rawMessage.content == null ? '' : rawMessage.content");
    expect(sharedAdapterSource).not.toContain("rawMessage.content === '' ? null : rawMessage.content");
    expect(sharedAdapterBundle).toContain('rawMessage.content == null ? "" : rawMessage.content');
    expect(sharedAdapterBundle).not.toContain('rawMessage.content === "" ? null : rawMessage.content');
  });

});
