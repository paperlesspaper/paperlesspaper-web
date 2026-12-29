import { photoMimeType } from "helpers/photoFile";

export type PreparedEditorImageSource = {
  previewUrl: string;
  fullUrl: string;
  previewWidth?: number;
  previewHeight?: number;
  fullWidth?: number;
  fullHeight?: number;
};

export const EDITOR_IMAGE_PREVIEW_MAX_SIZE = 1280;

export const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => {
      reject(new Error(`Failed to read image file: ${file.name}`));
    };

    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Unexpected image data for file: ${file.name}`));
        return;
      }

      resolve(reader.result);
    };

    reader.readAsDataURL(file);
  });

const getNormalizedImageMimeType = (
  mimeType?: string,
  imageUrl?: string,
): string => {
  const normalizedMimeType = mimeType?.toLowerCase();
  const normalizedImageUrl = imageUrl?.startsWith("data:")
    ? imageUrl.slice(0, 32).toLowerCase()
    : imageUrl?.toLowerCase();

  if (
    normalizedMimeType === "image/jpeg" ||
    normalizedMimeType === "image/jpg"
  ) {
    return "image/jpeg";
  }

  if (normalizedMimeType === "image/png") {
    return "image/png";
  }

  if (
    normalizedImageUrl?.startsWith("data:image/jpeg") ||
    normalizedImageUrl?.startsWith("data:image/jpg") ||
    /\.(jpe?g)(?:[?#].*)?$/.test(normalizedImageUrl || "")
  ) {
    return "image/jpeg";
  }

  return "image/png";
};

export const loadImageElement = (
  imageUrl: string,
  crossOrigin?: "anonymous" | "" | null,
): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin !== undefined && crossOrigin !== null) {
      image.crossOrigin = crossOrigin;
    }

    const cleanup = () => {
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
    };
    const timer = setTimeout(() => {
      cleanup();
      image.removeAttribute("src");
      reject(new Error("EDITOR_LOAD_TIMEOUT"));
    }, 30_000);
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      reject(new Error("Image could not be loaded."));
    };
    image.src = imageUrl;
  });

export const prepareImageUrlForEditor = async ({
  imageUrl,
  maxSize = EDITOR_IMAGE_PREVIEW_MAX_SIZE,
  mimeType,
  crossOrigin,
}: {
  imageUrl: string;
  maxSize?: number;
  mimeType?: string;
  crossOrigin?: "anonymous" | "" | null;
}): Promise<PreparedEditorImageSource> => {
  const image = await loadImageElement(imageUrl, crossOrigin);
  const fullWidth = image.naturalWidth || image.width;
  const fullHeight = image.naturalHeight || image.height;

  if (!fullWidth || !fullHeight) throw new Error("Invalid photo dimensions");

  const result: PreparedEditorImageSource = {
    previewUrl: imageUrl,
    fullUrl: imageUrl,
    previewWidth: fullWidth,
    previewHeight: fullHeight,
    fullWidth,
    fullHeight,
  };

  if (Math.max(fullWidth, fullHeight) <= maxSize) {
    return result;
  }

  const canvas = document.createElement("canvas");
  if (fullHeight >= fullWidth) {
    canvas.height = maxSize;
    canvas.width = Math.round((maxSize / fullHeight) * fullWidth);
  } else {
    canvas.width = maxSize;
    canvas.height = Math.round((maxSize / fullWidth) * fullHeight);
  }

  const context = canvas.getContext("2d");
  if (!context) {
    return result;
  }

  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return {
      ...result,
      previewUrl: canvas.toDataURL(
        getNormalizedImageMimeType(mimeType, imageUrl),
      ),
      previewWidth: canvas.width,
      previewHeight: canvas.height,
    };
  } catch (error) {
    console.warn("Could not create editor preview image", error);
    return result;
  } finally {
    // Release GPU backing stores before the next mobile batch item.
    canvas.width = canvas.height = 0;
  }
};

export const resizeImageDataUrl = async (
  maxSize: number,
  imageUrl: string,
  mimeType?: string,
): Promise<string> =>
  (
    await prepareImageUrlForEditor({
      imageUrl,
      maxSize,
      mimeType,
    })
  ).previewUrl;

const preparePhotoSource = async (
  photo: File,
  maxSize: number,
  previewOnly: boolean,
): Promise<PreparedEditorImageSource> => {
  // Avoid a second full-resolution copy of each original in a batch.
  const imageUrl = previewOnly
    ? URL.createObjectURL(photo)
    : await readFileAsDataUrl(photo);
  try {
    const source = await prepareImageUrlForEditor({
      imageUrl,
      maxSize,
      mimeType: photo.type,
    });
    if (!previewOnly) return source;
    const previewUrl = source.previewUrl === imageUrl
      ? await readFileAsDataUrl(photo)
      : source.previewUrl;
    return { ...source, fullUrl: previewUrl, previewUrl };
  } finally {
    if (previewOnly) URL.revokeObjectURL(imageUrl);
  }
};

const preparePhoto = async (file: File, maxSize: number, previewOnly: boolean) => {
  if (!file.size) throw new Error("Empty photo");
  const type = await photoMimeType(file);
  const photo = type === file.type ? file : new File([file], file.name, { type });
  try {
    return await preparePhotoSource(photo, maxSize, previewOnly);
  } catch (error) {
    if (type !== "image/heif" && type !== "image/heic") throw error;
    // Keep conversion local and load the decoder only on runtimes without HEIF.
    const { heicTo } = await import("heic-to");
    const jpeg = await heicTo({ blob: photo, type: "image/jpeg", quality: 0.94 });
    return preparePhotoSource(
      new File([jpeg], file.name, { type: "image/jpeg" }),
      maxSize,
      previewOnly,
    );
  }
};

export const prepareImageFileSourcesForEditor = (
  file: File,
  maxSize = EDITOR_IMAGE_PREVIEW_MAX_SIZE,
) => preparePhoto(file, maxSize, false);

export const prepareBatchPhoto = (file: File) =>
  preparePhoto(file, EDITOR_IMAGE_PREVIEW_MAX_SIZE, true);

export const prepareImageFileForEditor = async (
  file: File,
  maxSize = EDITOR_IMAGE_PREVIEW_MAX_SIZE,
): Promise<string> => {
  return (await prepareImageFileSourcesForEditor(file, maxSize)).previewUrl;
};
