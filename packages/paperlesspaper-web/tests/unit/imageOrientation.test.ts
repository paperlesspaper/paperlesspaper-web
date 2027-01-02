import { createCanvas } from "@napi-rs/canvas";
import { aitjcizeSpectra6Palette, replaceColors } from "epdoptimize";
import { expect, it } from "vitest";
import { Rect } from "fabric";
import {
  drawDitheredImage,
  resizeImageForOrientation,
} from "../../src/components/Epaper/Integrations/ImageEditor/imageOrientation";

const portrait = { width: 480, height: 800 };
const landscape = { width: 800, height: 480 };

it("keeps a frame-filling photograph covered when changing orientation", () => {
  const image = new Rect({
    width: 600,
    height: 1000,
    strokeWidth: 0,
    originX: "center",
    originY: "center",
    left: 240,
    top: 400,
    scaleX: 0.8,
    scaleY: 0.8,
  });
  resizeImageForOrientation(image, portrait, landscape);
  const bounds = image.getBoundingRect();
  expect(bounds.left).toBeCloseTo(0);
  expect(bounds.top).toBeLessThanOrEqual(0);
  expect(bounds.left + bounds.width).toBeCloseTo(800);
  expect(bounds.top + bounds.height).toBeGreaterThanOrEqual(480);
});

it.each([0, 90, 33])(
  "preserves crop zoom and offset over repeated orientation changes at %i degrees",
  (angle) => {
    const image = new Rect({
      width: 600,
      height: 1000,
      angle,
      strokeWidth: 0,
      originX: "left",
      originY: "top",
      left: -50,
      top: -80,
      scaleX: 1.4,
      scaleY: 1.4,
    });
    const before = image.toObject();
    for (let i = 0; i < 10; i++) {
      resizeImageForOrientation(image, portrait, landscape);
      resizeImageForOrientation(image, landscape, portrait);
    }
    for (const key of ["left", "top", "scaleX", "scaleY", "angle"] as const) {
      expect(image[key]).toBeCloseTo(before[key], 8);
    }
  }
);

it.each([
  ["epd7", "portrait", [4, 2, 0, 5, 3, 1]],
  ["epd7", "landscape", [5, 4, 3, 2, 1, 0]],
  ["openpaper13", "portrait", [4, 2, 0, 5, 3, 1]],
  ["openpaper13", "landscape", [0, 1, 2, 3, 4, 5]],
] as const)("preserves exact panel colors for %s in %s", (frameKind, orientation, order) => {
  const width = orientation === "portrait" ? 2 : 3;
  const preview = createCanvas(width, aitjcizeSpectra6Palette.length / width);
  const source = preview.getContext("2d");
  aitjcizeSpectra6Palette.forEach(({ color }, index) => {
    source.fillStyle = color;
    source.fillRect(index % width, Math.floor(index / width), 1, 1);
  });

  const output = createCanvas(3, 2);
  const ctx = output.getContext("2d");
  // Native canvas may snap rotations that Firefox interpolates. Check the
  // sampling mode at draw time as well as the actual device pixels.
  const draw = ctx.drawImage.bind(ctx);
  ctx.drawImage = (...args) => {
    expect(ctx.imageSmoothingEnabled).toBe(false);
    draw(...args);
  };
  drawDitheredImage(
    ctx as unknown as CanvasRenderingContext2D,
    preview as unknown as HTMLCanvasElement,
    orientation,
    frameKind,
  );
  expect(ctx.getTransform().isIdentity).toBe(true);
  expect(ctx.imageSmoothingEnabled).toBe(true);

  replaceColors(output, output, aitjcizeSpectra6Palette);
  const pixels = ctx.getImageData(0, 0, 3, 2).data;
  const expected = order.flatMap((index) => [
    ...Buffer.from(aitjcizeSpectra6Palette[index].deviceColor.slice(1), "hex"),
    255,
  ]);
  expect([...pixels]).toEqual(expected);
});
