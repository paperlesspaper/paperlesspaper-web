import { applicationsByKind } from "./applications";

type CalendarManifest = {
  requiredPermissions?: unknown;
  configUrl?: string;
  url?: string;
  renderPage?: string;
};

type CalendarPaper = {
  kind?: string;
  requiredPermissions?: unknown;
  pluginManifest?: CalendarManifest;
  meta?: {
    requiredPermissions?: unknown;
    pluginManifest?: CalendarManifest;
    pluginConfigUrl?: string;
    pluginRenderPage?: string;
    url?: string;
  };
};

export const GOOGLE_CALENDAR_PERMISSION = "googleCalendar";

export function paperRequiresGoogleCalendar(paper?: CalendarPaper): boolean {
  const permissions =
    paper?.meta?.pluginManifest?.requiredPermissions ||
    paper?.pluginManifest?.requiredPermissions ||
    paper?.meta?.requiredPermissions ||
    paper?.requiredPermissions;

  return (
    paper?.kind === "google-calendar" ||
    (Array.isArray(permissions) && permissions.includes(GOOGLE_CALENDAR_PERMISSION))
  );
}

export function isBuiltinGoogleCalendar(paper?: CalendarPaper): boolean {
  if (paper?.kind !== "plugin" || !paper.meta) return false;
  const meta = paper.meta;
  const configUrl =
    meta.pluginConfigUrl || meta.pluginManifest?.configUrl || meta.pluginManifest?.url || meta.url;
  const renderPage = meta.pluginRenderPage || meta.pluginManifest?.renderPage || "./render.html";
  try {
    const url = new URL(renderPage, configUrl);
    const builtin = new URL("render.html", applicationsByKind("google-calendar-new").pluginConfigUrl);
    return url.origin === builtin.origin && url.pathname === builtin.pathname;
  } catch {
    return false;
  }
}
