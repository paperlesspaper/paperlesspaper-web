import { LAYOUT_RENDER_URL } from "./layout.service";
import httpStatus from "http-status";
import { validatePictureDevice } from "./pictureDevice.js";
import { fetchEditableImage } from "./fetchEditableImage";
import type { Request, Response } from "express";
import {
  ApiError,
  Token,
  catchAsync,
  createToken,
  devicesService,
  iotDevicesService,
  pick,
} from "@internetderdinge/api";
import papersService from "./papers.service";
import renderService from "../render/render.service";
import googleCalendarService from "./googleCalendar.service";
import crypto from "crypto";
import iotdeviceService from "../iotdevice/iotdevice.service";
import { aitjcizeSpectra6Palette } from "epdoptimize";
//import fs from 'fs';
//import path from 'path';

const e2eRenderPlaceholder = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAK0lEQVR4nGP8z8AARLJYBQjAwMDAwMDAYGdgYGBg+M+ABBgYGAIAF4cGB6TQXpAAAAAASUVORK5CYII=",
  "base64",
);

const shouldSnapshotCurrentFrame = (value: unknown): boolean => {
  return value === true || value === "true";
};

const shouldForceUpload = (value: unknown): boolean => {
  return value === true || value === "true";
};

export const createEntry = catchAsync(async (req: Request, res: Response) => {
  const meta = req.body.meta || {};
  const { calendarAuth, calendarData } =
    await googleCalendarService.updateGoogleCalendarEvents({
      ...req.body,
      meta,
    });

  const paper = await papersService.createPaper({
    ...req.body,
    meta: {
      ...meta,
      // Authorization codes are single-use; persist the exchanged tokens only.
      code: undefined,
      calendarData,
      googleCalendar: { ...meta.googleCalendar, ...calendarAuth },
    },
  });

  res.status(httpStatus.CREATED).send(paper);
});

export const getEntries = catchAsync(async (req: Request, res: Response) => {
  const filter = pick(req.query, ["name", "role"]);
  const options = pick(req.query, ["sortBy", "limit", "page"]);
  const result = await papersService.queryPapers(filter, options);
  res.send(result);
});

export const queryPapersByDevice = catchAsync(
  async (req: Request, res: Response) => {
    const filter = pick(req.query, [
      "name",
      "role",
      "organization",
      "deviceId",
    ]);
    const options = pick(req.query, ["sortBy", "limit", "page"]);

    const imageFilter = req.query.orientedImagesOnly === "true"
      ? { kind: "image", "meta.orientation": { $in: ["portrait", "landscape"] } }
      : {};

    const result = await papersService.queryPapersByDevice({ ...filter, ...imageFilter }, {
      ...options,
      timestamps: true,
    });
    res.send(result);
  },
);

export const getEntry = catchAsync(async (req: Request, res: Response) => {
  const paper = await papersService.getById(req.params.paperId);
  if (!paper) {
    throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
  }
  // Slideshows saved before deletion cleanup can still reference missing papers.
  if (paper.kind === "slides") {
    paper.meta = await papersService.sanitizeSelectedPapers({
      meta: paper.meta,
      organizationId: paper.organization,
      deviceId: paper.deviceId,
    });
  }
  res.send(paper);
});

export const getCalendarByEntry = catchAsync(
  async (req: Request, res: Response) => {
    const paper = await papersService.getById(req.params.paperId);
    if (!paper) {
      throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
    }

    if (!googleCalendarService.paperRequiresGoogleCalendar(paper)) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "Calendar data is only available for papers with Google Calendar access",
      );
    }

    const googleCalendar = await googleCalendarService.getCalendarEvents(paper);

    res.send(googleCalendar);
  },
);

