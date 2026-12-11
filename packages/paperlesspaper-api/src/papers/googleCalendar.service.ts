import axios, { AxiosError } from 'axios';
import moment from 'moment-timezone';
import { google } from 'googleapis';
import type { calendar_v3 } from 'googleapis';
import { applicationsByKind } from '@paperlesspaper/helpers';
import { isPast } from 'date-fns';

type GenerateAuthTokenParams = {
  code?: string;
  refreshToken?: string;
  redirectUri?: string;
};

type GenerateAuthTokenResult = {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  expiry_date?: number;
  error?: string;
  error_description?: string;
  lastExchangedServerAuthCode?: string;
};

const DEFAULT_GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3200';
const DEFAULT_DAY_RANGE = 3;
const MAX_DAY_RANGE = 100;
const DEFAULT_MAX_EVENTS = 50;
const MAX_EVENTS_LIMIT = 200;
export const GOOGLE_CALENDAR_PERMISSION = 'googleCalendar';

const getRequiredPermissions = (paper: any): string[] => {
  const permissions =
    paper?.meta?.pluginManifest?.requiredPermissions ||
    paper?.pluginManifest?.requiredPermissions ||
    paper?.meta?.requiredPermissions ||
    paper?.requiredPermissions;

  if (!Array.isArray(permissions)) {
    return [];
  }

  return permissions.filter((permission) => typeof permission === 'string');
};

export const paperRequiresGoogleCalendar = (paper: any): boolean => {
  return (
    paper?.kind === 'google-calendar' ||
    getRequiredPermissions(paper).includes(GOOGLE_CALENDAR_PERMISSION)
  );
};

const getCalendarSetting = (paper: any, key: string): unknown => {
  const meta = paper?.meta;
  if (paper?.kind === 'plugin') return meta?.pluginSettings?.[key] ?? meta?.[key];
  return meta?.[key] ?? meta?.pluginSettings?.[key];
};

function getCalendarQueryRange(paper: any, builtinView: string | undefined) {
  const isPlugin = paper.kind === 'plugin';
  const timezone = isPlugin
    ? getCalendarSetting(paper, 'timeZone') ?? paper.meta?.pluginManifest?.timezone
    : paper.meta?.timezone;
  const start = (typeof timezone === 'string' && moment.tz.zone(timezone)
    ? moment.tz(timezone)
    : moment()).startOf('day');
  const configuredDays = Number(getCalendarSetting(paper, 'dayRange'));
  const maxDays = isPlugin ? 366 : MAX_DAY_RANGE;
  let days = Number.isFinite(configuredDays)
    ? Math.max(1, Math.min(maxDays, Math.round(configuredDays)))
    : DEFAULT_DAY_RANGE;

  if (isPlugin) {
    // Match the visible local dates in the OpenIntegration calendar renderer.
    switch (builtinView) {
      case 'day':
      case 'day-timeline':
        days = 1;
        break;
      case 'three-days':
      case '3-days':
      case '3days':
      case 'three':
      case 'three-day':
        days = 3;
        break;
      case 'week':
        start.startOf('isoWeek');
        days = 7;
        break;
      case 'rolling-week':
      case 'rolling-week-list':
        days = 7;
        break;
      case 'year':
        start.startOf('year');
        days = start.isLeapYear() ? 366 : 365;
        break;
    }
  } else if (['true', '1', 'yes', 'on'].includes(String(getCalendarSetting(paper, 'highlightToday')).trim().toLowerCase())) {
    days = 1;
  }

  return { start, end: start.clone().add(days, 'days') };
}

const toExpiryDate = (expiresIn?: number, explicitExpiry?: number): number | undefined => {
  if (explicitExpiry) {
    return explicitExpiry;
  }

  if (!expiresIn) {
    return undefined;
  }

  return Date.now() + expiresIn * 1000;
};

