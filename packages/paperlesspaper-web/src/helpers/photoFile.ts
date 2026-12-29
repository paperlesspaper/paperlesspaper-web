// Some Android content providers and iOS file shares omit the media type.
// Admit these as candidates only. The editor must decode the bytes before saving.
export const isPhotoCandidate = (type?: string | null) => {
  const mime = (type || "").split(";")[0].trim().toLowerCase();
  return (
    !mime || mime === "application/octet-stream" || mime.startsWith("image/")
  );
};

export const photoImportError =
  "Could not load this photo. Try again or export it as JPEG or PNG.";

// Local files may have neither a meaningful extension nor a MIME type.
// In particular, .heif is a container and can also contain AVIF.
export const photoMimeType = async (file: File) => {
  const bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (header.startsWith("GIF8")) return "image/gif";
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP")
    return "image/webp";
  if (header.slice(4, 8) === "ftyp") {
    const brand = header.slice(8, 12);
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/.test(brand))
      return "image/heic";
    if (brand === "mif1" || brand === "msf1") return "image/heif";
  }
  return file.type;
};