// Lightweight endpoint for refreshing calendar data without mutating the paper document
export const getCalendarPreview = catchAsync(
  async (req: Request, res: Response) => {
    const { selectedCalendars, dayRange, maxEvents, view, timeZone, code, googleCalendar } =
      req.body || {};
    const paper = await papersService.getById(req.params.paperId);

    if (!paper) {
      throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
    }

    if (!googleCalendarService.paperRequiresGoogleCalendar(paper)) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "Calendar preview is only available for papers with Google Calendar access",
      );
    }

    const plainPaper =
      typeof paper.toObject === "function" ? paper.toObject() : paper;

    const mergedMeta: Record<string, any> = {
      ...plainPaper.meta,
      // Never replay a code retained by an older version of the application.
      code,
      selectedCalendars:
        selectedCalendars || plainPaper.meta?.selectedCalendars,
    };

    if (googleCalendar && typeof googleCalendar === "object") {
      mergedMeta.googleCalendar = {
        ...plainPaper.meta?.googleCalendar,
        ...googleCalendar,
      };
    }

    const previewSettings = plainPaper.kind === "plugin"
      ? { ...plainPaper.meta?.pluginSettings }
      : mergedMeta;
    if (dayRange !== undefined) previewSettings.dayRange = dayRange;
    if (maxEvents !== undefined) previewSettings.maxEvents = maxEvents;
    if (plainPaper.kind === "plugin") {
      if (view !== undefined) previewSettings.view = view;
      if (timeZone !== undefined) previewSettings.timeZone = timeZone;
      mergedMeta.pluginSettings = previewSettings;
    }

    const preview = await googleCalendarService.updateGoogleCalendarEvents({
      ...plainPaper,
      meta: mergedMeta,
    });

    res.send(preview);
  },
);

export const updateEntry = catchAsync(async (req: Request, res: Response) => {
  const meta = req.body.meta || {};
  const { calendarAuth, calendarData } =
    await googleCalendarService.updateGoogleCalendarEvents({
      ...req.body,
      meta,
    });

  const paper = await papersService.updateById(req.params.paperId, {
    ...req.body,
    meta: {
      ...meta,
      code: undefined,
      calendarData,
      googleCalendar: { ...meta.googleCalendar, ...calendarAuth },
    },
  });
  res.send(paper);
});

export const deleteEntry = catchAsync(async (req: Request, res: Response) => {
  const entry = await papersService.deleteById(req.params.paperId);
  res.send(entry);
});

const parseOptionalJsonField = (
  value: unknown,
  fieldName: string,
): Record<string, any> | undefined => {
  if (value == null || value === "") {
    return undefined;
  }

  if (typeof value === "object") {
    return value as Record<string, any>;
  }

  try {
    return JSON.parse(value as string);
  } catch {
    throw new ApiError(httpStatus.BAD_REQUEST, `Invalid JSON in ${fieldName}`);
  }
};

const getUploadFiles = (
  files: Request["files"],
): {
  pictureFiles: Array<{ buffer: Buffer }>;
  pictureDeviceFile?: { buffer: Buffer };
} => {
  if (!files) {
    return { pictureFiles: [] };
  }

  if (Array.isArray(files)) {
    // Backwards compatible: previous multer setup returned a flat array with
    // all files under the "picture" field.
    return {
      pictureFiles: files as Array<{ buffer: Buffer }>,
    };
  }

  const filesMap = files as Record<string, Array<{ buffer: Buffer }>>;
  return {
    pictureFiles: filesMap.picture || [],
    pictureDeviceFile: filesMap.pictureDevice?.[0],
  };
};