const safeDateFromValue = (value?: string | number | Date): Date | undefined => {
  if (!value) {
    return undefined;
  }

  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

const getEventStartTime = (event: calendar_v3.Schema$Event): number => {
  const startValue = event.start?.dateTime || event.start?.date;
  const startDate = safeDateFromValue(startValue || undefined);

  return startDate?.getTime() ?? Number.MAX_SAFE_INTEGER;
};

type CalendarApiError = {
  code?: number | string;
  errors?: { reason?: string }[];
  message?: string;
  response?: {
    status?: number;
    data?: { error?: { errors?: { reason?: string }[]; details?: { reason?: string }[] } };
  };
};

function googleErrorStatus(error: CalendarApiError) {
  return Number(error?.response?.status ?? error?.code);
}

function googleErrorReasons(error: CalendarApiError) {
  const body = error?.response?.data?.error;
  return [...(error?.errors || []), ...(body?.errors || []), ...(body?.details || [])]
    .map(detail => detail.reason);
}

function isInsufficientPermissionError(error: CalendarApiError) {
  const reasons = googleErrorReasons(error);
  return googleErrorStatus(error) === 403 && (
    reasons.includes('insufficientPermissions') || reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
    /insufficient (?:authentication scopes|permissions)/i.test(error.message || '')
  );
}

// The Google client retries 429 and server errors. Calendar can also signal
// short-lived rate limits with a 403, which requires inspecting the reason.
async function readCalendarPage<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const apiError = error as CalendarApiError;
      const rateLimited = googleErrorStatus(apiError) === 403 && googleErrorReasons(apiError)
        .some(reason => reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded');
      if (!rateLimited || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt + Math.random() * 500));
    }
  }
}

function getBuiltinCalendarView(paper: any): string | undefined {
  if (paper.kind !== 'plugin') return;
  const view = getCalendarSetting(paper, 'view');
  if (typeof view !== 'string') return;
  const meta = paper.meta;
  const configUrl = meta.pluginConfigUrl || meta.pluginManifest?.configUrl || meta.pluginManifest?.url || meta.url;
  const renderPage = meta.pluginRenderPage || meta.pluginManifest?.renderPage || './render.html';
  try {
    const url = new URL(renderPage, configUrl);
    const builtin = new URL('render.html', applicationsByKind('google-calendar-new').pluginConfigUrl);
    if (url.origin === builtin.origin && url.pathname === builtin.pathname) return view.trim().toLowerCase();
  } catch {
    return undefined;
  }
}

export async function generateAuthToken(params: GenerateAuthTokenParams): Promise<GenerateAuthTokenResult> {
  const { code, refreshToken, redirectUri = DEFAULT_GOOGLE_REDIRECT_URI } = params || {};

  if (!code && !refreshToken) {
    return { error: 'Authorization code or refresh token not provided.' };
  }

  const payload = new URLSearchParams();
  payload.append('client_id', process.env.GOOGLE_CLIENT_ID || '');
  payload.append('client_secret', process.env.GOOGLE_CLIENT_SECRET || '');

  if (code) {
    payload.append('code', code);
    payload.append('redirect_uri', redirectUri);
    payload.append('grant_type', 'authorization_code');
  } else if (refreshToken) {
    payload.append('refresh_token', refreshToken);
    payload.append('grant_type', 'refresh_token');
  }

  try {
    const tokenResponse = await axios.post('https://oauth2.googleapis.com/token', payload.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });

    const { access_token, refresh_token, id_token, expires_in, expiry_date } = tokenResponse.data;
    return {
      access_token,
      // Refresh responses usually omit this; keep the token used for this grant.
      // A fresh authorization-code exchange must not borrow another account's token.
      refresh_token: refresh_token || refreshToken,
      id_token,
      expires_in,
      expiry_date: toExpiryDate(expires_in, expiry_date),
    };
  } catch (error) {
    const axiosError = error as AxiosError<any>;
    const responseData = axiosError.response?.data || {};
    console.error('Error getting Google token:', responseData?.error_description || axiosError.message);
    return {
      error: responseData?.error || 'Error getting token',
      error_description: responseData?.error_description,
    };
  }
}

