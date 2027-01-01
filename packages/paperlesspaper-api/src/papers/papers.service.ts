import { LAYOUT_RENDER_URL, resolveLayoutPayload } from "./layout.service";
import { drawRandomSlide, type ShuffleState } from "./slideshowShuffle";
import { withDeadline, NETWORK_TIMEOUT_MS } from "../utils/withDeadline";
import { addAbortSignal, type Readable } from "node:stream";
import { normalizeTimestamp as getTimestamp } from "../utils/normalizeTimestamp";
import httpStatus from "http-status";
import Paper from "./papers.model";
import {
  ApiError,
  devicesService,
  getSignedFileUrl,
  resolvePossiblyRelativeUrl,
} from "@internetderdinge/api";
import {
  S3Client,
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import renderService from "../render/render.service";
import type { PuppeteerRenderDiagnostics } from "../render/render.service";
import type { EpdOptimizeMetaSettings } from "../render/epdOptimizeMeta";
import { applications, applicationsByKind } from "@paperlesspaper/helpers";
import googleCalendar from "./googleCalendar.service";
import { pluginRenderMeta } from "./pluginRenderMeta.js";
import qs from "qs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import rrule from "rrule";

import type { ObjectId } from "mongoose";
import type { QueryResult } from "./types"; // Assuming QueryResult is defined in a types file
import iotdeviceService, {
  ORIGINAL_IMAGE_JPEG_KIND,
  ORIGINAL_IMAGE_PNG_KIND,
  THUMBNAIL_IMAGE_JPEG_KIND,
} from "../iotdevice/iotdevice.service";

const { rrulestr } = rrule;

type WebsiteImageUploadResult = {
  similarityPercentage: number | null;
  uploadSingleImageResult: unknown;
  skippedUpload?: boolean;
};

const CURRENT_FRAME_PENDING_META_KEY = "currentFrameImageSyncPending";

const mergeUrlWithQueryParams = (
  baseUrl?: string | null,
  params?: Record<string, unknown>,
) => {
  if (!baseUrl) return null;

  const [urlWithoutHash, hash = ""] = baseUrl.split("#", 2);
  const [pathname, existingQuery = ""] = urlWithoutHash.split("?", 2);

  const mergedQuery = qs.stringify(
    {
      ...qs.parse(existingQuery, { ignoreQueryPrefix: true }),
      ...(params || {}),
    },
    { addQueryPrefix: true },
  );

  return `${pathname}${mergedQuery}${hash ? `#${hash}` : ""}`;
};

const syncDevicePaperRelation = async ({
  deviceId,
  paperId,
}: {
  deviceId?: string | ObjectId;
  paperId: ObjectId;
}): Promise<void> => {
  const deviceIdString = deviceId?.toString();
  if (!deviceIdString) return;

  const device = await devicesService.getById(deviceIdString);
  if (!device) {
    throw new ApiError(httpStatus.NOT_FOUND, "Device not found");
  }

  const currentPaperId = device.paper ? device.paper.toString() : undefined;
  if (currentPaperId !== paperId.toString()) {
    const deviceStatus = await devicesService.populateDeviceStatus(device);
    await snapshotCurrentFrameImageIfSynced({
      device,
      paperId: currentPaperId,
      deviceStatus,
    });
    device.paper = paperId as any;
    markCurrentFrameImageSyncPendingOnDevice({
      device,
      paperId,
      deviceStatus,
    });
    await device.save();
  }
};

const extractSelectedPaperIds = (
  meta: Record<string, any> | undefined,
): string[] => {
  if (
    !meta ||
    typeof meta !== "object" ||
    !meta.selectedPapers ||
    typeof meta.selectedPapers !== "object"
  ) {
    return [];
  }

  return Object.entries(meta.selectedPapers)
    .filter(([, isSelected]) => Boolean(isSelected))
    .map(([paperId]) => paperId);
};

const sanitizeSelectedPapers = async ({
  meta,
  organizationId,
  deviceId,
}: {
  meta?: Record<string, any>;
  organizationId?: string | ObjectId;
  deviceId?: string | ObjectId;
}): Promise<Record<string, any> | undefined> => {
  if (!meta || typeof meta !== "object") {
    return meta;
  }

  const selectedPaperIds = extractSelectedPaperIds(meta);
  if (!selectedPaperIds.length) {
    return meta;
  }

  const selectedPapers = await Paper.find({ _id: { $in: selectedPaperIds } })
    .select("_id organization deviceId")
    .lean();

  const organizationIdString = organizationId?.toString();
  const deviceIdString = deviceId?.toString();

  const allowedIds = new Set(
    selectedPapers
      .filter((selectedPaper: any) => {
        const sameOrganization =
          organizationIdString &&
          selectedPaper.organization?.toString() === organizationIdString;
        const sameDevice =
          deviceIdString &&
          selectedPaper.deviceId?.toString() === deviceIdString;
        return sameOrganization || sameDevice;
      })
      .map((paper: any) => paper._id.toString()),
  );

  const sanitizedSelected = Object.fromEntries(
    Object.entries(meta.selectedPapers || {}).filter(
      ([id, isSelected]) => Boolean(isSelected) && allowedIds.has(id),
    ),
  );

  return { ...meta, selectedPapers: sanitizedSelected };
};

const resolveDefaultPrinterImagePath = (): string => {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  const candidates = [
    // Source execution (common in this repo: node runs .ts files directly)
    path.join(__dirname, "paperlessprinter.png"),
    // If process cwd is packages/api
    path.resolve(process.cwd(), "paperlesspaper/papers/paperlessprinter.png"),
    // If compiled output is used
    path.resolve(
      process.cwd(),
      "dist/paperlesspaper/papers/paperlessprinter.png",
    ),
  ];

  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(
      `Default printer image not found. Looked in: ${candidates.join(", ")}`,
    );
  }

  return found;
};

