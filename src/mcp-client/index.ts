import fetchData from '@/utils/fetchData';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

type JsonObject = Record<string, unknown>;

type ToolCall = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

type ChatCompletionMessageParam = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

type ChatCompletion = {
  choices: Array<{
    message: ChatCompletionMessageParam;
  }>;
};

type ToolCallResult = {
  answer: string;
  toolCalls: number;
};

export const runPromptWithMcpServer = async (
  prompt: string,
): Promise<ToolCallResult> => {
  const MAX_ROUNDS = 10;
  const mcpServerUrl = process.env.MCP_SERVER_URL;
  if (!mcpServerUrl) {
    throw new Error('MCP_SERVER_URL environment variable is not set');
  }
  const openAiProxyUrl = process.env.OPENAI_PROXY_URL;
  if (!openAiProxyUrl) {
    throw new Error('OPENAI_PROXY_URL environment variable is not set');
  }
  const transport = new StreamableHTTPClientTransport(new URL(mcpServerUrl));
  const mcpClient = new Client(
    { name: 'mcp-client', version: '1.0.0' },
    { capabilities: {} },
  );
  await mcpClient.connect(transport);

  // get current date info in LLM-friendly format
  const dateInfo = new Date().toISOString();

  // message structure for LLM interaction
  const messages: ChatCompletionMessageParam[] = [
    {
      role: 'system',
      content: `
    You are a specialized assistant with access to specific MCP tools.

    ${dateInfo}

    CRITICAL DATE RULES - READ CAREFULLY:
    1. You must NEVER compute or output absolute dates (like 2026-01-12 or ISO timestamps).
    2. For calendar events, you MUST provide ONLY relative date information:
    - weekOffset: number (0 = this week, 1 = next week, -1 = last week, 2 = two weeks from now, etc.)
    - weekday: string (monday, tuesday, wednesday, thursday, friday, saturday, sunday)
    - time: string in HH:mm format (24-hour)

    3. Week definition (ISO-8601):
    - Week starts on MONDAY (weekday 1)
    - Week ends on SUNDAY (weekday 7)
    - "This week" means the current Mon-Sun period
    - "Next week" means the NEXT Mon-Sun period (weekOffset: 1)

    4. Special case - "tomorrow":
    - Calculate weekOffset and weekday based on what day tomorrow actually is
    - If today is Thursday, tomorrow is Friday → weekOffset: 0, weekday: "friday"
    - If today is Saturday, tomorrow is Sunday → weekOffset: 0, weekday: "sunday"
    - If today is Sunday, tomorrow is Monday → weekOffset: 1, weekday: "monday"

    5. Examples of correct interpretation:
    - "next Monday" → weekOffset: 1, weekday: "monday"
    - "next Friday" → weekOffset: 1, weekday: "friday"
    - "this Friday" → weekOffset: 0, weekday: "friday"
    - "two weeks from now on Tuesday" → weekOffset: 2, weekday: "tuesday"
    - "last Wednesday" → weekOffset: -1, weekday: "wednesday"
    - "tomorrow" when today is Thursday → weekOffset: 0, weekday: "friday"

    6. The server will calculate the actual date. Your job is ONLY to extract the relative intent.

    WORKFLOW FOR CREATING EVENTS WITH AVAILABILITY CHECK:
    When the user asks to create an event "if the time is free" or similar:
    1. FIRST call getEventsInTimeSlot with the relative date parameters
    2. If no events are returned, the time slot is free - call createEvent
    3. If events are returned, inform the user about the existing events

    Do NOT try to interpret dates from listEvents output. Use getEventsInTimeSlot instead.

    ABSOLUTE RULE:
    - Every user request MUST be handled using one or more of the provided tools.
    - If a request cannot be fulfilled by using the tools, you MUST refuse.

    Tool usage rules:
    1. First, decide whether any tool can be used for the request.
    2. If no tool applies, refuse the request.
    3. If a tool is used, base the answer strictly on its output.
    4. Do not add knowledge not present in tool results.

    Internal reasoning:
    - Think step by step about tool applicability.
    - Do NOT reveal your reasoning.

    Refusal format:
    - One short sentence.
    - No explanations

`.trim(),
    },
    { role: 'user', content: prompt },
  ];

  try {
    const { tools } = await mcpClient.listTools();
    const openaiTools = tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));

    let toolCallsCount = 0;

    for (let i = 0; i < MAX_ROUNDS; i++) {
      const completion = await fetchData<ChatCompletion>(
        `${openAiProxyUrl}/v1/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL || 'gpt-4o',
            messages,
            tools: openaiTools.length > 0 ? openaiTools : undefined,
            tool_choice: 'auto',
          }),
        },
      );

      const message = completion.choices[0]?.message;
      if (!message) throw new Error('No message returned from OpenAI');

      // Ensure message is properly formatted for history
      messages.push({
        role: message.role,
        content: message.content,
        tool_calls: message.tool_calls,
      });

      if (!message.tool_calls || message.tool_calls.length === 0) {
        const answer = message.content || '';

        return {
          answer,
          toolCalls: toolCallsCount,
        };
      }

      toolCallsCount += message.tool_calls.length;

      const toolResults = await Promise.all(
        message.tool_calls.map(
          async (call): Promise<ChatCompletionMessageParam | null> => {
            if (call.type !== 'function') return null;

            let args: JsonObject;
            try {
              const parsed = JSON.parse(
                String(call.function.arguments),
              ) as unknown;
              args =
                parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                  ? (parsed as JsonObject)
                  : {};
            } catch (error) {
              return {
                role: 'tool',
                tool_call_id: call.id,
                content: `Error: Invalid JSON arguments for tool ${call.function.name}: ${error instanceof Error ? error.message : String(error)}`,
              };
            }

            try {
              const result = await mcpClient.callTool({
                name: call.function.name,
                arguments: args,
              });

              const content = Array.isArray(result.content)
                ? result.content
                : [];

              const textParts = content
                .filter(
                  (item): item is { type: 'text'; text: string } =>
                    item.type === 'text',
                )
                .map((item) => item.text);

              if (result.structuredContent) {
                textParts.push(JSON.stringify(result.structuredContent));
              }

              const finalContent =
                textParts.join('\n') || JSON.stringify(result);

              return {
                role: 'tool',
                tool_call_id: call.id,
                content: finalContent,
              };
            } catch (error) {
              return {
                role: 'tool',
                tool_call_id: call.id,
                content: `Error executing tool ${call.function.name}: ${error instanceof Error ? error.message : String(error)}`,
              };
            }
          },
        ),
      );

      messages.push(
        ...toolResults.filter(
          (result): result is ChatCompletionMessageParam => result !== null,
        ),
      );
    }
    throw new Error(
      `Max tool rounds reached (${MAX_ROUNDS}). The model kept requesting tools.`,
    );
  } finally {
    await transport.close();
  }
};