export async function getCalendarEvents(paper: any, { failOnError = false }: { failOnError?: boolean } = {}): Promise<any> {
  const oAuth2Client = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);

  let googleCalendarMeta = paper.meta?.googleCalendar ? { ...paper.meta.googleCalendar } : {};
  let accessToken = googleCalendarMeta.access_token;
  let refreshToken = googleCalendarMeta.refresh_token;
  const hasNewServerAuthCode = Boolean(
    googleCalendarMeta.serverAuthCode &&
      googleCalendarMeta.serverAuthCode !== googleCalendarMeta.lastExchangedServerAuthCode,
  );

  const refreshAccessTokenIfNeeded = async (): Promise<void> => {
    const expiryDate = safeDateFromValue(googleCalendarMeta?.expiry_date);
    const tokenExpired = expiryDate ? isPast(expiryDate) : false;
    const missingAccessToken = !accessToken;

    if ((!tokenExpired && !missingAccessToken) || !refreshToken) {
      return;
    }

    try {
      const refreshedTokens = await generateAuthToken({ refreshToken });

      if (refreshedTokens?.error) {
        console.error(
          'Unable to refresh Google Calendar access token:',
          refreshedTokens.error_description || refreshedTokens.error,
        );
        return;
      }

      await updateGoogleCalendarMeta({
        access_token: refreshedTokens.access_token || accessToken,
        refresh_token: refreshedTokens.refresh_token || refreshToken,
        expires_in: refreshedTokens.expires_in ?? googleCalendarMeta.expires_in,
        expiry_date: refreshedTokens.expiry_date ?? toExpiryDate(refreshedTokens.expires_in, undefined),
      });
    } catch (refreshError) {
      console.error('Failed to refresh Google Calendar access token:', refreshError);
    }
  };

  const persistGoogleCalendarMetaIfPossible = async (): Promise<void> => {
    if (typeof paper?.save !== 'function') {
      return;
    }

    try {
      paper.markModified?.('meta');
      await paper.save();
    } catch (persistError) {
      console.error(`Failed to persist Google Calendar meta for paper ${paper._id}`, persistError);
    }
  };

  const updateGoogleCalendarMeta = async (patch: Record<string, any>): Promise<void> => {
    googleCalendarMeta = {
      ...googleCalendarMeta,
      ...patch,
    };

    if (!paper.meta) {
      paper.meta = {};
    }

    paper.meta.googleCalendar = { ...googleCalendarMeta };
    accessToken = paper.meta.googleCalendar.access_token;
    refreshToken = paper.meta.googleCalendar.refresh_token;
    await persistGoogleCalendarMetaIfPossible();
  };

  // serverAuthCode (mostly from iOS) needs to be exchanged before we can talk to Google APIs.
  if (hasNewServerAuthCode) {
    try {
      const exchangedTokens = await generateAuthToken({
        code: googleCalendarMeta.serverAuthCode,
        redirectUri: googleCalendarMeta.redirect_uri || DEFAULT_GOOGLE_REDIRECT_URI,
      });

      if (!exchangedTokens.error) {
        await updateGoogleCalendarMeta({
          access_token: exchangedTokens.access_token || accessToken,
          refresh_token: exchangedTokens.refresh_token || refreshToken,
          id_token: exchangedTokens.id_token ?? googleCalendarMeta.id_token,
          expires_in: exchangedTokens.expires_in ?? googleCalendarMeta.expires_in,
          expiry_date: exchangedTokens.expiry_date ?? googleCalendarMeta.expiry_date,
          lastExchangedServerAuthCode: googleCalendarMeta.serverAuthCode,
        });
      } else {
        console.error('Unable to exchange serverAuthCode for Google tokens:', exchangedTokens.error);
      }
    } catch (error) {
      console.error('Error converting serverAuthCode to Google tokens:', error);
    }
  }

  await refreshAccessTokenIfNeeded();

  if (!accessToken) {
    console.error('Google Calendar access token not found in paper meta.');
    if (failOnError) throw new Error('Google Calendar needs to be reconnected');
    return {
      calendars: [],
      events: [],
    };
  }

  oAuth2Client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken,
  });

  oAuth2Client.on('tokens', async (tokens) => {
    const metaPatch: Record<string, any> = {};

    if (tokens.access_token) {
      metaPatch.access_token = tokens.access_token;
    }

    if (tokens.refresh_token) {
      metaPatch.refresh_token = tokens.refresh_token;
    }

    const expiresIn = "expires_in" in tokens && typeof tokens.expires_in === "number" ? tokens.expires_in : undefined;
    if (tokens.expiry_date || expiresIn) {
      metaPatch.expiry_date = toExpiryDate(expiresIn, tokens.expiry_date ?? undefined);
    }

    if (Object.keys(metaPatch).length > 0) {
      await updateGoogleCalendarMeta(metaPatch);
    }
  });

  const calendar = google.calendar({
    version: 'v3',
    auth: oAuth2Client,
  });

  const calendars: calendar_v3.Schema$CalendarListEntry[] = [];

  try {
    let pageToken: string | undefined;
    do {
      const { data }: { data: calendar_v3.Schema$CalendarList } = await readCalendarPage(
        () => calendar.calendarList.list({ pageToken }),
      );
      calendars.push(...(data.items || []));
      pageToken = data.nextPageToken || undefined;
    } while (pageToken);
  } catch (error) {
    if (isInsufficientPermissionError(error as CalendarApiError)) {
      console.error('Google Calendar insufficient permission when listing calendars.', error);
      await updateGoogleCalendarMeta({
        access_token: undefined,
        refresh_token: undefined,
        serverAuthCode: undefined,
        lastExchangedServerAuthCode: undefined,
      });
      if (failOnError) throw new Error('Google Calendar permission is missing');
      return {
        calendars: [],
        events: [],
        error: 'insufficient-permission',
        error_description: 'Google did not grant the calendar scope. Please sign in again and accept calendar access.',
      };
    }

    throw error;
  }

  const builtinView = getBuiltinCalendarView(paper);
  const { start, end } = getCalendarQueryRange(paper, builtinView);
  const isPlugin = paper.kind === 'plugin';
  const configuredMaxEvents = Number(getCalendarSetting(paper, 'maxEvents'));
  const safeMaxEvents = Number.isFinite(configuredMaxEvents) ? Math.round(configuredMaxEvents) : DEFAULT_MAX_EVENTS;
  const clampedMaxEvents = Math.max(1, Math.min(MAX_EVENTS_LIMIT, safeMaxEvents));

  // The built-in year grid uses dates for markers/counts and the optional day
  // summary uses event titles. Other renderers may consume the full record.
  const yearFields = builtinView === 'year' ? 'nextPageToken,items(status,start,end,summary)' : undefined;
  const selectedCalendars = paper.meta?.selectedCalendars || {};

  const eventPromises = Object.entries(selectedCalendars)
    .filter(([, selected]) => selected)
    .map(async ([key]) => {
      const calendarId = key.replaceAll('_%_', '.');

      // Google matches all-day dates in the source calendar's timezone. Include
      // both sets of midnights, then discard any events outside the display range.
      const calendarEntry = calendars.find(entry => entry.id === calendarId);
      const sourceZone = isPlugin && calendarEntry?.timeZone;
      const startKey = start.format('YYYY-MM-DD');
      const endKey = end.format('YYYY-MM-DD');
      const useSourceZone = typeof sourceZone === 'string' && moment.tz.zone(sourceZone);
      const timeMin = useSourceZone ? moment.min(start, moment.tz(startKey, sourceZone)) : start;
      const timeMax = useSourceZone ? moment.max(end, moment.tz(endKey, sourceZone)) : end;

      const items: calendar_v3.Schema$Event[] = [];
      let pageToken: string | undefined;
      try {
        do {
          const { data }: { data: calendar_v3.Schema$Events } = await readCalendarPage(() => calendar.events.list({
            calendarId, timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString(), pageToken,
            fields: yearFields,
            maxResults: isPlugin ? 250 : clampedMaxEvents,
            singleEvents: true,
            orderBy: 'startTime',
          }));
          items.push(...(data.items || []));
          pageToken = data.nextPageToken || undefined;
        } while (pageToken && (isPlugin || items.length < clampedMaxEvents));
        if (!useSourceZone) return items;
        return items.filter(event => {
          if (event.start?.date && event.end?.date) return event.start.date < endKey && event.end.date > startKey;
          const startsAt = safeDateFromValue(event.start?.dateTime || undefined);
          const endsAt = safeDateFromValue(event.end?.dateTime || undefined);
          return startsAt && startsAt.getTime() < end.valueOf() && (endsAt ?? startsAt).getTime() > start.valueOf();
        });
      } catch (error) {
        // A saved calendar can disappear from the list yet remain readable by
        // ID. Skip it only after Google also confirms it is missing.
        if (isPlugin && !calendarEntry && !pageToken && googleErrorStatus(error as CalendarApiError) === 404) return [];
        if (failOnError) throw new Error("Google Calendar events could not be loaded");
        return isPlugin ? null : items;
      }
    });

  const eventsArray = await Promise.all(eventPromises);

  if (isPlugin && eventsArray.includes(null)) {
    return { calendars, events: [], error: 'calendar-fetch-failed' };
  }

  const events = eventsArray
    .flatMap(items => items || [])
    .sort((a, b) => getEventStartTime(a) - getEventStartTime(b));
  // Plugin views apply their own display limits per day, column or side panel.
  return { calendars, events: isPlugin ? events : events.slice(0, clampedMaxEvents) };
}