export const uploadSingleImage = catchAsync(
  async (req: Request, res: Response) => {
    const attemptStartedAt = new Date();
    const pipelineTimings: Record<string, number> = {};
    const pipelineDiagnostics: Record<string, unknown> = {
      source: "papers-upload-single-image",
      requestStartedAt: attemptStartedAt.toISOString(),
      timings: pipelineTimings,
    };
    const controllerSetupStartedAt = Date.now();
    //  console.log('uploadSingleImage called', req.params);
    let paper = await papersService.getById(req.params.paperId);
    const device = await devicesService.getById(paper.deviceId);
    const { pictureDeviceFile } = getUploadFiles(req.files);
    if (pictureDeviceFile) {
      if (paper.kind !== "image" && paper.kind !== "printer") {
        throw new ApiError(
          httpStatus.BAD_REQUEST,
          "pictureDevice is only supported for image and printer papers.",
        );
      }
      await validatePictureDevice(pictureDeviceFile.buffer, device.kind);
    }
    const settings = parseOptionalJsonField(req.body.settings, "settings");

    if (settings) {
      const settingsMeta =
        settings.meta && typeof settings.meta === "object"
          ? settings.meta
          : settings;

      paper = await papersService.updateById(req.params.paperId, {
        meta: {
          ...paper.meta,
          ...settingsMeta,
        },
      });
    }

    const snapshotCurrentFrame = shouldSnapshotCurrentFrame(
      req.body.snapshotCurrentFrame,
    );
    const forceUpload = shouldForceUpload(req.body.forceUpload);
    pipelineTimings.controllerSetupMs = Date.now() - controllerSetupStartedAt;

    if (
      device.kind === "paperlesspaper-e2e-test-device" &&
      paper.kind !== "image" &&
      paper.kind !== "printer"
    ) {
      if (snapshotCurrentFrame) {
        await papersService.snapshotCurrentFrameImageIfSynced({
          device,
          paperId: paper.id,
        });
      }

      const iotUpload = await iotdeviceService.uploadSingleImage({
        buffer: e2eRenderPlaceholder,
        bufferOriginal: e2eRenderPlaceholder,
        id: paper.id,
        deviceName: device.deviceId,
        deviceId: device._id?.toString?.() || device.id?.toString?.(),
        forceUpload,
        trigger: "papers-api-e2e-placeholder",
        triggerMetadata: { paperKind: paper.kind },
      });

      if (!iotUpload) {
        throw new ApiError(
          httpStatus.BAD_GATEWAY,
          "Paper image was not generated.",
        );
      }

      if (iotUpload?.skippedUpload !== true) {
        await papersService.markCurrentFrameImageSyncPending({
          device,
          paperId: paper.id,
        });
      }
      await papersService.updateById(paper._id, { imageUpdatedAt: new Date() });
      res.send(iotUpload);
      return;
    }

    const shadowBody = {
      state: {
        reported: {
          lut: paper.meta?.lut || "default",
          clearScreen: true,
        },
      },
    };

    const shadowUpdateStartedAt = Date.now();
    const shadowNew = device.deviceId
      ? await iotDevicesService.shadowAlarmUpdate(
          device.deviceId,
          shadowBody,
          "settings",
        )
      : null;
    pipelineTimings.deviceShadowSettingsMs = Date.now() - shadowUpdateStartedAt;
    pipelineDiagnostics.deviceShadowSettings = {
      attempted: Boolean(device.deviceId),
      outcome:
        shadowNew === "error"
          ? "error"
          : device.deviceId
            ? "completed"
            : "not-run",
    };

    let iotUpload;
    let bufferEditable;
    if (paper.kind === "image" || paper.kind === "printer") {
      const { pictureFiles, pictureDeviceFile } = getUploadFiles(req.files);

      console.log("Received uploadSingleImage request for paper", {
        paperId: paper.id,
        deviceId: device.id,
        hasPictureFile: Boolean(pictureFiles[0]),
        hasPictureDeviceFile: Boolean(pictureDeviceFile),
        hasEditableData: Boolean(req.body.pictureEditable),
        hasSettings: Boolean(settings),
      });
      if (req.body.pictureEditable) {
        const editablePayload =
          typeof req.body.pictureEditable === "string"
            ? req.body.pictureEditable
            : JSON.stringify(req.body.pictureEditable);
        bufferEditable = Buffer.from(editablePayload, "utf8");
      }

      const uploadedBuffer = pictureFiles[0]?.buffer;
      const uploadedDeviceBuffer = pictureDeviceFile?.buffer;

      if (!uploadedBuffer && !uploadedDeviceBuffer) {
        throw new ApiError(httpStatus.BAD_REQUEST, "No image file uploaded");
      }

      let buffer = uploadedBuffer;
      let bufferOriginal = pictureFiles[1]?.buffer;

      if (uploadedDeviceBuffer) {
        // New API: if pictureDevice is provided, it is already device-ready and
        // should be uploaded as-is without resizing or dithering. If a regular
        // picture is also present, keep it as the original reference.
        buffer = uploadedDeviceBuffer;
        bufferOriginal = uploadedBuffer || uploadedDeviceBuffer;
      } else if (!bufferOriginal) {
        // Backwards compatible: if the frontend only sends one file, treat it as
        // the original source image, then resize it to the device resolution and
        // dither it server-side.
        const orientation = (paper.meta?.orientation ||
          device.meta?.orientation ||
          "portrait") as "portrait" | "landscape";

        const resized = await renderService.resizeImageToDeviceSize({
          buffer: uploadedBuffer,
          kind: device.kind,
          orientation,
        });

        bufferOriginal = resized.buffer;
        const dithered = await renderService.ditherImage({
          buffer: bufferOriginal,
          size: resized.size,
          palette: aitjcizeSpectra6Palette,
        });
        buffer = dithered.buffer;
      } else {
        // Backwards compatible: older editors send two "picture" files where the
        // first one is already device-ready and the second one is the original.
      }

      if (snapshotCurrentFrame) {
        await papersService.snapshotCurrentFrameImageIfSynced({
          device,
          paperId: paper.id,
        });
      }

      iotUpload = await iotdeviceService.uploadSingleImage({
        buffer,
        bufferOriginal,
        bufferEditable,
        id: paper.id,
        deviceName: device.deviceId,
        deviceId: device._id?.toString?.() || device.id?.toString?.(),
        forceUpload,
        trigger: "papers-api-manual-upload",
        triggerMetadata: { paperKind: paper.kind },
      });
      // Debug: save buffers to disk
      /* if (process.env.NODE_ENV === 'development') {
      const debugDir = path.join(process.cwd(), '../../debug');
      if (!fs.existsSync(debugDir)) {
        fs.mkdirSync(debugDir, { recursive: true });
      }
      fs.writeFileSync(path.join(debugDir, `${paper.id}_original.png`), req.files[1].buffer);
      fs.writeFileSync(path.join(debugDir, `${paper.id}_processed.png`), req.files[0].buffer);
      fs.writeFileSync(path.join(debugDir, `${paper.id}_editable.json`), bufferEditable);
    } */
    } else if (paper.kind === "slides") {
      const paperB = await papersService.getById(req.params.paperId);
      iotUpload = await papersService.updateNextSlide(
        paperB,
        device,
        "papers-api-slideshow",
      );
    } else if (paper.kind === "playlist") {
      const paperB = await papersService.getById(req.params.paperId);
      iotUpload = await papersService.updatePlaylist(
        paperB,
        device,
        "papers-api-playlist",
      );
    } else {
      iotUpload = await papersService.uploadSingleImageFromWebsite({
        paperId: paper._id,
        forceUpload,
        trigger: "papers-api-dynamic-integration",
        attemptStartedAt,
        pipeline: pipelineDiagnostics,
      });
    }

    if (!iotUpload) {
      throw new ApiError(
        httpStatus.BAD_GATEWAY,
        "Paper image was not generated.",
      );
    }

    if (iotUpload?.skippedUpload !== true) {
      await papersService.markCurrentFrameImageSyncPending({
        device,
        paperId: paper.id,
      });
    }

    // Update lastEdit on paper
    await papersService.updateById(paper._id, { imageUpdatedAt: new Date() });

    res.send(iotUpload);
  },
);