const uploadDefaultPrinterImageIfNeeded = async (paper: any): Promise<void> => {
  if (!paper || paper.kind !== "printer") return;
  if (!paper.deviceId) return;

  const device = await devicesService.getById(paper.deviceId.toString());
  if (!device) return;

  const defaultImagePath = resolveDefaultPrinterImagePath();
  const uploadedBuffer = fs.readFileSync(defaultImagePath);

  const orientation = (paper.meta?.orientation ||
    device.meta?.orientation ||
    "portrait") as "portrait" | "landscape";

  const resized = await renderService.resizeImageToDeviceSize({
    buffer: uploadedBuffer,
    kind: device.kind,
    orientation,
  });

  const dithered = await renderService.ditherImage({
    buffer: resized.buffer,
    size: resized.size,
  });

  await snapshotCurrentFrameImageIfSynced({
    device,
    paperId: paper.id,
  });

  const uploadResult = await iotdeviceService.uploadSingleImage({
    buffer: dithered.buffer,
    bufferOriginal: resized.buffer,
    id: paper.id,
    deviceName: device.deviceId,
    deviceId: device._id?.toString?.() || device.id?.toString?.(),
    trigger: "default-printer-image",
    triggerMetadata: { paperKind: paper.kind },
  });
  if (uploadResult?.skippedUpload !== true) {
    await markCurrentFrameImageSyncPending({
      device,
      paperId: paper.id,
    });
  }

  paper.imageUpdatedAt = new Date();
  await paper.save();
};

/**
 * Create a paper
 * @param {Object} body
 * @returns {Promise<Paper>}
 */
const createPaper = async (body: Record<string, any>): Promise<Paper> => {
  // Always derive organization from device to prevent cross-org inconsistencies.
  if (body.deviceId) {
    const device = await devicesService.getById(body.deviceId);
    if (device && device.organization) {
      body.organization = device.organization;
    }
  }

  const sanitizedMeta = await sanitizeSelectedPapers({
    meta: body.meta,
    organizationId: body.organization,
    deviceId: body.deviceId,
  });

  const result = await Paper.create({
    ...body,
    meta: sanitizedMeta,
    shuffleByDevice: undefined,
  });
  await syncDevicePaperRelation({
    deviceId: result.deviceId,
    paperId: result._id,
  });

  // For printer papers, ensure there's an initial image present.
  try {
    await uploadDefaultPrinterImageIfNeeded(result);
  } catch (error) {
    console.error("Failed to upload default printer image:", error);
  }

  return result;
};

/**
 * Query for papers
 * @param {Object} filter - Mongo filter
 * @param {Object} options - Query options
 * @param {string} [options.sortBy] - Sort option in the format: sortField:(desc|asc)
 * @param {number} [options.limit] - Maximum number of results per page (default = 10)
 * @param {number} [options.page] - Current page (default = 1)
 * @returns {Promise<QueryResult>}
 */
const queryPapersByDevice = async (
  filter: Record<string, any>,
  options: Record<string, any>,
): Promise<QueryResult> => {
  const results = await Paper.paginate(filter, options);
  // Double check to ensure results only contain papers from the specified device or the organization
  if (filter.deviceId) {
    results.results = results.results.filter(
      (paper) => paper.deviceId.toString() === filter.deviceId,
    );
  } else if (filter.organization) {
    results.results = results.results.filter((paper) => {
      return paper.organization?.toString() === filter.organization;
    });
  }
  if (!filter.deviceId && !filter.organization) {
    results.results = [];
  }
  return results;
};

/**
 * Get paper by id
 * @param {ObjectId} id
 * @returns {Promise<Paper>}
 */
const getById = async (id: ObjectId): Promise<Paper | null> => {
  return Paper.findById(id);
};

const getByIds = async (ids: Array<string | ObjectId>): Promise<Paper[]> => {
  const uniqueIds = Array.from(
    new Set(ids.map((id) => id?.toString()).filter(Boolean)),
  );

  if (!uniqueIds.length) {
    return [];
  }

  return Paper.find({ _id: { $in: uniqueIds } });
};

/**
 * Get paper by email
 * @param {string} email
 * @returns {Promise<Paper>}
 */
const getPaperByEmail = async (email: string): Promise<Paper | null> => {
  return Paper.findOne({ email });
};

/**
 * Update paper by id
 * @param {ObjectId} paperId
 * @param {Object} updateBody
 * @returns {Promise<Paper>}
 */
const updateById = async (
  paperId: ObjectId,
  updateBody: Record<string, any>,
): Promise<Paper> => {
  const paper = await getById(paperId);
  // Remove client-controlled organization; organization is derived from device.
  delete updateBody.organization;
  delete updateBody.shuffleByDevice;

  if (!paper) {
    throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
  }

  const targetDeviceId = updateBody.deviceId ?? paper.deviceId;

  // Keep organization consistent with the target device.
  if (targetDeviceId) {
    const targetDevice = await devicesService.getById(
      targetDeviceId.toString(),
    );
    if (!targetDevice) {
      throw new ApiError(httpStatus.NOT_FOUND, "Device not found");
    }
    if (targetDevice.organization) {
      updateBody.organization = targetDevice.organization;
    }
  }

  const targetMeta = await sanitizeSelectedPapers({
    meta: updateBody.meta ?? paper.meta,
    organizationId: updateBody.organization ?? paper.organization,
    deviceId: targetDeviceId,
  });

  updateBody.meta = targetMeta;
  if (
    paper.shuffleByDevice &&
    (targetMeta?.order !== "random" || (updateBody.kind ?? paper.kind) !== "slides")
  ) {
    paper.shuffleByDevice = undefined;
  }

  updateBody.updatedAt = Date.now();
  Object.assign(paper, updateBody);
  await paper.save();
  await syncDevicePaperRelation({
    deviceId: paper.deviceId,
    paperId: paper._id,
  });
  return paper;
};

const deleteById = async (paperId: ObjectId): Promise<Paper> => {
  const paper = await getById(paperId);
  if (!paper) {
    throw new ApiError(httpStatus.NOT_FOUND, "Paper not found");
  }

  const selectionPath = `meta.selectedPapers.${paper._id}`;
  await Paper.updateMany(
    { kind: "slides", [selectionPath]: { $exists: true } },
    { $unset: { [selectionPath]: "" } },
  );
  await paper.deleteOne();
  return paper;
};

