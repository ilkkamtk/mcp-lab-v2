import { generateICal, ICalInput } from '@/utils/ical-lib';
import { DAVClient, DAVObject } from 'tsdav';

const CALDAV_SERVER_URL =
  process.env.CALDAV_SERVER_URL ?? 'http://localhost:5232/';
const CALDAV_USERNAME = process.env.CALDAV_USERNAME ?? 'username';
const CALDAV_PASSWORD = process.env.CALDAV_PASSWORD ?? 'password';

// Singleton DAV client instance to reuse across calls
let clientPromise: Promise<DAVClient> | null = null;

const getAuthenticatedClient = () => {
  // If a login is already in progress or finished, return that same promise
  if (clientPromise) return clientPromise;

  // Otherwise, create the promise and store it
  clientPromise = (async () => {
    const client = new DAVClient({
      serverUrl: CALDAV_SERVER_URL,
      credentials: { username: CALDAV_USERNAME, password: CALDAV_PASSWORD },
      authMethod: 'Basic',
      defaultAccountType: 'caldav',
    });

    try {
      await client.login();
      return client;
    } catch (error) {
      clientPromise = null; // Reset so we can try again later
      throw error;
    }
  })();

  return clientPromise;
};

const getPrimaryCalendar = async () => {
  const client = await getAuthenticatedClient();
  const calendars = await client.fetchCalendars();

  if (calendars.length === 0) {
    throw new Error('No calendars found for the user.');
  }

  return { client, calendar: calendars[0] };
};

const createEvent = async (eventData: Omit<ICalInput, 'uid' | 'domain'>) => {
  const { client, calendar } = await getPrimaryCalendar();

  const iCalString = generateICal(eventData);

  console.log('icalstring', iCalString);

  const response = await client.createCalendarObject({
    calendar,
    filename: `${Date.now()}.ics`,
    iCalString,
  });

  return response.url;
};

const getEventByUrl = async (eventUrl: string) => {
  const { client, calendar } = await getPrimaryCalendar();
  const calendarObjects = await client.fetchCalendarObjects({
    calendar,
    objectUrls: [eventUrl],
  });

  if (calendarObjects.length === 0) {
    throw new Error('Event not found at the specified URL.');
  }

  return calendarObjects[0];
};

const listEvents = async () => {
  try {
    const { client, calendar } = await getPrimaryCalendar();
    const events = await client.fetchCalendarObjects({ calendar });
    return events || [];
  } catch {
    // Return empty array if no calendars found
    return [];
  }
};

const deleteEvent = async (calObj: DAVObject) => {
  try {
    const client = await getAuthenticatedClient();
    await client.deleteCalendarObject({ calendarObject: calObj });
  } catch (error) {
    throw new Error('Failed to delete event: ' + (error as Error).message);
  }
};

export {
  getAuthenticatedClient,
  getPrimaryCalendar,
  getEventByUrl,
  createEvent,
  listEvents,
  deleteEvent,
};