export const uploadSingleImageFromWebsite = catchAsync(
  async (req: Request, res: Response) => {
    const paper = await papersService.getById(req.params.paperId);
    const device = await devicesService.getById(paper.deviceId);

    const renderResult = await renderService.generateImageFromUrl({
      url: device.meta?.url,
      orientation: device.meta?.orientation,
      scroll: device.meta?.scroll,
      kind: device.kind,
    });

    if (!renderResult.buffer) {
      throw new ApiError(httpStatus.BAD_REQUEST, "Failed to render image");
    }

    const iotUpload = await iotdeviceService.uploadSingleImage({
      id: paper.id,
      buffer: renderResult.buffer,
      deviceName: device.deviceId,
      deviceId: device._id?.toString?.() || device.id?.toString?.(),
      trigger: "papers-api-device-website-render",
      triggerMetadata: { paperKind: paper.kind },
      render: renderResult.diagnostics,
    });

    res.send(iotUpload);
  },
);

export const createPluginRedirectToken = catchAsync(
  async (req: Request, res: Response) => {
    const paper = await papersService.getById(req.params.paperId);
    if (!paper) {
      throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
    }

    const owner = (req as any)?.user?.id || (req as any)?.user?._id;
    if (!owner) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Unauthorized");
    }

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const token = await createToken({
      name: "integrationRedirect",
      owner: String(owner),
      expiresAt,
      usedAt: null,
      meta: {
        paperId: String(req.params.paperId),
      },
    });

    res.send({
      tempToken: token.raw,
      expiresAt,
    });
  },
);