const resolveLayout = async (paper: any, displayAt?: Date) =>
  resolveLayoutPayload(paper, {
    loadPaper: (id, organization) =>
      Paper.findOne({ _id: id, organization }).exec(),
    imageUrl: (id) => generateSignedFileUrl(id, "original.png"),
    resolveIntegration: async (source) => {
      const meta = source.meta || {};
      if (source.kind === "plugin") {
        const configUrl =
          meta.pluginConfigUrl ||
          meta.pluginManifest?.configUrl ||
          meta.pluginManifest?.url;
        const renderPage =
          meta.pluginRenderPage || meta.pluginManifest?.renderPage;
        if (!renderPage) throw new Error("Integration has no render page");
        const { getIntegrationRenderContent } = await import(
          "../integrationPush/content.js"
        );
        return {
          url: mergeUrlWithQueryParams(
            resolvePossiblyRelativeUrl(renderPage, configUrl),
            meta.pluginSettings || {},
          ),
          payload: {
            settings: meta.pluginSettings || {},
            meta: pluginRenderMeta(meta, displayAt),
            nativeSettings: {
              color: meta.color,
              orientation: meta.orientation,
            },
            calendarData: googleCalendar.paperRequiresGoogleCalendar(source)
              ? await googleCalendar.getCalendarEvents(source, {
                  failOnError: true,
                  displayAt,
                })
              : undefined,
            integrationContent: await getIntegrationRenderContent(source),
            paper: {
              id: String(source._id),
              kind: source.kind,
              organization: String(source.organization),
            },
          },
        };
      }
      const application = applicationsByKind(source.kind);
      const keys = Object.keys(application?.settings || {});
      const settings = Object.fromEntries(
        Object.entries(meta).filter(([key]) => keys.includes(key))
      );
      const url = mergeUrlWithQueryParams(
        meta.url || application?.url,
        settings
      );
      if (!url) throw new Error("This content cannot be embedded");
      const calendarData =
        source.kind === "google-calendar"
          ? await googleCalendar.getCalendarEvents(source, {
              failOnError: true,
              displayAt,
            })
          : undefined;
      return {
        url,
        payload: {
          kind: source.kind,
          meta: { ...settings, calendarData, ...(displayAt ? { displayAt: displayAt.toISOString() } : {}) },
          calendarData,
        },
      };
    },
  });

