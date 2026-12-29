import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { photoMimeType } from "../../src/helpers/photoFile";
import {
  getSharedPhoto,
  storeShareTargetPayload,
} from "../../src/helpers/shareTarget";

const generic = {
  name: "untitled",
  mimeType: "application/octet-stream",
  uri: "file:///cache/42",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps local files with missing or generic types in order and ignores non-images", () => {
  vi.stubGlobal("sessionStorage", { setItem: vi.fn() });
  const result = storeShareTargetPayload({
    texts: [],
    title: "",
    files: [
      generic,
      { ...generic, uri: "content://photos/2", mimeType: "" },
      { ...generic, uri: "/cache/3", mimeType: "video/mp4" },
      { ...generic, uri: "", mimeType: "image/png" },
      { ...generic, uri: "/cache/5", mimeType: "image/jpeg" },
    ],
  });
  expect(result?.images.map((file) => file.uri)).toEqual([
    generic.uri,
    "content://photos/2",
    "/cache/5",
  ]);
});

it("recovers a HEIC attachment without an extension or a media type", async () => {
  const bytes = readFileSync("tests/mobile-import/test-pattern.heic");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(bytes)));
  const file = await getSharedPhoto(generic);
  expect(file.name).toBe("untitled");
  expect(await photoMimeType(file)).toBe("image/heic");
});

it.each([
  ["\xff\xd8\xff", "image/jpeg"],
  ["\x89PNG\r\n\x1a\n", "image/png"],
  ["....ftypmif1", "image/heif"],
  ["....ftypavif", "image/avif"],
])("identifies %s independently of the filename", async (header, expected) => {
  const file = new File([Buffer.from(header, "latin1")], "unknown.jpg");
  expect(await photoMimeType(file)).toBe(expected);
});

it("does not turn a missing file, empty response or remote link into a photo", async () => {
  const fetchPhoto = vi
    .fn()
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(new Response(""));
  vi.stubGlobal("fetch", fetchPhoto);
  await expect(getSharedPhoto(generic)).rejects.toThrow("Could not read");
  await expect(getSharedPhoto(generic)).rejects.toThrow("Empty");
  await expect(
    getSharedPhoto({ ...generic, uri: "https://example.org/a.jpg" })
  ).rejects.toThrow("Missing local");
  expect(fetchPhoto).toHaveBeenCalledTimes(2);
});

it("releases a stalled attachment so the next photo can load", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    (_: string, { signal }: RequestInit) =>
      new Promise((_, reject) =>
        signal!.addEventListener("abort", () => reject(new Error("aborted")))
      )
  );
  const error = expect(getSharedPhoto(generic)).rejects.toThrow("aborted");
  await vi.advanceTimersByTimeAsync(30_000);
  await error;
  expect(vi.getTimerCount()).toBe(0);
});
