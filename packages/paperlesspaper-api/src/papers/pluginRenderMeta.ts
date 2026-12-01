type PluginMeta = {
  language?: string;
  pluginManifest?: { language?: string[] };
  pluginSettings?: Record<string, unknown>;
};

// The SDK reads settings and supported languages from meta on each INIT message.
export function pluginRenderMeta(meta?: PluginMeta) {
  return {
    language: meta?.language,
    pluginSettings: meta?.pluginSettings || {},
    pluginManifest: { language: meta?.pluginManifest?.language },
  };
}
