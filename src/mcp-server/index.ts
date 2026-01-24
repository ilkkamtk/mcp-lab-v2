import {
  createEvent,
  getEventByUrl,
  listEvents,
} from '@/calDav/calendarClient';
import { icsToJson } from '@/utils/ics-to-json';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DAVObject } from 'tsdav';
import { z } from 'zod';

// note to review: date coming from LLM is in ISO 8601 format in UTC timezone,
// it is saved to calendar as local time in Europe/Helsinki timezone on purpose.

// tool schemas
const createEventInputSchema = z.object({
  start: z.iso
    .datetime()
    .describe(
      'Start date and time of the event as ISO 8601 datetime (YYYY-MM-DDTHH:MM:SSZ) in UTC',
    ),
  end: z.iso
    .datetime()
    .optional()
    .describe(
      'End date and time of the event as ISO 8601 datetime (YYYY-MM-DDTHH:MM:SSZ) in UTC. If not provided, defaults to one hour after start time',
    ),
  title: z.string().describe('Short title of the event'),
  description: z.string().optional().describe('Optional detailed description'),
  location: z.string().optional().describe('Optional location of the event'),
  timezone: z
    .string()
    .optional()
    .default('Europe/Helsinki')
    .describe('Timezone for the event'),
});

// input types
type CreateEventInput = z.infer<typeof createEventInputSchema>;

function getTimezoneOffset(tz: string, date: Date): number {
  const utc = date.getTime();
  const localStr = date.toLocaleString('en', { timeZone: tz });
  const local = new Date(localStr).getTime();
  return utc - local;
}

const mcpServer = new McpServer({ name: 'calendar-server', version: '1.0.0' });

// Tools
mcpServer.registerTool(
  'createEvent',
  {
    title: 'Create a new Calendar Event',
    description:
      'Creates a new event in the calendar with the provided details.',
    inputSchema: createEventInputSchema,
  },
  async (input: CreateEventInput) => {
    const { start, end, title, description, location, timezone } = input;
    const utcStart = new Date(start);
    const calendarOffset = getTimezoneOffset(timezone, utcStart);
    const userOffset = getTimezoneOffset(timezone, utcStart);
    const adjustedStartMs = utcStart.getTime() - (calendarOffset - userOffset);
    const eventStart = new Date(adjustedStartMs);

    const eventEnd = end
      ? (() => {
          const utcEnd = new Date(end);
          const calendarOffsetEnd = getTimezoneOffset(timezone, utcEnd);
          const userOffsetEnd = getTimezoneOffset(timezone, utcEnd);
          const adjustedEndMs =
            utcEnd.getTime() - (calendarOffsetEnd - userOffsetEnd);
          return new Date(adjustedEndMs);
        })()
      : new Date(eventStart.getTime() + 60 * 60 * 1000); // Default to one hour after start if end is not provided
    try {
      // Call the calendar client to create the event
      const eventUrl = await createEvent({
        start: new Date(start),
        end: eventEnd,
        title,
        description,
        location,
      });
      const newEvent = await getEventByUrl(eventUrl);
      const newEventObject = icsToJson(newEvent.data);
      const eventSummaryStart = newEventObject[0]?.startDate ?? start;
      const eventSummaryEnd =
        newEventObject[0]?.endDate ?? end ?? eventEnd.toISOString();

      console.log([
        {
          type: 'text',
          text: `Event created successfully for "${title}" from ${eventSummaryStart} to ${eventSummaryEnd}.`,
        },
      ]);

      return {
        content: [
          {
            type: 'text',
            text: `Event created successfully for "${title}" from ${eventSummaryStart} to ${eventSummaryEnd}.`,
          },
        ],
      };
    } catch (error) {
      console.error('Error creating event:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to create event: ${(error as Error).message}`,
          },
        ],
      };
    }
  },
);

mcpServer.registerTool(
  'listEvents',
  {
    title: 'List Calendar Events',
    description:
      'Lists all events from CalDav calendar. Returns parsed event data including title, start/end times, location, and description as JSON. Example: [{"summary":"Meeting","startDate":"2024-10-01T10:00:00Z","endDate":"2024-10-01T11:00:00Z","location":"Office","description":"Discuss project status."}]',
    inputSchema: z.object({}),
  },

  async () => {
    try {
      // Call the calendar client to list events
      const rawEvents = await listEvents();
      const parsedEvents = rawEvents.map((event: DAVObject) =>
        icsToJson(event.data),
      );

      console.log('Events retrieved successfully:', parsedEvents);

      return {
        content: [
          {
            type: 'text',
            text: `Events retrieved successfully: ${JSON.stringify(parsedEvents)}`,
          },
        ],
      };
    } catch (error) {
      console.error('Error listing events:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to list events: ${(error as Error).message}`,
          },
        ],
      };
    }
  },
);
export { mcpServer };
