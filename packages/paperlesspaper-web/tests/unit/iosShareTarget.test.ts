// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { storeShareTargetPayload } from "../../src/helpers/shareTarget";
import { testPng } from "../e2e/utils/imageFixture";

it.runIf(process.platform === "darwin")(
  "hands iOS image representations and file URLs to the editor once in selection order",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "share-target-"));
    const binary = join(directory, "share-target");
    const jpeg = resolve("tests/e2e/fixtures/portrait-phone.jpg");
    try {
      execFileSync("xcrun", [
        "swiftc",
        "ios/App/shareextension/ShareAttachmentLoader.swift",
        "tests/unit/iosShareTarget.swift",
        "-o",
        binary,
      ]);
      writeFileSync(join(directory, "no extension"), testPng);
      const event = JSON.parse(
        execFileSync(binary, [directory, jpeg], { encoding: "utf8" })
      );
      const payload = storeShareTargetPayload(event);
      if (!payload) throw new Error("The share was discarded");

      expect(payload.texts).toEqual([
        "Photo caption",
        "https://example.org/link.jpg",
      ]);
      const { images } = payload;
      expect(images.map((image) => image.mimeType)).toEqual([
        "image/jpeg",
        "image/png",
        "image/jpeg",
        "image/png",
        "image/jpeg",
      ]);
      expect(new Set(images.map((image) => image.uri)).size).toBe(
        images.length
      );
      for (const image of images) {
        expect(fileURLToPath(image.uri)).toBe(join(directory, image.name));
        expect(readFileSync(fileURLToPath(image.uri))).toEqual(
          image.mimeType === "image/jpeg" ? readFileSync(jpeg) : testPng
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000
);
