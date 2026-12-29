import { isPhotoCandidate } from "./photoFile";
import { Capacitor } from "@capacitor/core";
import type {
  ShareReceivedEvent,
  SharedFile,
} from "@capgo/capacitor-share-target";

const SHARE_TARGET_STORAGE_PREFIX = "paperlesspaper-share-target:";

export type StoredShareTargetImage = {
  uri: string;
  name: string;
  mimeType: string;
};

export type StoredShareTargetPayload = {
  id: string;
  images: StoredShareTargetImage[];
  title?: string;
  texts?: string[];
  createdAt: number;
};

const isImageSharedFile = (file: SharedFile) =>
  Boolean(file?.uri) && isPhotoCandidate(file.mimeType);

export const storeShareTargetPayload = (
  event: ShareReceivedEvent
): StoredShareTargetPayload | null => {
  const images = (event.files || []).filter(isImageSharedFile).map((file) => ({
    uri: file.uri,
    name: file.name || "shared-image",
    mimeType: file.mimeType || "application/octet-stream",
  }));

  if (images.length === 0) return null;

  const payload = {
    id: crypto.randomUUID(),
    images,
    title: event.title,
    texts: event.texts,
    createdAt: Date.now(),
  };

  sessionStorage.setItem(
    `${SHARE_TARGET_STORAGE_PREFIX}${payload.id}`,
    JSON.stringify(payload)
  );

  return payload;
};

export const getShareTargetPayload = (
  id?: string | string[] | null
): StoredShareTargetPayload | null => {
  const shareTargetId = Array.isArray(id) ? id[0] : id;
  if (!shareTargetId) return null;

  const rawPayload = sessionStorage.getItem(
    `${SHARE_TARGET_STORAGE_PREFIX}${shareTargetId}`
  );
  if (!rawPayload) return null;

  try {
    return JSON.parse(rawPayload);
  } catch (error) {
    console.error("Failed to parse shared image payload", error);
    return null;
  }
};

export const getSharedPhoto = async (
  image: StoredShareTargetImage
): Promise<File> => {
  // A share carries a local attachment. Never follow a shared web link as a file.
  const { uri } = image;
  if (!/^(?:file:\/\/|content:\/\/|\/(?!\/)|data:|blob:)/i.test(uri)) {
    throw new Error("Missing local photo");
  }
  const url = /^(data|blob):/i.test(uri) ? uri : Capacitor.convertFileSrc(uri);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("Could not read the shared photo");
    const blob = await response.blob();
    if (!blob.size) throw new Error("Empty shared photo");
    return new File([blob], image.name, { type: blob.type || image.mimeType });
  } finally {
    clearTimeout(timeout);
  }
};