const uploadSingleImageFromWebsite = async ({
  paperId,
  parentPaperId,
  device,
  forceUpload = false,
  trigger = "website-render",
  displayAt,
  attemptStartedAt,
  pipeline,
  beforeUpload,
}: {
  paperId: string;
  parentPaperId?: string;
  device?: any;
  forceUpload?: boolean;
  trigger?: string;
  displayAt?: Date;
  attemptStartedAt?: Date;
  pipeline?: Record<string, unknown>;
  beforeUpload?: (verifyRemoteOwner?: boolean) => Promise<void>;
}): Promise<WebsiteImageUploadResult> => {
  const pipelineStartedAt = attemptStartedAt || new Date();
  const pipelineDiagnostics = pipeline || {};
  const pipelineTimings =
    (pipelineDiagnostics.timings as Record<string, number> | undefined) || {};
  pipelineDiagnostics.timings = pipelineTimings;
  const currentPaperId = parentPaperId || paperId;
  if (currentPaperId == "696eafb78a9e139345ed8adc")
    console.log(
      "uploadSingleImageFromWebsite",
      paperId,
      currentPaperId,
      parentPaperId,
      device?.deviceId,
    );
  const paperLookupStartedAt = Date.now();
  const paper = await getById(paperId);
  // TODO: use device device settings instead
  const deviceFromPaper = await devicesService.getById(paper.deviceId);
  pipelineTimings.paperAndDeviceLookupMs = Date.now() - paperLookupStartedAt;

  if (currentPaperId == "696eafb78a9e139345ed8adc")
    console.log("Paper kind:", paper, deviceFromPaper);
  device = device || deviceFromPaper;

  if (paper.kind === "plugin" || paper.kind === "layout") {
    const integrationPreparationStartedAt = Date.now();
    const renderPage =
      (paper.kind === "layout" ? LAYOUT_RENDER_URL : undefined) ||
      paper.meta?.pluginRenderPage || paper.meta?.pluginManifest?.renderPage;
    if (!renderPage) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        "Plugin paper is missing a render page.",
      );
    }
    const pluginConfigUrl =
      paper.meta?.pluginConfigUrl ||
      paper.meta?.pluginManifest?.configUrl ||
      paper.meta?.pluginManifest?.url ||
      paper.meta?.url;

    const renderPageResolved = resolvePossiblyRelativeUrl(
      renderPage,
      pluginConfigUrl,
    );
    const renderUrl = mergeUrlWithQueryParams(
      renderPageResolved,
      (paper.kind === "layout" ? {} : paper.meta?.pluginSettings) || {},
    );
    const calendarData = googleCalendar.paperRequiresGoogleCalendar(paper)
      ? await googleCalendar.getCalendarEvents(paper, { failOnError: true, displayAt })
      : undefined;
    pipelineTimings.integrationPreparationMs =
      Date.now() - integrationPreparationStartedAt;

    const { getIntegrationRenderContent } = await import(
      "../integrationPush/content.js"
    );
    const integrationContent = await getIntegrationRenderContent(paper);
    const payload = {
      ...(paper.kind === "layout" ? await resolveLayout(paper, displayAt) : {}),
      integrationContent,
      calendarData,
      meta: pluginRenderMeta(paper.meta, displayAt),
      settings: paper.meta?.pluginSettings || {},
      nativeSettings: {
        color:
          paper.meta?.color || paper.meta?.pluginManifest?.nativeSettings?.color,
        orientation: paper.meta?.orientation,
        quality: paper.meta?.quality,
        lut: paper.meta?.lut,
      },
      paper: {
        id: paper._id?.toString?.() || paper.id,
        kind: paper.kind,
        organization: paper.organization?.toString?.() || paper.organization,
      },
      device: {
        kind: device?.kind,
        deviceId: device?.deviceId,
      },
    };

    let originalBuffer: Buffer | null = null;
    let renderDiagnostics: PuppeteerRenderDiagnostics | undefined;
    let epdOptimizeSettings: EpdOptimizeMetaSettings | undefined;
    let regions: import("../render/renderRegions").RenderRegion[] | undefined;
    let size: {
      width: number;
      height: number;
      name?: string;
      frameKind?: string;
    } | null = null;
    const renderStartedAt = Date.now();
    try {
      const renderResult = await renderService.generateImageFromUrl({
        url: renderUrl || renderPageResolved,
        orientation: paper.meta?.orientation,
        scroll: paper.kind === "layout" ? undefined : paper.meta?.scroll,
        css: paper.kind === "layout" ? undefined : paper.meta?.css,
        paper: { kind: paper.kind },
        data: payload,
        kind: device?.kind,
        timezone: paper.meta?.pluginManifest?.timezone,
      });
      if (
        integrationContent &&
        renderResult.diagnostics?.pageState?.status === "error"
      ) {
        throw new Error(
          "Integration content could not be rendered; shorten the text or resend the photo",
        );
      }
      originalBuffer = renderResult.buffer;
      size = renderResult.size;
      renderDiagnostics = renderResult.diagnostics;
      epdOptimizeSettings = renderResult.epdOptimizeSettings;
      regions = renderResult.regions;
      pipelineTimings.renderMs = Date.now() - renderStartedAt;
    } catch (error) {
      throw new ApiError(
        httpStatus.BAD_GATEWAY,
        `Could not render plugin paper image: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (!originalBuffer || !size) {
      throw new ApiError(
        httpStatus.BAD_GATEWAY,
        "Could not render plugin paper image.",
      );
    }

    const ditherStartedAt = Date.now();
    const { buffer: ditheredBuffer } = await renderService.ditherImage({
      buffer: originalBuffer,
      regions,
      epdOptimizeSettings,
      size,
    });
    pipelineTimings.ditherMs = Date.now() - ditherStartedAt;

    // Paper-level similarity is intentionally disabled. uploadSingleImage
    // compares the final dithered frame against the device-specific S3 image.
    // const similarityResult = forceUpload
    //   ? { skipUpload: false, similarityPercentage: null }
    //   : await iotdeviceService.evaluateSimilarityBeforeUpload(
    //       currentPaperId,
    //       originalBuffer,
    //     );
    let uploadSingleImageResult = null;
    const snapshotStartedAt = Date.now();
    await snapshotCurrentFrameImageIfSynced({
      device,
      paperId: currentPaperId,
      beforeUpload,
    });
    pipelineTimings.currentFrameSnapshotMs = Date.now() - snapshotStartedAt;
    pipelineTimings.preUploadMs = Date.now() - pipelineStartedAt.getTime();

    uploadSingleImageResult = await iotdeviceService.uploadSingleImage({
      buffer: ditheredBuffer,
      bufferOriginal: originalBuffer,
      id: currentPaperId,
      deviceName: device.deviceId,
      beforeUpload,
      deviceId: device._id?.toString?.() || device.id?.toString?.(),
      forceUpload,
      trigger,
      triggerMetadata: {
        paperKind: paper.kind,
        sourcePaperId: paperId.toString(),
        integrationRevision: integrationContent?.revision,
        parentPaperId: parentPaperId?.toString(),
      },
      attemptStartedAt: pipelineStartedAt,
      pipeline: pipelineDiagnostics,
      render: renderDiagnostics,
    });

    if (!uploadSingleImageResult || uploadSingleImageResult.uploadFailed) {
      throw new ApiError(
        httpStatus.BAD_GATEWAY,
        "Could not upload plugin paper image.",
      );
    }
    if (!uploadSingleImageResult.skippedUpload) {
      await markCurrentFrameImageSyncPending({
        device,
        paperId: currentPaperId,
        beforeUpload,
      });
    }

    const similarityPercentage = forceUpload
      ? null
      : (uploadSingleImageResult?.similarityPercentage ?? 0);

    return {
      similarityPercentage,
      uploadSingleImageResult,
      skippedUpload: Boolean(uploadSingleImageResult?.skippedUpload),
    };
  }

  const integrationPreparationStartedAt = Date.now();
  const applicationSettings = applicationsByKind(paper.kind);

  let data = {};

  if (paper.kind === "google-calendar") {
    const calendarEvents = await googleCalendar.getCalendarEvents(paper, { displayAt });
    data = calendarEvents.events;
  }

  const keysToKeep = applicationSettings.settings
    ? Object.keys(applicationSettings.settings)
    : [];
  const selectedMeta = Object.fromEntries(
    Object.entries(paper.meta).filter(([key]) => keysToKeep.includes(key)),
  );
  pipelineTimings.integrationPreparationMs =
    Date.now() - integrationPreparationStartedAt;

  let originalBuffer: Buffer | null = null;
  let renderDiagnostics: PuppeteerRenderDiagnostics | undefined;
  let epdOptimizeSettings: EpdOptimizeMetaSettings | undefined;
  let size: {
    width: number;
    height: number;
    name?: string;
    frameKind?: string;
  } | null = null;
  const renderStartedAt = Date.now();
  try {
    if (currentPaperId == "696eafb78a9e139345ed8adc")
      console.log(
        "Rendering page for paper:",
        paperId,
        "with meta:",
        selectedMeta,
      );
    const renderUrl =
      mergeUrlWithQueryParams(
        paper.meta?.url || applicationSettings.url,
        selectedMeta,
      ) ||
      paper.meta?.url ||
      applicationSettings.url;

    const renderResult = await renderService.generateImageFromUrl({
      url: renderUrl,
      orientation: paper.meta?.orientation,
      scroll: paper.meta?.scroll,
      css: paper.meta?.css,
      data,
      paper: paper.kind === "google-calendar" || (paper.kind === "weather" && displayAt)
        ? { kind: paper.kind, meta: { ...selectedMeta, ...(displayAt ? { displayAt: displayAt.toISOString() } : {}) } }
        : paper,
      kind: device?.kind,
      timezone: paper.meta?.timezone,
    });
    originalBuffer = renderResult.buffer;
    size = renderResult.size;
    renderDiagnostics = renderResult.diagnostics;
    epdOptimizeSettings = renderResult.epdOptimizeSettings;
    pipelineTimings.renderMs = Date.now() - renderStartedAt;
  } catch (error) {
    throw new ApiError(
      httpStatus.BAD_GATEWAY,
      `Could not render paper image: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!originalBuffer || !size) {
    throw new ApiError(httpStatus.BAD_GATEWAY, "Could not render paper image.");
  }

  // console.log('uploadSingleImageFromWebsite', paper, paperId, parentPaperId, currentPaperId);

  const ditherStartedAt = Date.now();
  const { buffer: ditheredBuffer } = await renderService.ditherImage({
    buffer: originalBuffer,
    epdOptimizeSettings,
    size,
  });
  pipelineTimings.ditherMs = Date.now() - ditherStartedAt;

  // Paper-level similarity is intentionally disabled. uploadSingleImage
  // compares the final dithered frame against the device-specific S3 image.
  // const similarityResult = forceUpload
  //   ? { skipUpload: false, similarityPercentage: null }
  //   : await iotdeviceService.evaluateSimilarityBeforeUpload(
  //       currentPaperId,
  //       originalBuffer,
  //     );
  let uploadSingleImageResult = null;
  const snapshotStartedAt = Date.now();
  await snapshotCurrentFrameImageIfSynced({
    device,
    paperId: currentPaperId,
    beforeUpload,
  });
  pipelineTimings.currentFrameSnapshotMs = Date.now() - snapshotStartedAt;
  pipelineTimings.preUploadMs = Date.now() - pipelineStartedAt.getTime();

  uploadSingleImageResult = await iotdeviceService.uploadSingleImage({
    buffer: ditheredBuffer,
    bufferOriginal: originalBuffer,
    id: currentPaperId,
    deviceName: device.deviceId,
    beforeUpload,
    deviceId: device._id?.toString?.() || device.id?.toString?.(),
    forceUpload,
    trigger,
    triggerMetadata: {
      paperKind: paper.kind,
      sourcePaperId: paperId.toString(),
      parentPaperId: parentPaperId?.toString(),
    },
    attemptStartedAt: pipelineStartedAt,
    pipeline: pipelineDiagnostics,
    render: renderDiagnostics,
  });

  if (!uploadSingleImageResult || uploadSingleImageResult.uploadFailed) {
    throw new ApiError(httpStatus.BAD_GATEWAY, "Could not upload paper image.");
  }
  if (!uploadSingleImageResult.skippedUpload) {
    await markCurrentFrameImageSyncPending({
      device,
      paperId: currentPaperId,
      beforeUpload,
    });
  }

  const similarityPercentage = forceUpload
    ? null
    : (uploadSingleImageResult?.similarityPercentage ?? 0);
  if (currentPaperId == "696eafb78a9e139345ed8adc")
    console.log("similarityPercentage", similarityPercentage);

  return {
    similarityPercentage,
    uploadSingleImageResult,
    skippedUpload: Boolean(uploadSingleImageResult?.skippedUpload),
  };
};

