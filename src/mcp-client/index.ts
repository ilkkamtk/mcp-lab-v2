import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import fetchData from '@/utils/fetchData';

const MCP_SERVER_URL = process.env.MCP_SERVER_URL;
const OPENAI_PROXY_URL = process.env.OPENAI_PROXY_URL;
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4';

if (!MCP_SERVER_URL) {
  throw new Error('MCP_SERVER_URL environment variable is required');
}
if (!OPENAI_PROXY_URL) {
  throw new Error('OPENAI_PROXY_URL environment variable is required');
}

// Define minimal types
interface Tool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

interface ToolCall {
  id: string;
  function: {
    name: string;
    arguments: string;
  };
}

interface ToolMessage {
  role: 'tool';
  content: string;
  tool_call_id: string;
}

interface AssistantMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: ToolCall[];
}

type Message = ChatMessage | AssistantMessage | ToolMessage;

interface ChatCompletionMessage {
  content: string | null;
  tool_calls?: ToolCall[];
}

interface ChatCompletionChoice {
  message: ChatCompletionMessage;
}

interface ChatCompletionResponse {
  choices: ChatCompletionChoice[];
}

interface ChatCompletionRequest {
  model: string;
  messages: Message[];
  tools: OpenAITool[];
  tool_choice: 'auto';
}

export const callMcpClient = async (prompt: string) => {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_SERVER_URL));

  const client = new Client({ name: 'mcp-client', version: '1.0.0' });

  try {
    await client.connect(transport);

    // List available tools
    const toolsResponse = await client.listTools();
    const tools: Tool[] = toolsResponse.tools || [];

    // Prepare tools for OpenAI
    const openaiTools: OpenAITool[] = tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description || '',
        parameters: tool.inputSchema,
      },
    }));

    // Initialize messages
    const messages: Message[] = [
      {
        role: 'system',
        content: `Current date and time: ${new Date().toISOString()}

You are a calendar assistant that helps users manage their calendar events. You have access to tools for listing and creating events.

When a user asks to list events, use the listEvents tool.
When a user asks to create an event, use the createEvent tool with the provided details, including the timezone from the prompt.

Interpret relative dates and times from user input:
- 'next wednesday' means the next Wednesday from today.
- 'tomorrow' means the day after today.
- 'at 17' means 17:00 (5 PM).
- 'in Helsinki' means location is Helsinki.

Do not perform any date/time calculations yourself. Only extract the relative intent and let the tools handle the processing.

For createEvent, if no end time is provided, default to 1 hour duration.

Always use the tools for calendar actions. Do not pretend or assume success; base your final response only on the tool outputs.`,
      },
      { role: 'user', content: prompt },
    ];

    const calledTools: { name: string; arguments: string }[] = [];
    const maxRounds = 5;

    for (let round = 0; round < maxRounds; round++) {
      const requestBody: ChatCompletionRequest = {
        model: OPENAI_MODEL,
        messages,
        tools: openaiTools,
        tool_choice: 'auto',
      };

      const openaiData = await fetchData<ChatCompletionResponse>(
        `${OPENAI_PROXY_URL}/v1/chat/completions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer dummy', // Proxy might not need
          },
          body: JSON.stringify(requestBody),
        },
      );

      const assistantMessage: AssistantMessage = {
        role: 'assistant',
        content: openaiData.choices[0].message.content,
        tool_calls: openaiData.choices[0].message.tool_calls,
      };

      messages.push(assistantMessage);

      if (
        assistantMessage.tool_calls &&
        assistantMessage.tool_calls.length > 0
      ) {
        for (const tc of assistantMessage.tool_calls) {
          let result: unknown;
          try {
            const args = JSON.parse(tc.function.arguments);
            result = await client.callTool({
              name: tc.function.name,
              arguments: args,
            });
            calledTools.push({
              name: tc.function.name,
              arguments: tc.function.arguments,
            });
          } catch (error) {
            console.error(error);
            result = { error: 'Invalid arguments or tool call failed' };
          }

          const toolMessage: ToolMessage = {
            role: 'tool',
            content:
              typeof result === 'string' ? result : JSON.stringify(result),
            tool_call_id: tc.id,
          };

          messages.push(toolMessage);
        }
      } else {
        // No more tool calls, final answer
        return {
          answer: assistantMessage.content || '',
          toolCalls: calledTools,
        };
      }
    }

    // Max rounds reached, return last message
    const lastMessage = messages[messages.length - 1];
    const answer =
      lastMessage.role === 'assistant' && 'content' in lastMessage
        ? lastMessage.content || ''
        : '';
    return { answer, toolCalls: calledTools.length };
  } finally {
    await transport.close();
  }
};
