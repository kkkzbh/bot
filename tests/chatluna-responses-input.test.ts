import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import '../src/plugins/shared/chatluna-init.js';
const adapterRequire = createRequire(require.resolve('koishi-plugin-chatluna-openai-like-adapter/package.json'));
import { AIMessage, FunctionMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';

type LangchainMessageToResponseInput = (
  messages: unknown[],
  plugin: unknown,
  model?: string,
  supportImageInput?: boolean,
) => Promise<unknown[]>;

type ResponsesUtilsModule = {
  langchainMessageToResponseInput: LangchainMessageToResponseInput;
};

type ResponsesRequesterModule = {
  responseToChatGeneration: (response: unknown) => Promise<unknown>;
  buildResponseParams: (params: Record<string, unknown>, plugin: unknown) => Promise<Record<string, unknown>>;
  buildChatCompletionParams: (
    params: Record<string, unknown>,
    plugin: unknown,
    enableGoogleSearch: boolean,
  ) => Promise<Record<string, unknown>>;
};

async function loadResponsesUtils(): Promise<ResponsesUtilsModule> {
  return adapterRequire('@chatluna/v1-shared-adapter') as ResponsesUtilsModule;
}

async function loadResponsesRequester(): Promise<ResponsesRequesterModule> {
  return adapterRequire('@chatluna/v1-shared-adapter') as ResponsesRequesterModule;
}

describe('chatluna responses input regression', () => {
  const workflowOverride = {
    qqbot_request_mode: 'responses',
    qqbot_required_tool_sequence: [
      'hbu_jw_course_guidance_context',
      'hbu_jw_course_offerings',
      'hbu_jw_validate_course_recommendation',
    ],
    qqbot_required_tool_terminal: 'hbu_jw_validate_course_recommendation',
  };
  const tools = workflowOverride.qqbot_required_tool_sequence.map((name) => ({
    name,
    description: name,
    schema: { type: 'object', properties: {} },
  }));
  const workflowHumanMessage = () => new HumanMessage({
    content: '选课指导',
    additional_kwargs: { overrideRequestParams: workflowOverride },
  });
  const toolStep = (name: string, id: string, result: Record<string, unknown>) => [
    new AIMessage({
      content: '',
      tool_calls: [{ id, name, args: {}, type: 'tool_call' }],
    }),
    new ToolMessage({ content: JSON.stringify(result), name, tool_call_id: id }),
  ];
  const requestParams = (input: unknown[], availableTools: unknown[] = tools) => ({
    model: 'gpt-5.4',
    input,
    tools: availableTools,
    maxTokens: 4096,
    overrideRequestParams: workflowOverride,
  });

  it('serializes assistant history as text and user arrays as input content', async () => {
    const { langchainMessageToResponseInput } = await loadResponsesUtils();
    const input = await langchainMessageToResponseInput(
      [
        new HumanMessage({ content: [{ type: 'text', text: 'hello' }] }),
        new AIMessage('hi'),
      ],
      {} as never,
    );

    expect(input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'hello' }],
      },
      {
        type: 'message',
        role: 'assistant',
        content: 'hi',
      },
    ]);
  });

  it('preserves supported user image and file inputs', async () => {
    const { langchainMessageToResponseInput } = await loadResponsesUtils();
    const input = await langchainMessageToResponseInput(
      [
        new HumanMessage({
          content: [
            { type: 'text', text: '查看附件' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
            { type: 'file_url', file_url: { url: 'https://storage.example/guide.pdf', filename: 'guide.pdf' } },
          ],
        }),
      ],
      {},
      'gpt-5.4',
      true,
    );

    expect(input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: '查看附件' },
          { type: 'input_image', image_url: 'data:image/png;base64,AA==', detail: 'low' },
          {
            type: 'input_file',
            file_url: 'https://storage.example/guide.pdf',
            filename: 'guide.pdf',
          },
        ],
      },
    ]);
  });

  it('preserves all selected images with deterministic serialization', async () => {
    const { langchainMessageToResponseInput } = await loadResponsesUtils();
    const plugin = {
      fetch: vi.fn(async (url: string) => new Response(Buffer.from(url), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      })),
    };
    const messages = [
      new HumanMessage({
        content: [
          { type: 'text', text: '[image:https://cache-stable.example/old.png]' },
          { type: 'image_url', image_url: { url: 'https://cache-stable.example/old.png' } },
        ],
      }),
      new HumanMessage({
        content: [
          { type: 'text', text: '[image:https://cache-stable.example/recent.png]' },
          { type: 'image_url', image_url: { url: 'https://cache-stable.example/recent.png' } },
        ],
      }),
      new HumanMessage({
        content: [
          { type: 'text', text: '[image:https://cache-stable.example/current.png]' },
          { type: 'image_url', image_url: { url: 'https://cache-stable.example/current.png' } },
        ],
      }),
    ];

    const first = await langchainMessageToResponseInput(
      messages,
      plugin,
      'gpt-5.4',
      true,
    );
    const second = await langchainMessageToResponseInput(
      messages,
      plugin,
      'gpt-5.4',
      true,
    );

    expect(second).toEqual(first);
    expect(JSON.stringify(first).match(/input_image/g)).toHaveLength(3);

  });

  it('keeps the conversation-scoped prompt cache key stable across image requests', async () => {
    const { buildResponseParams } = await loadResponsesRequester();
    const input = [new HumanMessage('继续')];
    const first = await buildResponseParams({
      model: 'gpt-5.4',
      input,
      id: 'conversation-cache-stable',
    }, {});
    const second = await buildResponseParams({
      model: 'gpt-5.4',
      input,
      id: 'conversation-cache-stable',
    }, {});

    expect(first.prompt_cache_key).toBe('conversation-cache-stable');
    expect(second.prompt_cache_key).toBe(first.prompt_cache_key);
  });

  it('keeps only valid function call and tool output pairs in responses mode', async () => {
    const { langchainMessageToResponseInput } = await loadResponsesUtils();
    const paired = await langchainMessageToResponseInput(
      [
        new AIMessage({
          content: '',
          tool_calls: [{ id: 'tool-1', name: 'search', args: { q: 'liquid glass' }, type: 'tool_call' }],
        }),
        new ToolMessage({ content: '搜索结果', name: 'search', tool_call_id: 'tool-1' }),
      ],
      {} as never,
    );

    expect(paired).toEqual([
      {
        type: 'function_call',
        call_id: 'tool-1',
        name: 'search',
        arguments: '{"q":"liquid glass"}',
        status: 'completed',
      },
      {
        type: 'function_call_output',
        call_id: 'tool-1',
        output: '搜索结果',
      },
    ]);
  });

});
