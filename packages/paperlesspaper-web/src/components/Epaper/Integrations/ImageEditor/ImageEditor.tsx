import React from "react";
import { Trans } from "react-i18next";
import IntegrationModal from "../IntegrationModal";
import ImageEditorElements from "./ImageEditorElements";
import Editor from "./Editor";
import OrientationPrompt from "./OrientationPrompt";
import type { Orientation } from "./useLastPhotoOrientation";
import useIntegrationForm from "../useIntegrationForm";
import useImageEditorTools from "./useImageEditorTools";
import styles from "./editor.module.scss";
import { renderImageCanvas, exportImage } from "./exportImage";
import useQs from "helpers/useQs";
import {
  getShareTargetImageDataUrl,
  getShareTargetPayload,
} from "helpers/shareTarget";
import {
  DEFAULT_PREVIEW_DITHERING_SETTINGS,
  DITHERING_SETTINGS_META_KEY,
  restorePreviewDitheringSettings,
  serializePreviewDitheringSettings,
} from "../../Fields/PreviewDitheringTool/options";
import type {
  PreviewDitheringDebugInfo,
  PreviewDitheringSettings,
} from "../../Fields/PreviewDitheringTool/types";

const ImageEditorContext = React.createContext(null);

export type ImageEditorExportData = {
  dataDirect: Blob;
  dataOriginal: Blob;
  dataEditable: string;
  meta: Record<string, unknown>;
};

export type ImageEditorState = Pick<
  ImageEditorExportData,
  "dataEditable" | "meta"
> & { previewUrl?: string };

export type ImageEditorHandle = {
  getEditorState: () => ImageEditorState | null;
  exportImageData: () => Promise<ImageEditorExportData | null>;
};

/*
export const colorsSpectra6alt = [
  "#191E21", // black
  "#e8e8e8", // white
  "#2157ba", // blue
  "#125f20", // green
  "#b21318", // red
  //"#efde44", // orange
  // "#F3CF11", // yellow
]; */

export const colorsSpectra6 = [
  "#1F2226",
  "#B9C7C9",
  "#233F8E",
  "#35563A",
  "#62201E",
  "#C1BB1E",
];

export const colorsSpectra6Native = [
  "#000", // black
  "#fff", // white
  "#0000FF", // blue
  "#00FF00", // green
  "#FF0000", // red
  //"#FF8000", // orange
  "#FFFF00", // yellow
];

// const initWidth = 600;
// const initHeight = 448;

//const diffusionOptions = ["errorDiffusion", "ordered", "random", "noDither"];
/*
export const ogColors = [
  "#212122",
  "#b9b1b1",
  "#4152a0",
  "#193d1e",
  "#b70b0b",
  "#c8af4b",
];


const ogColors = [
  "#000000",
  "#FFFFFF",
  "#0000FF",
  "#00FF00",
  "#FF0000",
  "#FFFF00",
];
*/

export const useImageEditorContext = () => {
  return React.useContext(ImageEditorContext);
};

const getEditorPerformanceNow = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const roundTimingMs = (value: number) => Number(value.toFixed(2));

const ImageEditor = React.forwardRef<
  ImageEditorHandle,
  {
    open?: boolean;
    inline?: boolean;
    image?: string;
    initialOrientation?: Orientation;
    initialState?: ImageEditorState;
    onSourceReady?: (error?: Error) => void;
    onRequestCloseOverride?: (evt?: unknown, trigger?: string) => void;
  }
