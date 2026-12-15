import { applicationsByKind, paperRequiresGoogleCalendar } from "@paperlesspaper/helpers";
import {
  devAppsBaseReplacement,
  resolvePossiblyRelativeUrl,
  useLocaleDate,
  useVisibility,
} from "@internetderdinge/web";
import {
  contentMatchesPushIntegration,
  samePushIntegration,
} from "helpers/integrationPush";
import classNames from "classnames";
import { devicesApi } from "ducks/devices";
import { papersApi } from "ducks/ePaper/papersApi";
import formatDistanceShort from "helpers/formatDistanceShort";
import { useDebug } from "helpers/useCurrentUser";
import { useActiveUserDevice } from "helpers/useUsers";
import React, { type ComponentType, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import useEditor from "../Integrations/ImageEditor/useEditor";
import useRotationList, {
  type Rotation,
} from "../Integrations/ImageEditor/useRotationList";
import FrameViewport from "./FrameViewport";
import IntegrationPreview from "./IntegrationPreview";
import PhotoFrameContent from "./PhotoFrameContent";
import PhotoFrameMeta from "./PhotoFrameMeta";
import styles from "./photoFrame.module.scss";
import {
  deriveDeviceImageSyncState,
  deriveDeviceSyncDisplayState,
  type FrameFinish,
  mergeUrlWithQueryParams,
  normalizeFrameFinish,
  toValidDate,
} from "./photoFrameModel";

const IMAGE_GENERATION_CUTOFF = new Date("2025-10-12");
const DEVICE_POLL_INTERVAL_MS = 20_000;
const PENDING_SYNC_POLL_DURATION_MS = 5 * 60_000;
const PENDING_SYNC_POLL_INTERVAL_MS = 5_000;

export type PhotoFrameVariant = "primary" | "secondary" | "preview";

export type PhotoFramePaper = {
  id?: string;
  imageUpdatedAt?: string;
  meta?: Record<string, unknown>;
  updatedAt?: string | number | Date;
  [key: string]: unknown;
};

type PhotoFrameComponents = {
  EmptyMessage?: ComponentType<{ size: Rotation }>;
};

type PhotoFrameProps = {
  components?: PhotoFrameComponents;
  frameFinish?: FrameFinish;
  paper?: PhotoFramePaper;
  showEmpty?: (store: unknown) => boolean;
  store?: unknown;
  variant?: PhotoFrameVariant;
};

export default function PhotoFrame({
  components,
  frameFinish,
  paper,
  showEmpty,
  store,
  variant = "primary",
}: PhotoFrameProps) {
  const activeUserDevices = useActiveUserDevice();
  const foreground = useVisibility();
  const isDebug = useDebug();
  const params = useParams<{ kind?: string; entry?: string; paper?: string }>();
  const localeDate = useLocaleDate();
  const isPrimary = variant === "primary";
  const isPreview = variant === "preview";
  const resolvedFrameFinish = normalizeFrameFinish(
    frameFinish ?? activeUserDevices.data?.meta?.frameFinish
  );

  const deviceStatus = activeUserDevices.data?.deviceStatus;
  const { latestImageIsOnDevice, latestImageSyncIsPending } =
    deriveDeviceImageSyncState(deviceStatus);
  const [fastPolling, setFastPolling] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [loadedImageOrientation, setLoadedImageOrientation] = useState<{
    url: string;
    orientation: "portrait" | "landscape";
  } | null>(null);

  // A slideshow keeps its paper ID while the server replaces its image. Use
  // the device revision in RTK's cache key (not the request body), and refresh
  // again when the frame confirms the update, including its current thumbnail.
  const imageRevision = isPrimary
    ? JSON.stringify([
        activeUserDevices.data?.id,
        deviceStatus?.fileVersion,
        latestImageIsOnDevice,
        paper?.imageUpdatedAt,
      ])
    : paper?.imageUpdatedAt;

  const image = papersApi.useGenerateImageUrlQuery(
    {
      id: paper?.id,
      revision: imageRevision,
      body: { kind: "original.jpg" },
    },
    {
      skip:
        isPreview ||
        activeUserDevices.data?.id === undefined ||
        paper?.id === undefined ||
        (!paper.imageUpdatedAt &&
          new Date(paper.updatedAt as string | number | Date) >
            IMAGE_GENERATION_CUTOFF),
    }
  );

  const imageOnDevice = papersApi.useGenerateImageUrlQuery(
    {
      id: paper?.id,
      revision: imageRevision,
      body: { kind: ".png" },
    },
    {
      skip:
        isPreview ||
        activeUserDevices.data?.id === undefined ||
        paper?.id === undefined ||
        !isDebug,
    }
  );

  const currentFrameImage = devicesApi.useGetImageQuery(
    {
      id: activeUserDevices.data?.id,
      uuid: "current-frame-thumbnail",
      revision: imageRevision,
    },
    {
      skip: !isPrimary || !activeUserDevices.data?.id,
    }
  );

  const { form, setModalOpen } = useEditor();
  const watchAll = form ? form.watch() : {};
  const applicationSettings = applicationsByKind(watchAll?.kind);
  const currentImageUrl = image.data?.signedUrl;
  // Use the actual displayed slide, which can differ from the slideshow's
  // saved orientation (or from a source paper that has since been edited).
  const slideOrientation =
    !isPreview &&
    paper?.kind === "slides" &&
    loadedImageOrientation?.url === currentImageUrl
      ? loadedImageOrientation?.orientation
      : undefined;
  const requestedOrientation =
    slideOrientation ?? watchAll?.meta?.orientation ?? paper?.meta?.orientation ??
    activeUserDevices.data?.meta?.orientation;
  const orientation =
    requestedOrientation === "landscape" ? "landscape" : "portrait";
  const rotationList = useRotationList();
  const size = rotationList[orientation];

  const nextDeviceSyncDate = toValidDate(deviceStatus?.nextDeviceSync);
  const nextDeviceSyncTimestamp = nextDeviceSyncDate?.getTime() ?? null;

  useEffect(() => {
    if (!isPrimary || nextDeviceSyncTimestamp === null) return;

    const intervalId = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(intervalId);
  }, [isPrimary, nextDeviceSyncTimestamp]);

  useEffect(() => {
    setFastPolling(latestImageSyncIsPending);
    if (!latestImageSyncIsPending) return;

    const timeoutId = window.setTimeout(
      () => setFastPolling(false),
      PENDING_SYNC_POLL_DURATION_MS
    );
    return () => window.clearTimeout(timeoutId);
  }, [activeUserDevices.data?.id, latestImageSyncIsPending]);

  // Share the existing device cache entry. RTK owns polling and request
  // deduplication; resubscribing on return refreshes the visible view.
  devicesApi.endpoints.getSingleDevices.useQuerySubscription(
    activeUserDevices.data?.id,
    {
      skip: !foreground || !isPrimary || !activeUserDevices.data?.id,
      pollingInterval: fastPolling
        ? PENDING_SYNC_POLL_INTERVAL_MS
        : DEVICE_POLL_INTERVAL_MS,
      // The active-device hook may have just populated this same entry.
      refetchOnMountOrArgChange: 1,
    }
  );

  const [, uploadSingleImageResult] = papersApi.useUploadSingleImageMutation({
    fixedCacheKey: "upload-single-image",
  });
  const [, updatePaperMetaResult] = papersApi.useUpdateSinglePapersMutation({
    fixedCacheKey: "update-paper-meta",
  });

  const keysToKeep = applicationSettings?.settings
    ? Object.keys(applicationSettings.settings)
    : [];
  const legacySelectedMeta: Record<string, unknown> = watchAll?.meta
    ? Object.fromEntries(
        Object.entries(watchAll.meta).filter(([key]) =>
          keysToKeep.includes(key)
        )
      )
    : {};
  const pluginConfigUrl = devAppsBaseReplacement(
    watchAll?.meta?.pluginConfigUrl
  );
  const resolvedUrl = watchAll?.meta?.pluginRenderPage
    ? resolvePossiblyRelativeUrl(
        watchAll.meta.pluginRenderPage,
        pluginConfigUrl || devAppsBaseReplacement(applicationSettings?.url)
      )
    : watchAll?.meta?.url || devAppsBaseReplacement(applicationSettings?.url);
  const url = typeof resolvedUrl === "string" ? resolvedUrl : null;
  const urlWithParams = mergeUrlWithQueryParams(url, legacySelectedMeta, {
    includeParams: !watchAll?.meta?.pluginRenderPage,
  });
  const shouldShowEmptyMessage = Boolean(
    components?.EmptyMessage && showEmpty && showEmpty(store)
  );
  const pushPaperId =
    paper?.id || (params.paper !== "new" ? params.paper : undefined);
  const pushPreviewAllowed =
    isPreview &&
    Boolean(pushPaperId) &&
    samePushIntegration(watchAll, paper, urlWithParams);
  const pushSource = papersApi.useGetIntegrationPushContentQuery(
    { paperId: pushPaperId },
    { skip: !pushPreviewAllowed, pollingInterval: isPreview ? 15000 : 0 }
  );
  // React Hook Form can update nested fields without replacing meta. Build a
  // fresh payload on each render so those edits trigger the preview's messages.
  const previewMeta = { ...paper?.meta, ...watchAll?.meta };
  const previewKind = watchAll?.kind ?? paper?.kind;
  // A saved calendar grant belongs to the integration that requested it.
  const sameCalendarRenderer = !paper || (
    watchAll?.meta?.pluginConfigUrl === paper.meta?.pluginConfigUrl &&
    watchAll?.meta?.pluginRenderPage === paper.meta?.pluginRenderPage &&
    watchAll?.meta?.url === paper.meta?.url
  );
  const needsCalendar = previewKind === "google-calendar" || (
    previewKind === "plugin" && sameCalendarRenderer &&
    paperRequiresGoogleCalendar({ ...paper, ...watchAll, meta: previewMeta })
  );
  const sourceCalendar = needsCalendar ? previewMeta.calendarData : undefined;
  const calendarData = sourceCalendar && {
    events: sourceCalendar.events,
    calendars: sourceCalendar.calendars,
    colors: sourceCalendar.colors,
  };
  // Only public render inputs cross the iframe boundary. OAuth state belongs to the host.
  const previewInitData = {
    id: paper?.id,
    kind: previewKind,
    integrationContent:
      pushPreviewAllowed &&
      contentMatchesPushIntegration(paper, pushSource.currentData)
        ? pushSource.currentData?.content
        : undefined,
    meta: {
      ...legacySelectedMeta,
      language: previewMeta.language,
      pluginManifest: { language: previewMeta.pluginManifest?.language },
      pluginSettings: previewMeta.pluginSettings,
      color: previewMeta.color,
      orientation: previewMeta.orientation,
      calendarData,
    },
  };

  const isSendingImage =
    isPrimary &&
    (uploadSingleImageResult.isLoading || updatePaperMetaResult.isLoading);
  const isWaitingForGeneratedImage =
    !paper?.imageUpdatedAt &&
    Boolean(paper?.updatedAt) &&
    new Date(paper?.updatedAt as string | number | Date) >
      IMAGE_GENERATION_CUTOFF;
  const showImageLoadingPlaceholder =
    isWaitingForGeneratedImage ||
    (!currentImageUrl &&
      (isSendingImage || image.isLoading || image.isFetching));
  const distanceString = formatDistanceShort(
    nextDeviceSyncDate || new Date(NaN),
    now,
    localeDate.locale
  );
  const syncDisplayState = deriveDeviceSyncDisplayState({
    latestImageIsOnDevice,
    nextDeviceSync: nextDeviceSyncDate,
    now,
  });
  const classes = classNames(styles.frame, {
    [styles.other]: variant === "secondary",
    [styles.simpleWrapper]: isPreview,
  });

  return (
    <div className={classes}>
      <FrameViewport
        decorated={isPrimary}
        frameFinish={resolvedFrameFinish}
        size={size}
      >
        {({ scale }) =>
          isPreview ? (
            <IntegrationPreview
              calendarPostData={calendarData}
              emptyMessage={components?.EmptyMessage}
              initData={previewInitData}
              onSelectWebsite={() => setModalOpen("website")}
              scale={scale}
              shouldShowEmptyMessage={shouldShowEmptyMessage}
              size={size}
              url={urlWithParams}
            />
          ) : (
            <PhotoFrameContent
              currentImageUrl={currentImageUrl}
              onImageLoad={({ width, height }) => {
                if (!currentImageUrl || width <= 0 || height <= 0) return;
                setLoadedImageOrientation({
                  url: currentImageUrl,
                  orientation: width > height ? "landscape" : "portrait",
                });
              }}
              debugImageUrl={imageOnDevice.data?.signedUrl}
              deviceIsLoading={activeUserDevices.isLoading !== false}
              showDebugImage={isDebug}
              showLoadingOverlay={Boolean(currentImageUrl) && isSendingImage}
              showLoadingPlaceholder={showImageLoadingPlaceholder}
            />
          )
        }
      </FrameViewport>

      {!isPreview && (
        <PhotoFrameMeta
          distanceString={distanceString}
          editTo={`/calendar/${params.kind}/${params.entry}/${paper?.id}`}
          latestImageIsOnDevice={latestImageIsOnDevice}
          showDeviceStatus={isPrimary}
          status={syncDisplayState}
          thumbnailUrl={currentFrameImage.data?.url}
        />
      )}
    </div>
  );
}
