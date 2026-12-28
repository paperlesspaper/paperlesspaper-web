import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tokenEndpoint = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { post: tokenEndpoint } }));

const googleApisMock = vi.hoisted(() => {
  const oAuth2Client = {
    setCredentials: vi.fn(),
    on: vi.fn(),
  };
  const calendarListList = vi.fn();
  const eventsList = vi.fn();

  return {
    oAuth2Client,
    calendarListList,
    eventsList,
    google: {
      auth: {
        OAuth2: vi.fn(function OAuth2() {
          return oAuth2Client;
        }),
      },
      calendar: vi.fn(() => ({
        calendarList: {
          list: calendarListList,
        },
        events: {
          list: eventsList,
        },
      })),
    },
  };
});

vi.mock("googleapis", () => ({
  google: googleApisMock.google,
}));

import { MAX_RENDER_REQUEST_BYTES, parseRenderRequest } from "../../src/render/renderProtocol";
import { getCalendarEvents, updateGoogleCalendarEvents } from "../../src/papers/googleCalendar.service";

const builtinCalendarConfigUrl = "https://integrations.paperlesspaper.de/google-calendar/config.json";

describe("googleCalendar.service", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-08T07:00:00.000Z"));

    googleApisMock.oAuth2Client.setCredentials.mockClear();
    googleApisMock.oAuth2Client.on.mockClear();
    googleApisMock.calendarListList.mockReset();
    googleApisMock.eventsList.mockReset();
    googleApisMock.google.auth.OAuth2.mockClear();
    googleApisMock.google.calendar.mockClear();
    tokenEndpoint.mockReset();

    googleApisMock.calendarListList.mockResolvedValue({
      data: {
        items: [
          { id: "primary", summary: "Primary" },
          { id: "work.example.com", summary: "Work" },
        ],
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function calendarPaper(kind = "google-calendar") {
    return {
      kind,
      meta: {
        selectedCalendars: { primary: true },
        googleCalendar: { access_token: "access", refresh_token: "refresh" },
      },
      save: vi.fn(),
    };
  }

  it("retries the same list page after a quota 403 without changing the saved connection", async () => {
    const paper = calendarPaper();
    googleApisMock.calendarListList
      .mockResolvedValueOnce({ data: { items: [{ id: "one" }], nextPageToken: "second" } })
      .mockRejectedValueOnce({ response: { status: 403, data: { error: {
        errors: [{ reason: "userRateLimitExceeded" }],
      } } } })
      .mockResolvedValueOnce({ data: { items: [{ id: "two" }] } });
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    const result = getCalendarEvents(paper);
    await vi.runAllTimersAsync();
    expect((await result).calendars.map((entry: { id: string }) => entry.id)).toEqual(["one", "two"]);
    expect(googleApisMock.calendarListList.mock.calls.map(([args]) => args.pageToken)).toEqual([undefined, "second", "second"]);
    expect(paper.save).not.toHaveBeenCalled();
    expect(paper.meta.googleCalendar).toEqual({ access_token: "access", refresh_token: "refresh" });
  });

  it("preserves credentials after exhausting rate-limit retries and clears them for a missing scope", async () => {
    const paper = calendarPaper();
    const quota = { code: 403, errors: [{ reason: "rateLimitExceeded" }] };
    googleApisMock.calendarListList.mockRejectedValue(quota);
    const rejected = expect(getCalendarEvents(paper)).rejects.toBe(quota);
    await vi.runAllTimersAsync();
    await rejected;
    expect(googleApisMock.calendarListList).toHaveBeenCalledTimes(3);
    expect(paper.save).not.toHaveBeenCalled();
    expect(paper.meta.googleCalendar.refresh_token).toBe("refresh");

    googleApisMock.calendarListList.mockRejectedValue({ code: 403, errors: [{ reason: "insufficientPermissions" }] });
    await expect(getCalendarEvents(paper)).resolves.toMatchObject({ error: "insufficient-permission" });
    expect(paper.meta.googleCalendar.refresh_token).toBeUndefined();
    expect(paper.save).toHaveBeenCalledOnce();
  });

  it("retains the first legacy event page when a later page fails", async () => {
    const event = { summary: "Appointment", start: { date: "2026-06-08" } };
    googleApisMock.eventsList.mockImplementation(async ({ pageToken }) => {
      if (pageToken) throw new Error("Service unavailable");
      return { data: { items: [event], nextPageToken: "second" } };
    });
    await expect(getCalendarEvents(calendarPaper())).resolves.toMatchObject({ events: [event] });
    await expect(getCalendarEvents(calendarPaper(), { failOnError: true })).rejects.toThrow("could not be loaded");
  });

  it("renders readable selections even when a removed calendar is still selected", async () => {
    const paper = calendarPaper("plugin");
    Object.assign(paper.meta.selectedCalendars, { missing: true, unlisted: true });
    googleApisMock.eventsList.mockImplementation(async ({ calendarId }) => {
      if (calendarId === "missing") throw { response: { status: 404 } };
      return { data: { items: [{ id: calendarId, start: { date: "2026-06-08" } }] } };
    });
    for (const failOnError of [false, true]) {
      const result = await getCalendarEvents(paper, { failOnError });
      expect(result.error).toBeUndefined();
      expect(result.events.map((event: { id: string }) => event.id)).toEqual(["primary", "unlisted"]);
    }
    googleApisMock.eventsList.mockRejectedValue({ response: { status: 503 } });
    await expect(getCalendarEvents(paper, { failOnError: true })).rejects.toThrow("could not be loaded");
  });

  it("fits a busy year into the render request while retaining every event and its display dates", async () => {
    const paper = calendarPaper("plugin");
    Object.assign(paper.meta, {
      pluginConfigUrl: builtinCalendarConfigUrl,
      pluginSettings: { view: "year", maxEvents: 50 },
    });
    const events = Array.from({ length: 4200 }, (_, i) => ({
      summary: "Meeting " + i,
      start: { date: i === 4199 ? "2026-12-31" : "2026-06-08" },
      end: { date: i === 4199 ? "2027-01-01" : "2026-06-09" },
      status: "confirmed",
      description: "x".repeat(4096),
    }));
    expect(Buffer.byteLength(JSON.stringify(events))).toBeGreaterThan(MAX_RENDER_REQUEST_BYTES);
    googleApisMock.eventsList.mockImplementation(async ({ pageToken, maxResults, fields }) => {
      const offset = Number(pageToken || 0);
      const page = events.slice(offset, offset + maxResults);
      // Model Google's partial-response fields and pagination.
      const keys = fields?.match(/items\(([^)]+)\)/)?.[1].split(",");
      const items = keys ? page.map(event => Object.fromEntries(
        Object.entries(event).filter(([key]) => keys.includes(key)),
      )) : page;
      const next = offset + page.length;
      return { data: { items, nextPageToken: (!fields || fields.includes("nextPageToken")) && next < events.length ? String(next) : undefined } };
    });

    const calendarData = await getCalendarEvents(paper, { failOnError: true });
    expect(calendarData.events).toHaveLength(events.length);
    expect(calendarData.events.at(-1)).toEqual({
      summary: "Meeting 4199", start: { date: "2026-12-31" }, end: { date: "2027-01-01" }, status: "confirmed",
    });
    const request = parseRenderRequest({ url: "https://example.com", paper: { kind: "plugin" }, data: { calendarData } });
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(MAX_RENDER_REQUEST_BYTES);
  });

  it.each([
    ["google-calendar", "year", builtinCalendarConfigUrl],
    ["plugin", "agenda", builtinCalendarConfigUrl],
    ["plugin", "year", "https://example.org/another-calendar/config.json"],
  ])("retains full event details for %s / %s / %s", async (kind, view, pluginConfigUrl) => {
    const paper = calendarPaper(kind);
    Object.assign(paper.meta, { pluginConfigUrl, pluginSettings: { view } });
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    await getCalendarEvents(paper);
    expect(googleApisMock.eventsList.mock.calls[0][0].fields).toBeUndefined();
  });

  it("fails layout renders on a missing connection or a failed selected calendar", async () => {
    await expect(getCalendarEvents({ meta: {} }, { failOnError: true })).rejects.toThrow("reconnected");
    googleApisMock.eventsList.mockRejectedValue(new Error("Upstream unavailable"));
    await expect(getCalendarEvents({ kind: "google-calendar", meta: { googleCalendar: { access_token: "access" }, selectedCalendars: { primary: true } } }, { failOnError: true })).rejects.toThrow("could not be loaded");
  });

  it("keeps a legacy refresh token across repeated expiry and save cycles", async () => {
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    let paper: any = {
      kind: "google-calendar",
      meta: {
        selectedCalendars: { primary: true },
        googleCalendar: {
          access_token: "expired-access",
          refresh_token: "legacy-refresh",
          expiry_date: Date.now() - 1,
        },
      },
    };
    for (let cycle = 1; cycle <= 2; cycle++) {
      tokenEndpoint.mockResolvedValueOnce({ data: { access_token: `access-${cycle}`, expires_in: 3600 } });
      const result = await updateGoogleCalendarEvents(paper);
      // Persist the same metadata patch used by the paper controller and editor.
      paper = JSON.parse(JSON.stringify({ ...paper, meta: {
        ...paper.meta,
        googleCalendar: { ...paper.meta.googleCalendar, ...result.calendarAuth },
      } }));
      expect(paper.meta.googleCalendar.refresh_token).toBe("legacy-refresh");
      expect(paper.meta.googleCalendar.access_token).toBe(`access-${cycle}`);
      expect(paper.meta.googleCalendar.expiry_date).toBe(Date.now() + 3600000);
      const request = new URLSearchParams(tokenEndpoint.mock.calls[cycle - 1][1]);
      expect(request.get("grant_type")).toBe("refresh_token");
      expect(request.get("refresh_token")).toBe("legacy-refresh");
      vi.setSystemTime(Date.now() + 3600001);
    }
    expect(tokenEndpoint).toHaveBeenCalledTimes(2);
  });

  it.each([
    "https://web.dev.paperlesspaper.de",
    "https://web.paperlesspaper.de",
    "http://localhost:3200",
  ])("exchanges popup codes using the calling origin %s", async (webRedirectUri) => {
    tokenEndpoint.mockResolvedValueOnce({ data: { access_token: "new-access", expires_in: 3600 } });
    await updateGoogleCalendarEvents({ kind: "plugin", meta: {
      pluginManifest: { requiredPermissions: ["googleCalendar"] },
      code: "popup-code",
      googleCalendar: { webRedirectUri, redirect_uri: "native-redirect" },
    } });
    const request = new URLSearchParams(tokenEndpoint.mock.calls[0][1]);
    expect(request.get("redirect_uri")).toBe(webRedirectUri);
    expect(request.get("code")).toBe("popup-code");
  });

  it("preserves the configured redirect for older browser clients", async () => {
    tokenEndpoint.mockResolvedValueOnce({ data: { access_token: "new-access", expires_in: 3600 } });
    await updateGoogleCalendarEvents({ kind: "google-calendar", meta: { code: "legacy-code" } });
    const request = new URLSearchParams(tokenEndpoint.mock.calls[0][1]);
    expect(request.get("redirect_uri")).toBe(process.env.GOOGLE_REDIRECT_URI || "http://localhost:3200");
  });

  it("keeps native code redirects independent of previous browser logins", async () => {
    tokenEndpoint.mockResolvedValueOnce({ data: { access_token: "new-access", expires_in: 3600 } });
    await updateGoogleCalendarEvents({ kind: "google-calendar", meta: { googleCalendar: {
      serverAuthCode: "native-code",
      redirect_uri: "native-redirect",
      webRedirectUri: "https://web.dev.paperlesspaper.de",
    } } });
    const request = new URLSearchParams(tokenEndpoint.mock.calls[0][1]);
    expect(request.get("redirect_uri")).toBe("native-redirect");
  });

  it("adopts a rotated refresh token returned by Google", async () => {
    tokenEndpoint.mockResolvedValueOnce({ data: { access_token: "new-access", refresh_token: "rotated-refresh", expires_in: 3600 } });
    const result = await updateGoogleCalendarEvents({ kind: "google-calendar", meta: {
      googleCalendar: { access_token: "expired", refresh_token: "old-refresh", expiry_date: Date.now() - 1 },
    } });
    expect(result.calendarAuth.refresh_token).toBe("rotated-refresh");
  });

  it("does not attach a previous account's refresh token to a fresh code exchange", async () => {
    tokenEndpoint.mockResolvedValueOnce({ data: { access_token: "other-account-access", expires_in: 3600 } });
    const result = await updateGoogleCalendarEvents({ kind: "google-calendar", meta: {
      code: "fresh-account-code",
      googleCalendar: { access_token: "old-access", refresh_token: "old-account-refresh" },
    } });
    expect(result.calendarAuth.refresh_token).toBeUndefined();
    expect(googleApisMock.oAuth2Client.setCredentials).toHaveBeenLastCalledWith({
      access_token: "other-account-access", refresh_token: undefined,
    });
  });

  it("returns the earliest events across selected calendars before applying maxEvents", async () => {
    googleApisMock.eventsList.mockImplementation(async ({ calendarId }) => {
      const eventsByCalendar: Record<
        string,
        Array<{ id: string; summary: string; start: { dateTime: string } }>
      > = {
        primary: [
          {
            id: "primary-mid",
            summary: "Primary mid-morning",
            start: { dateTime: "2026-06-08T10:00:00+02:00" },
          },
          {
            id: "primary-late",
            summary: "Primary late",
            start: { dateTime: "2026-06-08T16:00:00+02:00" },
          },
        ],
        "work.example.com": [
          {
            id: "work-early",
            summary: "Work early",
            start: { dateTime: "2026-06-08T09:00:00+02:00" },
          },
        ],
      };

      return {
        data: {
          items: eventsByCalendar[calendarId] || [],
        },
      };
    });

    const result = await getCalendarEvents({
      meta: {
        googleCalendar: {
          access_token: "access-token",
          refresh_token: "refresh-token",
        },
        selectedCalendars: {
          primary: true,
          "work_%_example_%_com": true,
        },
        dayRange: 1,
        maxEvents: 2,
      },
    });

    expect(result.events.map((event: { id?: string }) => event.id)).toEqual([
      "work-early",
      "primary-mid",
    ]);
    expect(googleApisMock.eventsList).toHaveBeenCalledTimes(2);
    expect(googleApisMock.eventsList).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        calendarId: "primary",
        maxResults: 2,
        orderBy: "startTime",
        singleEvents: true,
      }),
    );
    expect(googleApisMock.eventsList).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        calendarId: "work.example.com",
        maxResults: 2,
        orderBy: "startTime",
        singleEvents: true,
      }),
    );
  });
  it("lists calendars and events with an access token even without a refresh token", async () => {
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    const result = await getCalendarEvents({ meta: {
      googleCalendar: { access_token: "access-token" },
      selectedCalendars: { primary: true },
    } });
    expect(result.calendars).toHaveLength(2);
    expect(googleApisMock.eventsList).toHaveBeenCalledOnce();
  });

  it.each(["rolling-week-list", "rolling-week"])("loads all seven local days for %s", async (view) => {
    vi.setSystemTime(new Date("2026-10-24T05:30:00Z")); // Still Oct 23 in Los Angeles.
    const starts = [24, 24, 26, 27, 28, 28, 29, 30].map(day =>
      new Date(Date.UTC(2026, 9, day, 18)).toISOString()
    );
    googleApisMock.eventsList.mockImplementation(async ({ timeMin, timeMax, maxResults }) => ({
      data: { items: starts.filter(start => start >= timeMin && start < timeMax)
        .slice(0, maxResults).map(dateTime => ({ start: { dateTime } })) },
    }));
    const result = await getCalendarEvents({
      kind: "plugin",
      meta: {
        googleCalendar: { access_token: "access-token" },
        selectedCalendars: { primary: true },
        pluginConfigUrl: builtinCalendarConfigUrl,
        pluginManifest: { timezone: "Europe/Berlin" },
        dayRange: 3, maxEvents: 2,
        pluginSettings: { view, timeZone: "America/Los_Angeles", dayRange: 3, highlightToday: true, maxEvents: 50 },
      },
    });
    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({
      timeMin: "2026-10-23T07:00:00.000Z",
      timeMax: "2026-10-30T07:00:00.000Z",
    }));
    expect(result.events.map((event: { start: { dateTime: string } }) => event.start.dateTime)).toEqual(starts.slice(0, 7));
  });

  it.each(["plugin", "google-calendar"])("queries the local day of the scheduled display for %s", async kind => {
    // The device wakes four minutes after preparation, just into the 23-hour Sunday.
    vi.setSystemTime(new Date("2026-03-28T22:57:00Z"));
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    const paper = calendarPaper(kind);
    Object.assign(paper.meta, {
      timezone: "Europe/Berlin", dayRange: 1, pluginConfigUrl: builtinCalendarConfigUrl,
      pluginSettings: { timeZone: "Europe/Berlin", view: "day" },
    });
    await getCalendarEvents(paper, { displayAt: new Date("2026-03-28T23:01:00Z") });
    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({
      timeMin: "2026-03-28T23:00:00.000Z", timeMax: "2026-03-29T22:00:00.000Z",
    }));
  });

  it.each([
    ["agenda", "2024-02-29", "2025-03-01"],
    ["agenda-modern", "2024-02-29", "2025-03-01"],
    ["today-next", "2024-02-29", "2025-03-01"],
    ["day", "2024-02-29", "2024-03-01"],
    ["day-timeline", "2024-02-29", "2024-03-01"],
    ["three-days", "2024-02-29", "2024-03-03"],
    ["week", "2024-02-26", "2024-03-04"],
    ["rolling-week", "2024-02-29", "2024-03-07"],
    ["rolling-week-list", "2024-02-29", "2024-03-07"],
    ["year", "2024-01-01", "2025-01-01"],
  ])("queries the displayed dates for %s with either highlight setting", async (view, start, end) => {
    vi.setSystemTime(new Date("2024-02-29T12:00:00Z"));
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    for (const highlightToday of [true, false]) {
      await getCalendarEvents({ kind: "plugin", meta: {
        selectedCalendars: { primary: true }, googleCalendar: { access_token: "access" },
        pluginConfigUrl: builtinCalendarConfigUrl,
        pluginSettings: { timeZone: "UTC", view, dayRange: 366, highlightToday },
      }});
      expect(googleApisMock.eventsList).toHaveBeenLastCalledWith(expect.objectContaining({
        timeMin: start + "T00:00:00.000Z", timeMax: end + "T00:00:00.000Z",
      }));
    }
  });

  it.each([
    [builtinCalendarConfigUrl, "2026-03-22T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
    ["https://example.org/google-calendar/config.json", "2026-03-26T23:00:00.000Z", "2026-03-31T22:00:00.000Z"],
  ])("uses the week range of the renderer at %s", async (pluginConfigUrl, timeMin, timeMax) => {
    // Friday in Berlin. Both ranges cross the switch to daylight saving time.
    vi.setSystemTime(new Date("2026-03-26T23:30:00Z"));
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    const paper = calendarPaper("plugin");
    Object.assign(paper.meta, {
      pluginConfigUrl,
      pluginSettings: { view: "week", dayRange: 5, timeZone: "Europe/Berlin", highlightToday: true },
    });

    await getCalendarEvents(paper);

    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({ timeMin, timeMax }));
  });

  it.each([
    { configUrl: builtinCalendarConfigUrl, view: "rolling-week-list", expected: ["a", "b", "later"] },
    { configUrl: builtinCalendarConfigUrl, view: undefined, expected: ["a", "b", "later"] },
    { configUrl: "https://example.org/calendar/config.json", view: "rolling-week-list", expected: ["a", "b"] },
  ])("applies the event limit after merging pages according to renderer ($configUrl, $view)", async ({ configUrl, view, expected }) => {
    const event = (id: string, day: number) => ({
      id, start: { date: "2026-06-0" + day }, end: { date: "2026-06-0" + (day + 1) },
    });
    googleApisMock.calendarListList
      .mockResolvedValueOnce({ data: { items: [{ id: "first" }], nextPageToken: "list-page-2" } })
      .mockResolvedValueOnce({ data: { items: [{ id: "second" }] } });
    googleApisMock.eventsList.mockImplementation(async ({ calendarId, pageToken }) => {
      if (calendarId === "second") return { data: { items: [event("b", 8)] } };
      if (!pageToken) return { data: { items: [], nextPageToken: "page-2" } };
      return { data: { items: [event("a", 8), { id: "later", start: { date: "2026-06-12" } }] } };
    });
    const data = await getCalendarEvents({ kind: "plugin", meta: {
      selectedCalendars: { first: true, second: true }, googleCalendar: { access_token: "access" },
      pluginConfigUrl: configUrl,
      pluginSettings: { view, maxEvents: 2 },
    }});
    expect(data.calendars).toHaveLength(2);
    expect(data.events.map((item: { id: string }) => item.id)).toEqual(expected);
    expect(googleApisMock.eventsList).toHaveBeenCalledTimes(3);
  });

  it("keeps all-day dates in distant source timezones and excludes out-of-range events", async () => {
    vi.setSystemTime(new Date("2026-12-01T22:00:00Z"));
    googleApisMock.calendarListList.mockResolvedValue({ data: { items: [{ id: "primary", timeZone: "Pacific/Kiritimati" }] } });
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [
      { id: "local-day", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } },
      { id: "too-early", start: { dateTime: "2026-12-01T03:00:00Z" }, end: { dateTime: "2026-12-01T04:00:00Z" } },
      { id: "next-date", start: { date: "2026-12-02" }, end: { date: "2026-12-03" } },
    ] } });
    const data = await getCalendarEvents({ kind: "plugin", meta: {
      selectedCalendars: { primary: true }, googleCalendar: { access_token: "access" },
      pluginConfigUrl: builtinCalendarConfigUrl,
      pluginSettings: { view: "day", timeZone: "Pacific/Pago_Pago" },
    }});
    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({
      timeMin: "2026-11-30T10:00:00.000Z", timeMax: "2026-12-02T11:00:00.000Z",
    }));
    expect(data.events.map((item: { id: string }) => item.id)).toEqual(["local-day"]);
  });

  it("reports a failed calendar page without treating a partial result as complete", async () => {
    googleApisMock.eventsList.mockImplementation(async ({ pageToken }) => {
      if (pageToken) throw new Error("Temporary calendar failure");
      return { data: { items: [{ id: "partial" }], nextPageToken: "page-2" } };
    });
    const paper = { kind: "plugin", meta: {
      selectedCalendars: { primary: true }, googleCalendar: { access_token: "access" },
    }};
    await expect(getCalendarEvents(paper)).resolves.toMatchObject({ events: [], error: "calendar-fetch-failed" });
    await expect(getCalendarEvents(paper, { failOnError: true })).rejects.toThrow("could not be loaded");
  });

  it.each([
    ["plugin", 7], ["google-calendar", 3],
  ])("uses the current agenda settings for %s", async (kind, days) => {
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    await getCalendarEvents({
      kind, meta: {
        googleCalendar: { access_token: "access-token" }, selectedCalendars: { primary: true },
        timezone: "UTC", pluginManifest: { timezone: "UTC" },
        dayRange: 3, pluginSettings: { view: "agenda", dayRange: 7 },
      },
    });
    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({
      timeMin: "2026-06-08T00:00:00.000Z",
      timeMax: new Date(Date.UTC(2026, 5, 8 + Number(days))).toISOString(),
    }));
  });

  it.each([
    ["2026-03-29T00:30:00Z", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
    ["2026-10-25T00:30:00Z", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"],
  ])("queries only the display day across DST at %s", async (now, timeMin, timeMax) => {
    vi.setSystemTime(new Date(now));
    googleApisMock.eventsList.mockResolvedValue({ data: { items: [] } });
    await getCalendarEvents({
      kind: "google-calendar",
      meta: {
        googleCalendar: { access_token: "access-token" },
        selectedCalendars: { primary: true },
        timezone: "Europe/Berlin", highlightToday: true, dayRange: 30,
      },
    });
    expect(googleApisMock.eventsList).toHaveBeenCalledWith(expect.objectContaining({timeMin, timeMax}));
  });

});