const s3 = new S3Client({
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 10_000, socketTimeout: NETWORK_TIMEOUT_MS, requestTimeout: NETWORK_TIMEOUT_MS, throwOnRequestTimeout: true },
  region: "eu-central-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

const isMissingS3ObjectError = (error: any): boolean => {
  return (
    error?.name === "NoSuchKey" ||
    error?.name === "NotFound" ||
    error?.Code === "NoSuchKey" ||
    error?.$metadata?.httpStatusCode === 404
  );
};

const objectExists = async (key: string): Promise<boolean> => {
  const headCommand = new HeadObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME!,
    Key: key,
  });

  try {
    await withDeadline((abortSignal) => s3.send(headCommand, { abortSignal }), "S3 image existence check");
    return true;
  } catch (error) {
    if (isMissingS3ObjectError(error)) {
      return false;
    }

    throw error;
  }
};

const getSignedFileKindCandidates = (kind: string): string[] => {
  if (kind === ORIGINAL_IMAGE_PNG_KIND) {
    return [ORIGINAL_IMAGE_PNG_KIND, ORIGINAL_IMAGE_JPEG_KIND];
  }

  if (kind === ORIGINAL_IMAGE_JPEG_KIND) {
    return [ORIGINAL_IMAGE_JPEG_KIND, ORIGINAL_IMAGE_PNG_KIND];
  }

  if (kind === THUMBNAIL_IMAGE_JPEG_KIND) {
    return [
      THUMBNAIL_IMAGE_JPEG_KIND,
      ORIGINAL_IMAGE_JPEG_KIND,
      ORIGINAL_IMAGE_PNG_KIND,
    ];
  }

  return [kind];
};

const resolveSignedFileKind = async (
  id: string,
  kind: string,
): Promise<string> => {
  const candidates = getSignedFileKindCandidates(kind);
  if (candidates.length === 1) return kind;

  for (const candidate of candidates) {
    if (await objectExists(`ePaperImages/${id}${candidate}`)) {
      return candidate;
    }
  }

  return candidates[candidates.length - 1];
};

const generateSignedFileUrl = async (
  id: string,
  kind = ".png",
): Promise<string> => {
  const resolvedKind = await resolveSignedFileKind(id, kind);
  const fileName = `ePaperImages/${id}${resolvedKind}`;
  const url = await getSignedFileUrl({ fileName });
  return url;
};

const copyObject = async (
  sourceKey: string,
  destinationKey: string,
): Promise<string> => {
  const copyCommand = new CopyObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME!,
    CopySource: `${process.env.AWS_S3_BUCKET_NAME}/${sourceKey}`,
    Key: destinationKey,
  });

  try {
    await withDeadline((abortSignal) => s3.send(copyCommand, { abortSignal }), "S3 image snapshot copy");
    // console.log(`File copied from ${sourceKey} to ${destinationKey}`);
  } catch (error) {
    if (!isMissingS3ObjectError(error)) {
      console.error("Error copying file:", error);
    }
    throw error;
  }

  return destinationKey;
};

const copyObjectIfExists = async (
  sourceKey: string,
  destinationKey: string,
): Promise<boolean> => {
  try {
    await copyObject(sourceKey, destinationKey);
    return true;
  } catch (error) {
    if (isMissingS3ObjectError(error)) {
      console.warn("Current frame snapshot source image is missing", {
        sourceKey,
        destinationKey,
      });
      return false;
    }

    throw error;
  }
};



const getNextDeviceSyncTimestamp = (deviceStatus?: any): number | null => {
  return getTimestamp(deviceStatus?.nextDeviceSync);
};

