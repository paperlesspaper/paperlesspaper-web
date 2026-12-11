// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useForm } from "react-hook-form";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import useEditor from "../../src/components/Epaper/Integrations/ImageEditor/useEditor";
import GoogleCalendarDesign from "../../src/components/Epaper/Integrations/GoogleCalendarEditor/GoogleCalenderDesign";

const fetchPreview = vi.hoisted(() => vi.fn());
vi.mock("ducks/ePaper/papersApi", () => ({
  papersApi: { useGetCalendarPreviewMutation: () => [fetchPreview] },
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ paper: "saved" }) }));
vi.mock("react-i18next", () => ({
  Trans: ({ children }: any) => children,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/useEditor", () => ({ default: vi.fn() }));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/EditorButton", () => ({
  default: ({ modalComponent }: any) => modalComponent,
}));
vi.mock("../../src/components/Epaper/Integrations/GoogleCalendarEditor/GoogleLogin", () => ({ default: () => null }));
vi.mock("../../src/components/Epaper/Fields/LanguageSelector", () => ({ default: () => null }));
vi.mock("../../src/components/Epaper/Fields/ColorSelector", () => ({ default: () => null }));

const calendars = [{ id: "work.example", summary: "Work" }];
interface EditorProps {
  kind?: string;
  selectedCalendars?: Record<string, boolean>;
  pluginConfigUrl?: string;
  pluginSettings?: Record<string, unknown>;
}

function Editor({ kind = "plugin", selectedCalendars, pluginConfigUrl, pluginSettings }: EditorProps) {
  const form = useForm({ defaultValues: {
    kind,
    meta: {
      selectedCalendars,
      pluginConfigUrl,
      pluginSettings,
      calendarData: { calendars, events: [] },
      googleCalendar: { access_token: "access" },
    },
  } });
  vi.mocked(useEditor).mockReturnValue({ form } as ReturnType<typeof useEditor>);
  return <GoogleCalendarDesign enabled showDisplaySettings={false} />;
}

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fetchPreview.mockImplementation(() => ({ unwrap: async () => ({ calendarData: { calendars, events: [] } }) }));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  fetchPreview.mockReset();
});

const inputs = () => Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
const refresh = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });

it("lets the user clear a removed calendar without reselecting other calendars", async () => {
  act(() => root.render(<Editor selectedCalendars={{ "gone_%_example": true, "work_%_example": false }} />));
  expect(container.textContent).toContain("gone.example");
  expect(inputs().map(input => input.checked)).toEqual([false, true]);
  act(() => inputs()[1].click());
  await refresh();
  expect(fetchPreview).toHaveBeenLastCalledWith(expect.objectContaining({
    body: expect.objectContaining({ selectedCalendars: { "gone_%_example": false, "work_%_example": false } }),
  }));
  expect(container.textContent).not.toContain("gone.example");
  expect(inputs().map(input => input.checked)).toEqual([false]);
});

it.each([
  { kind: "plugin", selectedCalendars: undefined },
  { kind: "google-calendar", selectedCalendars: { "work_%_example": false } },
])("preserves default selection for $kind", async (props) => {
  act(() => root.render(<Editor {...props} />));
  await refresh();
  expect(fetchPreview).toHaveBeenCalledWith(expect.objectContaining({
    body: expect.objectContaining({ selectedCalendars: { "work_%_example": true } }),
  }));
  expect(inputs().map(input => input.checked)).toEqual([true]);
});

it.each([
  { url: "https://integrations.paperlesspaper.de/google-calendar/config.json", view: "week", timeZone: "Europe/Berlin", expected: { view: "week", timeZone: "Europe/Berlin" } },
  { url: "https://example.org/calendar/config.json", view: "week", timeZone: "Europe/Berlin", expected: { timeZone: "Europe/Berlin" } },
  { url: "https://example.org/calendar/config.json", view: 2, timeZone: 1, expected: {} },
])("sends compatible preview settings for $url with view $view", async ({ url, view, timeZone, expected }) => {
  act(() => root.render(<Editor pluginConfigUrl={url} pluginSettings={{ view, timeZone }} />));
  await refresh();
  const { body } = fetchPreview.mock.lastCall![0];
  const previewSettings = Object.fromEntries(Object.entries(body).filter(([key]) => key === "view" || key === "timeZone"));
  expect(previewSettings).toEqual(expected);
});
