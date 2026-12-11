// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useForm, type UseFormReturn } from "react-hook-form";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ form: null as UseFormReturn<any> | null }));

vi.mock("@internetderdinge/web", () => ({
  devAppsBaseReplacement: (value: unknown) => value,
  resolvePossiblyRelativeUrl: (value: string, base: string) => new URL(value, base).href,
  useLocaleDate: () => ({}),
  useVisibility: () => false,
}));
vi.mock("@progressiveui/react", () => ({ Button: "button", Empty: "div" }));
vi.mock("react-i18next", () => ({
  Trans: "span",
  useTranslation: () => ({ t: (value: string) => value }),
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ paper: "paper" }) }));
vi.mock("helpers/formatDistanceShort", () => ({ default: () => "" }));
vi.mock("helpers/useCurrentUser", () => ({ useDebug: () => false }));
vi.mock("helpers/useUsers", () => ({ useActiveUserDevice: () => ({}) }));
vi.mock("ducks/devices", () => ({
  devicesApi: {
    useGetImageQuery: () => ({}),
    endpoints: { getSingleDevices: { useQuerySubscription: () => ({}) } },
  },
}));
vi.mock("ducks/ePaper/papersApi", () => ({
  papersApi: {
    useGenerateImageUrlQuery: () => ({}),
    useUploadSingleImageMutation: () => [null, {}],
    useUpdateSinglePapersMutation: () => [null, {}],
    useGetIntegrationPushContentQuery: () => ({}),
  },
}));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/useEditor", () => ({
  default: () => ({ form: state.form, setModalOpen: vi.fn() }),
}));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/useRotationList", () => ({
  default: () => ({
    portrait: { width: 480, height: 800 },
    landscape: { width: 800, height: 480 },
  }),
}));
vi.mock("../../src/components/Epaper/Overview/FrameViewport", () => ({
  default: ({ children }: any) => children({ scale: 1 }),
}));
vi.mock("../../src/components/Epaper/Overview/PhotoFrameContent", () => ({ default: () => null }));
vi.mock("../../src/components/Epaper/Overview/PhotoFrameMeta", () => ({ default: () => null }));

import { applyManifestToForm } from "../../src/components/Epaper/Integrations/OpenIntegrationEditor/manifest";
import PhotoFrame from "../../src/components/Epaper/Overview/PhotoFrame";