export const redeemPluginRedirectToken = catchAsync(
  async (req: Request, res: Response) => {
    const owner = (req as any)?.user?.id || (req as any)?.user?._id;
    if (!owner) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Unauthorized");
    }

    const tempToken = (req.body?.tempToken || req.body?.token) as
      | string
      | undefined;
    if (!tempToken) {
      throw new ApiError(httpStatus.BAD_REQUEST, "Missing tempToken");
    }

    // The model stores only the SHA-256 hash (see tokens.service.ts)
    const hashed = crypto.createHash("sha256").update(tempToken).digest("hex");

    const tokenDoc = await Token.findOne({
      name: "integrationRedirect",
      owner: String(owner),
      value: hashed,
      "meta.paperId": String(req.params.paperId),
    });

    if (!tokenDoc) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid token");
    }

    const now = new Date();
    if (tokenDoc.get("usedAt")) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Token already used");
    }
    const expiresAt = tokenDoc.get("expiresAt") as Date | undefined;
    if (expiresAt && now > expiresAt) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Token expired");
    }

    tokenDoc.set("usedAt", now);
    await tokenDoc.save();

    res.send({ ok: true });
  },
);

export const generateSignedFileUrl = catchAsync(
  async (req: Request, res: Response) => {
    const signedUrl = await papersService.generateSignedFileUrl(
      req.params.paperId,
      req.body.kind,
    );

    if (req.body.return === "json") {
      res.send(await fetchEditableImage(signedUrl));
    } else {
      res.send({ signedUrl });
    }
  },
);

export default {
  createEntry,
  getEntries,
  queryPapersByDevice,
  getEntry,
  updateEntry,
  deleteEntry,
  getCalendarByEntry,
  getCalendarPreview,
  generateSignedFileUrl,
  uploadSingleImage,
  uploadSingleImageFromWebsite,
  createPluginRedirectToken,
  redeemPluginRedirectToken,
};

export const previewLayout = catchAsync(async (req: Request, res: Response) => {
  // The route validates organization membership before resolving any content.
  res.setHeader("Cache-Control", "no-store");
  const payload = await papersService.resolveLayout({
    organization: req.query.organization,
    meta: req.body,
  });
  if (req.query.mode !== "render") {
    res.send(payload);
    return;
  }
  const rendered = await renderService.generateImageFromUrl({
    url: LAYOUT_RENDER_URL,
    kind: String(req.query.frameKind || "epd7"),
    orientation:
      req.query.orientation === "landscape" ? "landscape" : "portrait",
    paper: { kind: "layout" },
    data: payload,
  });
  if (!rendered.buffer || !rendered.regions)
    throw new ApiError(
      httpStatus.BAD_GATEWAY,
      "Layout could not be rendered. Check the selected contents and slot geometry."
    );
  const result = await renderService.ditherImage({
    buffer: rendered.buffer,
    size: rendered.size,
    regions: rendered.regions,
    epdOptimizeSettings: rendered.epdOptimizeSettings,
    rotate: false,
  });
  res.send({
    image: `data:image/png;base64,${result.buffer.toString("base64")}`,
    width: rendered.size.width,
    height: rendered.size.height,
  });
});
