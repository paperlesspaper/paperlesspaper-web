import * as fabric from "fabric";
import type { FabricImage } from "fabric/es";

type CanvasSize = { width: number; height: number };
type Photo = FabricImage & { memoInitialDisplayWidth?: number };

export function centerPhoto(photo: Photo, size: CanvasSize) {
  photo.setPositionByOrigin(
    new fabric.Point(size.width / 2, size.height / 2),
    "center",
    "center",
  );
  photo.setCoords();
}

export function resetPhoto(photo: Photo, size: CanvasSize) {
  // Clear legacy filters as well as the current image adjustments.
  photo.filters = [];
  photo.applyFilters();
  const { width, height } = photo.getOriginalSize();
  const initialWidth = photo.memoInitialDisplayWidth;
  const scale =
    Number.isFinite(initialWidth) && initialWidth > 0
      ? initialWidth / width
      : Math.min(size.width / width, size.height / height);

  photo.set({
    width,
    height,
    cropX: 0,
    cropY: 0,
    angle: 0,
    flipX: false,
    flipY: false,
    skewX: 0,
    skewY: 0,
    scaleX: scale,
    scaleY: scale,
  });
  centerPhoto(photo, size);
}
