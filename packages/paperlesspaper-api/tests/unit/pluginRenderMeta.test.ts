import { expect, it } from "vitest";
import { pluginRenderMeta } from "../../src/papers/pluginRenderMeta";

it("passes the language contract and date locale to the device renderer", () => {
  const meta = {
    language: "en-US",
    pluginManifest: { language: ["en", "de"], requiredPermissions: ["googleCalendar"] },
    pluginSettings: { locale: "en-GB" },
    googleCalendar: { access_token: "private" },
  };
  expect(pluginRenderMeta(meta)).toEqual({
    language: "en-US",
    pluginManifest: { language: ["en", "de"] },
    pluginSettings: { locale: "en-GB" },
  });
});