const markCurrentFrameImageSyncPendingOnDevice = ({
  device,
  paperId,
  deviceStatus,
}: {
  device?: any;
  paperId?: string | ObjectId | null;
  deviceStatus?: any;
}): boolean => {
  const paperIdString = paperId?.toString?.();
  if (!device || !paperIdString) return false;

  const nextDeviceSyncTimestamp = getNextDeviceSyncTimestamp(deviceStatus);
  const nextDeviceSync =
    nextDeviceSyncTimestamp && nextDeviceSyncTimestamp > Date.now()
      ? new Date(nextDeviceSyncTimestamp).toISOString()
      : null;

  const pending = {
    paperId: paperIdString,
    queuedAt: new Date().toISOString(),
    nextDeviceSync,
  };
  const path = `meta.${CURRENT_FRAME_PENDING_META_KEY}`;
  if (typeof device.set === "function") {
    const metaWasDirty = device.isDirectModified?.("meta");
    device.set(path, pending);
    if (!metaWasDirty) device.unmarkModified?.("meta");
  } else {
    device.meta = {
      ...(device.meta || {}),
      [CURRENT_FRAME_PENDING_META_KEY]: pending,
    };
  }
  // Save only this field, not a stale snapshot of settings or cronjob leases.
  device.markModified?.(path);

  return true;
};

const markCurrentFrameImageSyncPending = async ({
  device,
  paperId,
  beforeUpload,
}: {
  device?: any;
  paperId?: string | ObjectId | null;
  beforeUpload?: () => Promise<void>;
}): Promise<boolean> => {
  const paperIdString = paperId?.toString?.();
  const devicePaperId = device?.paper?.toString?.();
  if (!device || !paperIdString || devicePaperId !== paperIdString) {
    return false;
  }

  const deviceStatus = await devicesService.populateDeviceStatus(device);
  // Check after the status lookup, only when this helper will actually write.
  await beforeUpload?.();
  markCurrentFrameImageSyncPendingOnDevice({
    device,
    paperId: paperIdString,
    deviceStatus,
  });
  await device.save();

  return true;
};

