// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  store: null as any,
  canvas: null as any,
  deviceBlob: null as Blob | null,
  previewBlob: null as Blob | null,
  generatePreview: vi.fn(),
  editorMount: vi.fn(),
  editor: null as any,
  shareTargetId: undefined as string | undefined,
}));
vi.mock("react-i18next", () => ({ Trans: ({ children }: any) => children }));
vi.mock("helpers/useQs", () => ({ default: () => ({ shareTargetId: mocks.shareTargetId }) }));
vi.mock("../../src/components/Epaper/Integrations/IntegrationModal", () => ({ default: ({ children }: any) => children }));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/ImageEditorElements", () => ({ default: () => null }));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/Editor", () => ({ default: (props: any) => {
  mocks.editor = props;
  React.useEffect(() => { mocks.editorMount(mocks.store.size); }, []);
  return null;
} }));
vi.mock("../../src/components/Epaper/Integrations/useIntegrationForm", () => ({ default: () => mocks.store }));
vi.mock("../../src/components/Epaper/Integrations/ImageEditor/useImageEditorTools", () => ({
  default: ({ fabricRef, renderCanvasRef, previewCanvasRef }: any) => {
    fabricRef.current = mocks.canvas;
    renderCanvasRef.current = { toBlob: (callback: any) => callback(mocks.deviceBlob) };
    previewCanvasRef.current = { toBlob: (callback: any) => callback(mocks.previewBlob) };
    return { generatePreview: mocks.generatePreview, resizeCanvas: vi.fn() };
  },
}));

import ImageEditor, { type ImageEditorHandle } from "../../src/components/Epaper/Integrations/ImageEditor/ImageEditor";

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.shareTargetId = undefined;
  mocks.deviceBlob = new Blob(["native panel colors"], { type: "image/png" });
  mocks.previewBlob = new Blob(["already reduced preview colors"], { type: "image/png" });
  mocks.generatePreview.mockResolvedValue({});
  mocks.canvas = {
    getObjects: () => [{ type: "image" }],
    discardActiveObject: vi.fn(), requestRenderAll: vi.fn(),
    toObject: () => ({ objects: mocks.canvas.getObjects() }),
    width: 800, height: 480, viewportTransform: [1, 0, 0, 1, 0, 0],
    enableRetinaScaling: false, skipControlsDrawing: false,
    calcViewportBoundaries: vi.fn(),
    toCanvasElement: vi.fn(() => ({
      toBlob: (callback: any, type: string) => callback(new Blob(["full color source"], { type })),
    })),
  };
  mocks.store = {
    urlId: "new", size: { width: 800, height: 480 },
    form: { setValue: vi.fn(), getValues: () => ({ orientation: "landscape" }) },
  };
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

const readBlob = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});

it.each([[800, 480], [480, 800]])("saves the full color original at %i × %i alongside the unchanged panel image", async (width, height) => {
  mocks.store.size = { width, height };
  const ref = React.createRef<ImageEditorHandle>();
  await act(async () => root.render(<ImageEditor ref={ref} />));
  let result: Awaited<ReturnType<ImageEditorHandle["exportImageData"]>>;
  await act(async () => { result = await ref.current!.exportImageData(); });
  expect(result!.dataDirect).toBe(mocks.deviceBlob);
  expect(await readBlob(result!.dataOriginal)).toBe("full color source");
  expect(mocks.canvas.toCanvasElement).toHaveBeenCalledWith(1, { width, height });
  expect(mocks.store.form.setValue).toHaveBeenCalledWith("dataOriginal", result!.dataOriginal);
});

it("mounts the canvas only after orientation is initialized and blocks premature exports", async () => {
  const ref = React.createRef<ImageEditorHandle>();
  const ready = vi.fn();
  mocks.store.isInitializingOrientation = true;
  mocks.store.size = { width: 480, height: 800 };
  await act(async () => root.render(<ImageEditor ref={ref} onSourceReady={ready} />));
  expect(mocks.editorMount).not.toHaveBeenCalled();
  expect(ready).not.toHaveBeenCalled();
  expect(ref.current!.getEditorState()).toBeNull();
  expect(await ref.current!.exportImageData()).toBeNull();

  mocks.store.isInitializingOrientation = false;
  mocks.store.size = { width: 800, height: 480 };
  await act(async () => root.render(<ImageEditor ref={ref} onSourceReady={ready} />));
  expect(mocks.editorMount).toHaveBeenCalledExactlyOnceWith({ width: 800, height: 480 });
  expect(ready).toHaveBeenCalledOnce();
});

it("waits for the actual shared photo, blocks a failure and allows a successful retry", async () => {
  const ref = React.createRef<ImageEditorHandle>();
  mocks.shareTargetId = "first";
  await act(async () => root.render(<ImageEditor ref={ref} />));
  expect(mocks.editor.shareId).toBe("first");
  expect(await ref.current!.exportImageData()).toBeNull();
  await act(async () => mocks.editor.onSourceReady(new Error("unreadable")));
  expect(await ref.current!.exportImageData()).toBeNull();
  expect(mocks.generatePreview).not.toHaveBeenCalled();
  await act(async () => mocks.editor.onSourceReady());
  await act(async () => {
    expect(await ref.current!.exportImageData()).not.toBeNull();
  });
  mocks.shareTargetId = "second";
  await act(async () => root.render(<ImageEditor ref={ref} />));
  expect(await ref.current!.exportImageData()).toBeNull();
});

it("does not re-import the first shared file in a batch editor", async () => {
  mocks.shareTargetId = "batch";
  await act(async () => root.render(<ImageEditor image="second.jpg" />));
  expect(mocks.editor.shareId).toBeUndefined();
  expect(mocks.editor.image).toBe("second.jpg");
});

it("cannot save a new empty canvas after a failed file selection", async () => {
  mocks.canvas.getObjects = () => [];
  const ref = React.createRef<ImageEditorHandle>();
  await act(async () => root.render(<ImageEditor ref={ref} />));
  expect(await ref.current!.exportImageData()).toBeNull();
  expect(mocks.store.form.setValue).not.toHaveBeenCalled();
});

it("cannot use stale panel data when rendering fails or produces an empty blob", async () => {
  const ref = React.createRef<ImageEditorHandle>();
  await act(async () => root.render(<ImageEditor ref={ref} />));
  mocks.generatePreview.mockResolvedValueOnce(undefined);
  expect(await ref.current!.exportImageData()).toBeNull();
  mocks.deviceBlob = new Blob([]);
  expect(await ref.current!.exportImageData()).toBeNull();
  expect(mocks.store.form.setValue).not.toHaveBeenCalled();
});
