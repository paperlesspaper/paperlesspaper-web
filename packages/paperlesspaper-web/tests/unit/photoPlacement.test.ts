// @vitest-environment jsdom
import { FabricImage, filters } from "fabric";
import { describe, expect, it } from "vitest";
import {
  centerPhoto,
  resetPhoto,
} from "../../src/components/Epaper/Integrations/ImageEditor/photoPlacement";

const size = { width: 480, height: 800 };

function editedPhoto() {
  const img = new FabricImage(new Image(600, 400), {
    left: 17,
    top: -40,
    originX: "left",
    originY: "top",
    cropX: 35,
    cropY: 20,
    width: 350,
    height: 150,
    scaleX: 1.7,
    scaleY: 1.3,
    angle: 30,
    flipX: true,
    skewY: 12,
  });
  img.filters.push(new filters.Brightness({ brightness: 0.4 }));
  return img;
}

describe("photo placement", () => {
  it("centers a rotated and cropped photo using its visual center", () => {
    const photo = editedPhoto();
    const before = photo.toObject();
    centerPhoto(photo, size);
    expect(photo.getCenterPoint().x).toBeCloseTo(240);
    expect(photo.getCenterPoint().y).toBeCloseTo(400);
    expect(photo.toObject()).toEqual({
      ...before,
      left: expect.any(Number),
      top: expect.any(Number),
    });
  });

  it.each([
    { originalWidth: 300, scale: 0.5 },
    { originalWidth: undefined, scale: 0.8 },
  ])(
    "resets geometry and filters with saved width $originalWidth",
    ({ originalWidth, scale }) => {
      const photo = Object.assign(editedPhoto(), {
        memoInitialDisplayWidth: originalWidth,
      });
      resetPhoto(photo, size);
      expect(photo).toMatchObject({
        width: 600,
        height: 400,
        scaleX: scale,
        scaleY: scale,
        cropX: 0,
        cropY: 0,
        angle: 0,
        flipX: false,
        flipY: false,
        skewX: 0,
        skewY: 0,
        filters: [],
      });
      expect(photo.getCenterPoint()).toMatchObject({ x: 240, y: 400 });
    },
  );
});