const snapshotCurrentFrameImageIfSynced = async ({
  device,
  paperId,
  deviceStatus,
  beforeUpload,
}: {
  device?: any;
  paperId?: string | ObjectId | null;
  deviceStatus?: any;
  beforeUpload?: () => Promise<void>;
}): Promise<boolean> => {
  const deviceId = device?._id?.toString?.() || device?.id?.toString?.();
  const paperIdString = paperId?.toString?.();

  if (!deviceId || !paperIdString) return false;

  const snapshotFailed = (error: unknown): false => {
    console.warn("Failed to snapshot current frame image", {
      deviceId,
      paperId: paperIdString,
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  };
  let resolvedDeviceStatus;
  try {
    resolvedDeviceStatus =
      deviceStatus ?? (await devicesService.populateDeviceStatus(device));
  } catch (error) {
    return snapshotFailed(error);
  }
  if (resolvedDeviceStatus?.pictureSynced !== true) return false;

  // Guard failures must abort the upload; optional snapshot I/O failures need not.
  // Keep validation outside the best-effort copy error handler.
  await beforeUpload?.();
  try {
    const sourceBaseKey = `ePaperImages/${paperIdString}`;
    const destinationBaseKey = `ePaperImages/${deviceId}+current-frame`;

    const [copiedDeviceImage, copiedOriginalJpeg, copiedOriginalPng] =
      await Promise.all([
        copyObjectIfExists(`${sourceBaseKey}.png`, `${destinationBaseKey}.png`),
        copyObjectIfExists(
          `${sourceBaseKey}${ORIGINAL_IMAGE_JPEG_KIND}`,
          `${destinationBaseKey}-${ORIGINAL_IMAGE_JPEG_KIND}`,
        ),
        copyObjectIfExists(
          `${sourceBaseKey}${ORIGINAL_IMAGE_PNG_KIND}`,
          `${destinationBaseKey}-${ORIGINAL_IMAGE_PNG_KIND}`,
        ),
        copyObjectIfExists(
          `${sourceBaseKey}${THUMBNAIL_IMAGE_JPEG_KIND}`,
          `${destinationBaseKey}-${THUMBNAIL_IMAGE_JPEG_KIND}`,
        ),
      ]);

    return copiedDeviceImage || copiedOriginalJpeg || copiedOriginalPng;
  } catch (error) {
    return snapshotFailed(error);
  }
};

const streamToBuffer = async (
  stream: NodeJS.ReadableStream,
): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

const getObjectBufferIfExists = async (key: string): Promise<Buffer | null> => {
  const getCommand = new GetObjectCommand({
    Bucket: process.env.AWS_S3_BUCKET_NAME!,
    Key: key,
  });

  try {
    return await withDeadline(async (abortSignal) => {
      const response = await s3.send(getCommand, { abortSignal });
      const body = addAbortSignal(abortSignal, response.Body as Readable);
      return streamToBuffer(body);
    }, "S3 slide image download");
  } catch (error) {
    if (isMissingS3ObjectError(error)) {
      return null;
    }

    console.error("Error getting object from S3:", error);
    throw error;
  }
};

const getObjectBufferWithFallback = async (keys: string[]): Promise<Buffer> => {
  for (const key of keys) {
    const buffer = await getObjectBufferIfExists(key);
    if (buffer) return buffer;
  }

  throw new Error(`No S3 object found for any key: ${keys.join(", ")}`);
};

type PlaylistEntry = {
  id?: string;
  paperId?: string;
  startsAt?: string;
  durationMinutes?: number;
  rrule?: string;
};

type ActivePlaylistEntry = {
  entry: PlaylistEntry;
  occurrence: Date;
  index: number;
};

const getPlaylistOccurrence = (
  entry: PlaylistEntry,
  now: Date,
): Date | null => {
  const startsAt = entry.startsAt ? new Date(entry.startsAt) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime())) return null;

  if (entry.rrule) {
    try {
      const rule = rrulestr(entry.rrule);
      return rule.before(now, true);
    } catch (error) {
      console.warn("Invalid playlist rrule", {
        rrule: entry.rrule,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  }

  return startsAt.getTime() <= now.getTime() ? startsAt : null;
};

const getActivePlaylistEntries = (
  entries: PlaylistEntry[],
  now = new Date(),
): ActivePlaylistEntry[] => {
  return entries
    .map((entry, index) => ({
      entry,
      index,
      occurrence: getPlaylistOccurrence(entry, now),
    }))
    .filter((candidate): candidate is ActivePlaylistEntry =>
      Boolean(candidate.entry.paperId && candidate.occurrence),
    )
    .sort((a, b) => {
      const timeDifference = b.occurrence.getTime() - a.occurrence.getTime();
      return timeDifference || b.index - a.index;
    });
};

const uploadSingleImageFromAny = async (
  paper: any,
  parentPaper: any,
  device: any,
  trigger = "paper-selection",
  beforeUpload?: (verifyRemoteOwner?: boolean) => Promise<void>,
  displayAt?: Date,
): Promise<unknown> => {
  // console.log('uploadSingleImageFromAny', paper._id, parentPaper._id, device.deviceId);
  if (paper.kind === "image") {
    const sourceBaseKey = "ePaperImages/" + paper._id;
    const sourceKey = `${sourceBaseKey}.png`;

    const storedOriginal = await getObjectBufferWithFallback([
      `${sourceBaseKey}${ORIGINAL_IMAGE_PNG_KIND}`,
      `${sourceBaseKey}${ORIGINAL_IMAGE_JPEG_KIND}`,
    ]);
    const storedBuffer = await getObjectBufferIfExists(sourceKey);
    const { buffer, bufferOriginal } = await renderService.prepareStoredImageForDevice({
      buffer: storedBuffer,
      bufferOriginal: storedOriginal,
      kind: device.kind,
      sourceFrameKind: paper.meta?.frameKind,
      orientation: paper.meta?.orientation || device.meta?.orientation || "portrait",
    });

    // console.log('Uploading image from paper', paper._id, 'to parent paper', parentPaper._id);

    await snapshotCurrentFrameImageIfSynced({
      device,
      paperId: parentPaper._id,
      beforeUpload,
    });

    const uploadSingleImageResult = await iotdeviceService.uploadSingleImage({
      buffer: buffer,
      bufferOriginal: bufferOriginal,
      id: parentPaper._id,
      deviceName: device.deviceId,
      beforeUpload,
      deviceId: device._id?.toString?.() || device.id?.toString?.(),
      trigger,
      triggerMetadata: {
        paperKind: paper.kind,
        sourcePaperId: paper._id?.toString(),
        parentPaperId: parentPaper._id?.toString(),
      },
    });

    if (!uploadSingleImageResult || uploadSingleImageResult.uploadFailed) {
      throw new ApiError(httpStatus.BAD_GATEWAY, "Could not upload slide image.");
    }
    if (uploadSingleImageResult?.skippedUpload !== true) {
      await markCurrentFrameImageSyncPending({
        device,
        paperId: parentPaper._id,
        beforeUpload,
      });
    }

    return uploadSingleImageResult;
  } else {
    return uploadSingleImageFromWebsite({
      paperId: paper._id,
      parentPaperId: parentPaper._id,
      device,
      trigger,
      beforeUpload,
      displayAt,
    });
  }
};

const updatePlaylist = async (
  paper: any,
  device: any,
  trigger = "playlist",
  displayAt?: Date,
): Promise<any> => {
  const organizationId =
    paper?.organization?.toString?.() || paper?.organization;
  if (!organizationId) {
    return { message: "Paper is missing organization, cannot update playlist" };
  }

  const entries = Array.isArray(paper?.meta?.playlistEntries)
    ? paper.meta.playlistEntries
    : [];

  if (!entries.length) {
    return { message: "Playlist has no entries" };
  }

  const activeEntries = getActivePlaylistEntries(entries, displayAt);
  if (!activeEntries.length) {
    return { message: "Playlist has no active entry" };
  }

  for (const activeEntry of activeEntries) {
    const selectedPaper = await getById(activeEntry.entry.paperId as any);
    const selectedOrganizationId =
      selectedPaper?.organization?.toString?.() || selectedPaper?.organization;

    if (!selectedPaper || selectedOrganizationId !== organizationId) {
      continue;
    }

    if (selectedPaper.kind === "playlist") {
      continue;
    }

    const uploadResult = await uploadSingleImageFromAny(
      selectedPaper,
      paper,
      device,
      trigger,
      undefined,
      displayAt,
    );

    return {
      selectedPaperId: selectedPaper._id?.toString(),
      occurrence: activeEntry.occurrence.toISOString(),
      uploadSingleImageFromAny: uploadResult,
    };
  }

  return { message: "Playlist has no valid active paper" };
};

const MAX_SLIDESHOW_ATTEMPTS = 3;

const updateNextSlide = async (
  paper: any,
  device: any,
  trigger = "slideshow",
  validateTarget?: (verifyRemoteOwner?: boolean) => Promise<void>,
  displayAt?: Date,
): Promise<Record<string, any> | undefined> => {
  const result: Record<string, any> = {};
  const organizationId =
    paper?.organization?.toString?.() || paper?.organization;
  if (!organizationId) {
    result.message = "Paper is missing organization, cannot update next slide";
    // console.log('updateNextSlide skipped: missing organization', paper?._id);
    return result;
  }

  const selectedPapers = paper?.meta?.selectedPapers;
  if (!selectedPapers || typeof selectedPapers !== "object") {
    result.message =
      "Paper is missing selectedPapers in meta, cannot update next slide";
    // console.log('updateNextSlide skipped: missing selectedPapers', paper?._id);
    return result;
  }

  // Rotation is a progress update, not a user selection. Never invoke the
  // general updateById path here: it can activate this paper on another frame.
  const progressFilter: Record<string, unknown> = {
    _id: paper._id,
    organization: paper.organization,
    kind: "slides",
    "meta.selectedPapers": { ...selectedPapers },
    "meta.order": paper.meta.order === undefined ? { $exists: false } : paper.meta.order,
  };
  const persistProgress = async (update: Record<string, any>) => {
    await validateTarget?.(false);
    const persisted = await Paper.updateOne(progressFilter, update);
    if (persisted.matchedCount !== 1) {
      throw new ApiError(httpStatus.CONFLICT, "Slideshow assignment or selection changed; progress not saved");
    }
  };

  const allPapersFromDevice = await queryPapersByDevice(
    { organization: organizationId },
    { limit: -1 },
  );

  // console.log(paper.organization, allPapersFromDevice);
  const selectedPapersArray = Object.entries(selectedPapers)
    .map(([key, value]) => ({ key, value }))
    .filter((paper) => paper.value === true);

  const existingIds = new Set(
    allPapersFromDevice.results.map((paper) => String(paper._id)),
  );
  const selectedPapersArrayOnlyExisting = selectedPapersArray.filter((paper) =>
    existingIds.has(paper.key),
  );

  // console.log('selectedPapersArrayOnlyExisting', selectedPapersArrayOnlyExisting);

  if (!selectedPapersArrayOnlyExisting.length) {
    // console.log('updateNextSlide skipped: no matching selected papers', paper?._id);
    return;
  }

  let selectedSlide;
  let nextSlideIndex: number;
  const shuffleProgress: Record<string, ShuffleState> = {};
  let shuffleRetry: Record<string, ShuffleState> | undefined;
  if (paper.meta.order === "random") {
    const frameId = device._id ?? device.id ?? device.deviceId;
    const path = `shuffleByDevice.${frameId}`;
    const state = paper.shuffleByDevice?.[frameId];
    const legacyLastId =
      paper.meta.lastSelectedPaperId ||
      (Number.isInteger(paper.meta.currentSlide)
        ? selectedPapersArrayOnlyExisting[paper.meta.currentSlide]?.key
        : undefined);
    const { slide, next, retry } = drawRandomSlide(
      selectedPapersArrayOnlyExisting,
      state,
      legacyLastId,
      MAX_SLIDESHOW_ATTEMPTS,
    );
    // Fence stale progress for this frame without blocking other frames.
    progressFilter[path] = state ?? { $exists: false };
    shuffleProgress[path] = next;
    if (retry) shuffleRetry = { [path]: retry };
    selectedSlide = slide;
    nextSlideIndex = selectedPapersArrayOnlyExisting.indexOf(slide);
    result.selectedRandom = selectedSlide;
  } else {
    const selectedSlidesCount = selectedPapersArrayOnlyExisting.length;
    const rawCurrentSlide = paper.meta.currentSlide;
    const lastSelectedIndex = selectedPapersArrayOnlyExisting.findIndex(
      (slide) => slide.key === paper.meta.lastSelectedPaperId,
    );
    const retryIndex = selectedPapersArrayOnlyExisting.findIndex(
      (slide) => slide.key === paper.meta.slideshowRetryPaperId,
    );
    const currentSlide =
      retryIndex >= 0
        ? retryIndex
        : lastSelectedIndex >= 0
          ? (lastSelectedIndex + 1) % selectedSlidesCount
          : Number.isInteger(rawCurrentSlide) &&
              rawCurrentSlide >= 0 &&
              rawCurrentSlide < selectedSlidesCount
            ? rawCurrentSlide
            : 0;

    selectedSlide = selectedPapersArrayOnlyExisting[currentSlide];

    nextSlideIndex = (currentSlide + 1) % selectedSlidesCount;

    result.selectedSequential = nextSlideIndex;
  }

  if (!selectedSlide?.key) return result;

  const startIndex = selectedPapersArrayOnlyExisting.indexOf(selectedSlide);
  // Try up to three sequential entries, wrapping at the end of the list.
  // Random selection retains its existing single-attempt behavior.
  const candidates = paper.meta.order === "random"
    ? [selectedSlide]
    : [
        ...selectedPapersArrayOnlyExisting.slice(startIndex),
        ...selectedPapersArrayOnlyExisting.slice(0, startIndex),
      ].slice(0, MAX_SLIDESHOW_ATTEMPTS);

  let lastError: unknown;
  for (const candidate of candidates) {
    let targetValidationError: unknown;
    try {
      const selectedPaper = await getById(candidate.key);
      if (!selectedPaper || selectedPaper.organization?.toString() !== organizationId ||
          (device.organization && device.organization.toString() !== organizationId)) {
        throw new ApiError(httpStatus.FORBIDDEN, "Slideshow source does not belong to the target organization");
      }
      const beforeUpload = validateTarget ? async (verifyRemoteOwner = false) => {
        try {
          await validateTarget(verifyRemoteOwner);
        } catch (error) {
          targetValidationError = error;
          throw error;
        }
        const currentSource = await getById(candidate.key);
        if (!currentSource || currentSource.organization?.toString() !== organizationId) {
          throw new ApiError(httpStatus.FORBIDDEN, "Slideshow source assignment changed; upload cancelled");
        }
      } : undefined;
      await beforeUpload?.(true);
      result.uploadSingleImageFromAny = await uploadSingleImageFromAny(
        selectedPaper,
        paper,
        device,
        trigger,
        beforeUpload,
        displayAt,
      );
    } catch (error) {
      // A revoked target invalidates the entire job, not just this source.
      if (targetValidationError) throw targetValidationError;
      lastError = error;
      (result.skippedPaperIds ??= []).push(candidate.key);
      // Avoid logging URLs/settings or upstream errors containing credentials.
      console.warn("Slideshow entry failed", {
        slideshowId: paper._id?.toString(),
        sourcePaperId: candidate.key,
      });
      continue;
    }

    if (paper.meta.order !== "random") {
      nextSlideIndex =
        (selectedPapersArrayOnlyExisting.indexOf(candidate) + 1) %
        selectedPapersArrayOnlyExisting.length;
      result.selectedSequential = nextSlideIndex;
    }
    // Persist only after a successful upload. A save failure must not trigger
    // another upload; if all candidates fail, keep the previous position.
    await persistProgress({
      $set: {
        ...shuffleProgress,
        "meta.currentSlide": nextSlideIndex,
        "meta.lastSelectedPaperId": candidate.key,
        updatedAt: new Date(),
      },
      $unset: { "meta.slideshowRetryPaperId": "" },
    });
    result.updateById = await getById(paper._id);
    return result;
  }
  if (shuffleRetry) {
    await persistProgress({ $set: shuffleRetry });
  } else if (
    paper.meta.order !== "random" &&
    candidates.length < selectedPapersArrayOnlyExisting.length
  ) {
    const nextCandidate = selectedPapersArrayOnlyExisting[
      (startIndex + candidates.length) % selectedPapersArrayOnlyExisting.length
    ];
    // Save only retry progress. A failed render must not activate this paper
    // on the device or change the last successfully displayed slide.
    await persistProgress({
      $set: { "meta.slideshowRetryPaperId": nextCandidate.key },
    });
  }
  // Let the scheduler release its claim and retry at a later opportunity.
  throw lastError;
};

export default {
  resolveLayout,
  createPaper,
  sanitizeSelectedPapers,
  getById,
  getByIds,
  queryPapersByDevice,
  getPaperByEmail,
  updateById,
  deleteById,
  uploadSingleImageFromWebsite,
  uploadSingleImageFromAny,
  updatePlaylist,
  updateNextSlide,
  generateSignedFileUrl,
  markCurrentFrameImageSyncPending,
  snapshotCurrentFrameImageIfSynced,
};