>(function ImageEditor(
  { open, inline, image, initialOrientation, initialState, onSourceReady, onRequestCloseOverride },
  ref
) {
  const { shareTargetId } = useQs();
  const [sharedImage, setSharedImage] = React.useState<string>();

  React.useEffect(() => {
    let isMounted = true;
    const payload = image ? null : getShareTargetPayload(shareTargetId);
    const firstImage = payload?.images?.[0];

    if (!firstImage) {
      setSharedImage(undefined);
      return;
    }

    void getShareTargetImageDataUrl(firstImage).then((imageUrl) => {
      if (isMounted) {
        setSharedImage(imageUrl);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [shareTargetId, image]);

  const fabricRef = React.useRef(null);

  const canvasRef = React.useRef(null);
  const wrapperRef = React.useRef(null);
  // track the logical (unscaled) canvas size and the currently applied scale
  const baseCanvasSizeRef = React.useRef({ width: 0, height: 0 });
  const currentScaleRef = React.useRef(1);
  const [pageWidth, setPageWidth] = React.useState(0);
  const previewCanvasRef = React.useRef(null);
  const previewImageRef = React.useRef(null);
  const renderCanvasRef = React.useRef(null);
  const [preview, setPreview] = React.useState(false);

  const [lastColor, setLastColor] = React.useState("#000000");
  const [brushWidth, setBrushWidth] = React.useState(9);

  const [previewImage, setPreviewImage] = React.useState(false);
  const [previewDitheringSettings, setPreviewDitheringSettings] =
    React.useState<PreviewDitheringSettings>(
      DEFAULT_PREVIEW_DITHERING_SETTINGS
    );
  const [previewDebugInfo, setPreviewDebugInfo] =
    React.useState<PreviewDitheringDebugInfo | null>(null);

  //const [isLoadingImageData, setIsLoadingImageData] = React.useState(false);

  const [startingOrientation] = React.useState(initialOrientation);
  const store = useIntegrationForm({
    defaultValues: { kind: "image", meta: { orientation: startingOrientation, ...initialState?.meta } },
  });
  const suppressDirtyRef = React.useRef(true);
  const markCanvasEdited = () => {
    if (suppressDirtyRef.current) return;
    store.form.setValue("dataEditable", `__dirty__${Date.now()}`, {
      shouldDirty: true,
    });
  };

  const [sourceLoaded, setSourceLoaded] = React.useState(
    !image && !initialState
  );
  const [sourceError, setSourceError] = React.useState<Error>();
  const handleSourceReady = React.useCallback((error?: Error) => {
    setSourceError(error);
    setSourceLoaded(!error);
  }, []);
  const previewDitheringSettingsOwnerRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const settingsOwnerId = store.urlId === "new" ? "new" : store.entryData?.id;

    if (
      !settingsOwnerId ||
      previewDitheringSettingsOwnerRef.current === settingsOwnerId
    ) {
      return;
    }

    setPreviewDitheringSettings(
      restorePreviewDitheringSettings(
        initialState?.meta?.[DITHERING_SETTINGS_META_KEY] ??
          store.entryData?.meta?.[DITHERING_SETTINGS_META_KEY]
      )
    );
    previewDitheringSettingsOwnerRef.current = settingsOwnerId;
  }, [store.entryData?.id, store.entryData?.meta, store.urlId]);

  const [modalOpen, setModalOpen] = React.useState(false);
  const colors = colorsSpectra6;

  const imageEditorTools = useImageEditorTools({
    promptForOrientation: !image && store.urlId === "new",
    fabricRef,
    store,
    canvasRef,
    wrapperRef,
    baseCanvasSizeRef,
    currentScaleRef,
    pageWidth,
    setPageWidth,
    previewCanvasRef,
    previewImageRef,
    renderCanvasRef,
    preview,
    setPreview,
    lastColor,
    setLastColor,
    brushWidth,
    modalOpen,
    setModalOpen,
    previewDitheringSettings,
    setPreviewDitheringSettings,
    setPreviewDebugInfo,
    previewImage,
    setPreviewImage,
  });

  const submitImage = React.useCallback(async () => {
    if (
      store.isInitializingOrientation ||
      !sourceLoaded ||
      imageEditorTools.isLoadingImageData ||
      imageEditorTools.imageLoadError
    )
      return null;
    const fabricCanvas = fabricRef.current;
    if (fabricCanvas) {
      fabricCanvas.discardActiveObject();
      if (typeof fabricCanvas.requestRenderAll === "function") {
        fabricCanvas.requestRenderAll();
      } else {
        fabricCanvas.renderAll();
      }
    }

    if (!renderCanvasRef.current || !previewCanvasRef.current) {
      return null;
    }

    const continueTimingsMs: Record<string, number> = {};

    const recordContinueTiming = (name: string, startedAt: number) => {
      continueTimingsMs[name] = roundTimingMs(
        getEditorPerformanceNow() - startedAt
      );
    };

    const renderExportPreview = async () => {
      const totalRenderExportPreviewStartedAt = getEditorPerformanceNow();
      let stepStartedAt = getEditorPerformanceNow();
      const continuePreviewDebugInfo = await imageEditorTools.generatePreview();
      recordContinueTiming("continueGeneratePreview", stepStartedAt);

      stepStartedAt = getEditorPerformanceNow();
      const blob = await new Promise<Blob | null>((resolve) =>
        renderCanvasRef.current.toBlob((b) => resolve(b))
      );
      recordContinueTiming("continueRenderBlobEncoding", stepStartedAt);

      stepStartedAt = getEditorPerformanceNow();
      // Keep the full-color source for library editing and rebuilding device
      // images. Reprocessing the dithered preview loses colors on every pass.
      const blobOriginal = await exportImage(fabricCanvas, store.size, "png");
      recordContinueTiming("continueOriginalBlobEncoding", stepStartedAt);
      recordContinueTiming(
        "continueRenderExportPreviewTotal",
        totalRenderExportPreviewStartedAt
      );

      return {
        blob,
        blobOriginal,
        debugInfo: continuePreviewDebugInfo as
          | PreviewDitheringDebugInfo
          | undefined,
      };
    };

    const rendered = await renderExportPreview();

    const continuePreviewDebugInfo = rendered.debugInfo
      ? {
          ...rendered.debugInfo,
          timingsMs: {
            ...rendered.debugInfo.timingsMs,
            ...continueTimingsMs,
          },
        }
      : undefined;

    if (continuePreviewDebugInfo) {
      console.log("Continue preview debug info", continuePreviewDebugInfo);
      setPreviewDebugInfo(continuePreviewDebugInfo);
    }

    const savedCanvas = fabricRef.current.toObject();

    console.log("Exporting image data with canvas objects:", savedCanvas);
    if (!rendered.blob || !rendered.blobOriginal) {
      return null;
    }

    const dataEditable = JSON.stringify(savedCanvas);

    store.form.setValue("dataDirect", rendered.blob);
    store.form.setValue("dataOriginal", rendered.blobOriginal);
    store.form.setValue("dataEditable", dataEditable);
    store.form.setValue(
      `meta.${DITHERING_SETTINGS_META_KEY}`,
      serializePreviewDitheringSettings(
        continuePreviewDebugInfo?.settings || previewDitheringSettings
      )
    );

    imageEditorTools.resizeCanvas({ source: "submitImage" });

    return {
      dataDirect: rendered.blob,
      dataOriginal: rendered.blobOriginal,
      dataEditable,
      meta: { ...store.form.getValues("meta") },
    };
  }, [imageEditorTools, previewDitheringSettings, store, sourceLoaded]);

  React.useImperativeHandle(
    ref,
    () => ({
      exportImageData: submitImage,
      getEditorState: () => {
        if (
          store.isInitializingOrientation ||
          !sourceLoaded ||
          imageEditorTools.isLoadingImageData ||
          imageEditorTools.imageLoadError ||
          !fabricRef.current
        )
          return null;
        return {
          previewUrl: renderImageCanvas(
            fabricRef.current,
            imageEditorTools.getCanvasSize(),
            360,
          ).toDataURL("image/png"),
          dataEditable: JSON.stringify(fabricRef.current.toObject()),
          meta: {
            ...store.form.getValues("meta"),
            [DITHERING_SETTINGS_META_KEY]: serializePreviewDitheringSettings(
              previewDitheringSettings
            ),
          },
        };
      },
    }),
    [
      submitImage,
      sourceLoaded,
      imageEditorTools,
      store,
      previewDitheringSettings,
    ]
  );

  React.useEffect(() => {
    if (store.isInitializingOrientation) return;
    if (sourceError) onSourceReady?.(sourceError);
    else if (sourceLoaded && !imageEditorTools.isLoadingImageData)
      onSourceReady?.();
  }, [
    store.isInitializingOrientation,
    sourceLoaded,
    sourceError,
    imageEditorTools.isLoadingImageData,
    onSourceReady,
  ]);

  return (
    <ImageEditorContext.Provider
      value={{
        fabricRef,
        markCanvasEdited,
        suppressDirtyRef,
        lastColor,
        setLastColor,
        brushWidth,
        colors,
        setBrushWidth,
        imageEditorTools,
        canvasRef,
        wrapperRef,
        baseCanvasSizeRef,
        currentScaleRef,
        pageWidth,
        setPageWidth,
        previewCanvasRef,
        previewImageRef,
        renderCanvasRef,
        preview,
        setPreview,
        previewDitheringSettings,
        setPreviewDitheringSettings,
        previewDebugInfo,
        setPreviewDebugInfo,
        previewImage,
        setPreviewImage,
      }}
    >
      <IntegrationModal
        modalHeading={<Trans>Editor</Trans>}
        modalKind="fullscreen"
        modalClassName={styles.editorModal}
        elements={store.isInitializingOrientation ? null : ImageEditorElements}
        store={store}
        beforeFrameSelection={submitImage}
        openPreviewImage={imageEditorTools.openPreviewImage}
        isLoadingImageData={
          store.isInitializingOrientation || (imageEditorTools.isLoadingImageData && !imageEditorTools.orientationPrompt)
        }
        primaryButtonDisabled={
          store.isInitializingOrientation || Boolean(imageEditorTools.imageLoadError || imageEditorTools.orientationPrompt)
        }
        setIsLoadingImageData={imageEditorTools.setIsLoadingImageData}
        onRequestCloseOverride={onRequestCloseOverride}
        onRequestSubmitOverride={
          onRequestCloseOverride ? () => onRequestCloseOverride() : undefined
        }
        open={open}
        inline={inline}
        // passiveModal
      >
        {!store.isInitializingOrientation && (
          <Editor
            image={image || sharedImage}
            initialState={initialState}
            onSourceReady={handleSourceReady}
          />
        )}
      </IntegrationModal>
      {imageEditorTools.orientationPrompt && (
        <OrientationPrompt {...imageEditorTools.orientationPrompt} onChoose={imageEditorTools.chooseOrientation} />
      )}
    </ImageEditorContext.Provider>
  );
});

export default ImageEditor;