export async function updateGoogleCalendarEvents(body: any): Promise<any> {
  let calendarAuth: GenerateAuthTokenResult = {};
  let calendarData = undefined;

  if (paperRequiresGoogleCalendar(body)) {
    const googleCalendarMeta = body?.meta?.googleCalendar || {};
    const authorizationCode = body?.meta?.code;
    const expiryDate = safeDateFromValue(googleCalendarMeta?.expiry_date);
    const tokenExpired = expiryDate ? isPast(expiryDate) : false;
    const hasNewServerAuthCode = Boolean(
      googleCalendarMeta.serverAuthCode &&
        googleCalendarMeta.serverAuthCode !== googleCalendarMeta.lastExchangedServerAuthCode,
    );
    const shouldRefreshToken =
      Boolean(authorizationCode) || hasNewServerAuthCode || !googleCalendarMeta?.access_token || tokenExpired;

    if (shouldRefreshToken) {
      console.log('Refreshing auth token for Google Calendar...');

      if (authorizationCode) {
        // GIS popup codes are bound to the origin where the popup was opened.
        calendarAuth = await generateAuthToken({
          code: authorizationCode,
          redirectUri: googleCalendarMeta.webRedirectUri || DEFAULT_GOOGLE_REDIRECT_URI,
        });
      } else if (googleCalendarMeta.refresh_token) {
        calendarAuth = await generateAuthToken({ refreshToken: googleCalendarMeta.refresh_token });
      } else if (hasNewServerAuthCode && googleCalendarMeta.serverAuthCode) {
        calendarAuth = await generateAuthToken({
          code: googleCalendarMeta.serverAuthCode,
          redirectUri: googleCalendarMeta.redirect_uri || DEFAULT_GOOGLE_REDIRECT_URI,
        });
      }

      if (hasNewServerAuthCode && !calendarAuth?.error) {
        calendarAuth = {
          ...calendarAuth,
          lastExchangedServerAuthCode: googleCalendarMeta.serverAuthCode,
        };
      }

      if (calendarAuth?.expires_in || calendarAuth?.expiry_date) {
        calendarAuth = {
          ...calendarAuth,
          expiry_date: calendarAuth.expiry_date ?? toExpiryDate(calendarAuth.expires_in, undefined),
        };
      }
    }

    const mergedGoogleCalendarMeta = calendarAuth?.error ? googleCalendarMeta : { ...googleCalendarMeta, ...calendarAuth };

    calendarData = await getCalendarEvents({
      ...body,
      meta: { ...body.meta, googleCalendar: mergedGoogleCalendarMeta },
    });
  }

  return { calendarAuth, calendarData };
}

export default {
  paperRequiresGoogleCalendar,
  generateAuthToken,
  getCalendarEvents,
  updateGoogleCalendarEvents,
};