it("sends nested form edits to the existing preview without waiting for new calendar data", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const paper = {
    id: "paper",
    kind: "plugin",
    meta: {
      pluginConfigUrl: "https://integrations.example/calendar/config.json",
      pluginRenderPage: "https://integrations.example/calendar/render.html",
      pluginManifest: { requiredPermissions: ["googleCalendar"], language: ["en", "de"] },
      code: "credential-test-code",
      googleCalendar: {
        access_token: "credential-test-access",
        refresh_token: "credential-test-refresh",
        id_token: "credential-test-id",
        serverAuthCode: "credential-test-native-code",
        lastExchangedServerAuthCode: "credential-test-used-code",
      },
      pluginSettings: { view: "agenda", fontScale: 100 },
      calendarData: { events: [{ summary: "Design review" }], calendarAuth: "credential-test-extra" },
    },
  };
  function Editor() {
    state.form = useForm({ defaultValues: paper });
    return <PhotoFrame variant="preview" paper={paper} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<Editor />));
    const iframe = host.querySelector("iframe")!;
    const messages: any[] = [];
    vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation((message) => {
      // postMessage delivers a snapshot rather than a reference to form state.
      messages.push(JSON.parse(JSON.stringify(message)));
    });
    act(() => iframe.dispatchEvent(new Event("load")));
    expect(messages.map(message => message.type)).toEqual(["INIT", "GOOGLECALENDAR"]);
    expect(JSON.stringify(messages)).not.toContain("credential-test");
    expect(iframe.src).not.toContain("credential-test");
    expect(messages[0].data.meta.pluginManifest.language).toEqual(["en", "de"]);
    messages.length = 0;
    act(() => state.form!.setValue("meta.googleCalendar.access_token", "credential-test-rotated"));
    expect(messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(messages)).not.toContain("credential-test");
    expect(messages.at(-1).data.meta.pluginSettings.view).toBe("agenda");

    for (const view of ["rolling-week", "day-timeline", "year"]) {
      messages.length = 0;
      act(() => state.form!.setValue("meta.pluginSettings.view", view));
      expect(host.querySelector("iframe")).toBe(iframe);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages.at(-1).data.meta.pluginSettings.view).toBe(view);
      expect(messages.at(-1).data.calendarData.events).toEqual(paper.meta.calendarData.events);
    }

    act(() => state.form!.setValue("meta.pluginSettings.fontScale", 125));
    expect(messages.at(-1).data.meta.pluginSettings.fontScale).toBe(125);
    act(() => state.form!.setValue("meta.calendarData.events", [{ summary: "Updated event" }]));
    expect(messages.at(-1).data.calendarData.events).toEqual([{ summary: "Updated event" }]);
    act(() => iframe.dispatchEvent(new Event("load")));
    expect(messages.at(-1).data.meta.pluginSettings.view).toBe("year");
    expect(messages.at(-1).data.meta.pluginSettings.fontScale).toBe(125);
    expect(paper.meta.pluginSettings.view).toBe("agenda");

    messages.length = 0;
    act(() => state.form!.setValue("meta.pluginManifest.requiredPermissions", []));
    expect(messages.map(message => message.type)).toEqual(["INIT"]);
    expect(messages[0].data.meta.calendarData).toBeUndefined();

    messages.length = 0;
    act(() => state.form!.setValue("kind", "google-calendar"));
    expect(messages.map(message => message.type)).toEqual(["INIT", "GOOGLECALENDAR"]);
    expect(messages.at(-1).data.calendarData.events).toEqual([{ summary: "Updated event" }]);
    expect(JSON.stringify(messages)).not.toContain("credential-test");
  } finally {
    act(() => root.unmount());
    host.remove();
    state.form = null;
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
});

it.each([
  { location: "paper", fields: { requiredPermissions: ["googleCalendar"] }, meta: {} },
  { location: "manifest", fields: { pluginManifest: { requiredPermissions: ["googleCalendar"] } }, meta: {} },
  { location: "meta", fields: {}, meta: { requiredPermissions: ["googleCalendar"] } },
])("previews a saved $location calendar grant only for its renderer", ({ fields, meta }) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const paper = {
    id: "paper", kind: "plugin", ...fields,
    meta: {
      ...meta,
      pluginConfigUrl: "https://integrations.example/calendar/config.json",
      pluginRenderPage: "./render.html",
      calendarData: { events: [{ summary: "Design review" }] },
    },
  };
  function Editor() {
    state.form = useForm({ defaultValues: paper });
    return <PhotoFrame variant="preview" paper={paper} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function loadFrame() {
    const frame = host.querySelector("iframe")!;
    const send = vi.spyOn(frame.contentWindow!, "postMessage");
    send.mockClear();
    act(() => frame.dispatchEvent(new Event("load")));
    return send.mock.calls.map(([message]) => message);
  }
  try {
    act(() => root.render(<Editor />));
    const messages = loadFrame();
    expect(messages.map(message => message.type)).toEqual(["INIT", "GOOGLECALENDAR"]);
    expect(messages[1].data.calendarData.events).toEqual(paper.meta.calendarData.events);

    act(() => state.form!.setValue("meta.pluginConfigUrl", "https://another.example/config.json"));
    const changed = loadFrame();
    expect(changed.map(message => message.type)).toEqual(["INIT"]);
    expect(changed[0].data.meta.calendarData).toBeUndefined();

    act(() => {
      state.form!.setValue("meta.pluginConfigUrl", paper.meta.pluginConfigUrl);
      applyManifestToForm(state.form, { name: "Calendar", version: "2" });
    });
    const revoked = loadFrame();
    expect(revoked.map(message => message.type)).toEqual(["INIT"]);
    expect(revoked[0].data.meta.calendarData).toBeUndefined();
  } finally {
    act(() => root.unmount());
    host.remove();
    state.form = null;
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
});
