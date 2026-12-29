/* eslint-disable @typescript-eslint/no-unused-vars */
import React, { useEffect, useRef, useState } from "react";
import * as fabric from "fabric";
import { Button, Modal } from "@progressiveui/react";
import styles from "./editor.module.scss";

import { Trans, useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import Preview from "../../Fields/Preview";
import touchHandler from "./touchEditor";

import Clarity, { registerClarityIfNeeded } from "./Clarity";
import { papersApi } from "ducks/ePaper/papersApi";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCheck } from "@fortawesome/pro-solid-svg-icons";
import useEditor from "./useEditor";
import { getSharedPhoto, getShareTargetPayload } from "helpers/shareTarget";
import { photoImportError } from "helpers/photoFile";
import { useDebug } from "helpers/useCurrentUser";
import { colorsSpectra6, type ImageEditorState, useImageEditorContext } from "./ImageEditor";
import loadImageDataIntoEditor, {
  loadCanvasFromJson,
} from "./loadImageDataIntoEditor";
import { registerEpdImageAdjustmentsIfNeeded } from "./imageAdjustmentFilters";
import {
  EDITOR_IMAGE_SOURCE_PROPS,
  isTransientImageSource,
} from "./editorImageSources";

const ROTATION_SNAP_ANGLE = 90;
const ROTATION_SNAP_THRESHOLD = 7;
const ROTATION_SNAP_START_ESCAPE_THRESHOLD = 0.5;

type EditorProps = {
  image?: string;
  shareId?: string;
  initialState?: ImageEditorState;
  onSourceReady?: (error?: Error) => void;
};

const Editor = ({ image, shareId, initialState, onSourceReady }: EditorProps) => {
  const { t } = useTranslation();
  const {
    fabricRef,
    markCanvasEdited,
    suppressDirtyRef,
    lastColor,
    setLastColor,
    brushWidth,
    imageEditorTools,
    setBrushWidth,
    canvasRef,
    wrapperRef,
    baseCanvasSizeRef,
    currentScaleRef,
    pageWidth,
    setPageWidth,
    previewCanvasRef,
    previewImageRef,
    previewImage,
    renderCanvasRef,
    preview,
    setPreview,
    previewDitheringSettings,
    setPreviewDitheringSettings,
    previewDebugInfo,
  } = useImageEditorContext();

  const { size, ...store } = useEditor();

  const isDebug = useDebug();

  const params = useParams();

  const [generateImageUrlAlt] = papersApi.useGenerateImageUrlAltMutation();

  const hasUserInteractedRef = useRef(false);
  const selectedSource = initialState || shareId || image;
  const loadedImageRef = useRef<typeof selectedSource>(undefined);
  const imageEditorToolsRef = useRef(imageEditorTools);
  const isRotationSnapSuppressedRef = useRef(false);
  const isPreviewRefreshingRef = useRef(false);
  const pendingPreviewRefreshRef = useRef(false);
  const lastPreviewDitheringSettingsRef = useRef(previewDitheringSettings);
  const [isCanvasReady, setIsCanvasReady] = useState(false);
  const [isPreviewRefreshing, setIsPreviewRefreshing] = useState(false);

  useEffect(() => {
    imageEditorToolsRef.current = imageEditorTools;
  });

  const markCanvasDirty = (event?: any) => {
    if (!hasUserInteractedRef.current && !event?.e) return;
    markCanvasEdited();
  };

  const loadeImageData = async () => {
    imageEditorTools.setIsLoadingImageData(true);
    suppressDirtyRef.current = true;

    try {
      registerClarityIfNeeded();
      registerEpdImageAdjustmentsIfNeeded();

      const canvas = fabricRef.current;
      if (!canvas) {
        throw new Error("Editor canvas is not ready.");
      }

      await loadImageDataIntoEditor({
        fabricCanvas: canvas,
        generateImageUrlAlt,
        paperId: params.paper,
        size,
      });
      imageEditorTools.setImageLoadError(null);
    } catch (err) {
      imageEditorTools.setImageLoadError(
        err instanceof Error && err.message === "EDITOR_LOAD_TIMEOUT"
          ? "Loading image data timed out after 30 seconds."
          : "The saved image could not be loaded. Try again or close the editor and upload a new image.",
      );
    } finally {
      imageEditorTools.setIsLoadingImageData(false);
      hasUserInteractedRef.current = false;
      store?.reset?.(undefined, { keepValues: true, dirty: false });
      setTimeout(() => {
        suppressDirtyRef.current = false;
      }, 0);
    }
  };

  useEffect(() => {
    if (!isCanvasReady) return;

    if (params.paper !== "new" && !image && !initialState) {
      console.log("Loading image data for editor...", params);
      loadeImageData();
    } else {
      imageEditorTools.setImageLoadError(null);
    }
  }, [isCanvasReady, params.entry, params.paper]);

  const { watch } = store.form || {};

  const lut = watch("meta.lut") || "default";

  // const sleepTime = watch("sleepTime");

  //  const colors = colorList[lut].colors;
  const colors = colorsSpectra6;

  useEffect(() => {
    setLastColor(colors[0]);
  }, [lut]);

  useEffect(() => {
    if (!fabricRef.current?.freeDrawingBrush) return;

    fabricRef.current.freeDrawingBrush.color = lastColor;
  }, [lastColor]);

  useEffect(() => {
    if (!fabricRef.current) return;

    const brush =
      fabricRef.current.freeDrawingBrush ||
      new fabric.PencilBrush(fabricRef.current);

    brush.width = brushWidth;
    fabricRef.current.freeDrawingBrush = brush;
  }, [brushWidth]);

  React.useEffect(() => {
    const setObjectRotationSnap = (obj: any, isEnabled: boolean) => {
      obj?.set?.({
        snapAngle: isEnabled ? ROTATION_SNAP_ANGLE : 0,
        snapThreshold: ROTATION_SNAP_THRESHOLD,
      });
    };

    const applyRotationSnap = (obj: any) => {
      setObjectRotationSnap(obj, !isRotationSnapSuppressedRef.current);
    };

    const getSnapPointDistance = (angle = 0) => {
      const normalizedAngle = ((angle % 360) + 360) % 360;
      const nearestSnapPoint =
        Math.round(normalizedAngle / ROTATION_SNAP_ANGLE) * ROTATION_SNAP_ANGLE;
      const distance = Math.abs(normalizedAngle - nearestSnapPoint);

      return Math.min(distance, 360 - distance);
    };

    const isAtRotationSnapPoint = (obj: any) => {
      return (
        getSnapPointDistance(obj?.angle) <= ROTATION_SNAP_START_ESCAPE_THRESHOLD
      );
    };

    const setCanvasRotationSnap = (isEnabled: boolean) => {
      const canvas = fabricRef.current;
      if (!canvas) return;

      canvas.getObjects().forEach((obj: any) => {
        setObjectRotationSnap(obj, isEnabled);
      });
      setObjectRotationSnap(canvas.getActiveObject(), isEnabled);
    };

    const setRotationSnapSuppressed = (isSuppressed: boolean) => {
      if (isRotationSnapSuppressedRef.current === isSuppressed) return;

      isRotationSnapSuppressedRef.current = isSuppressed;
      setCanvasRotationSnap(!isSuppressed);
    };

    const handleRotationSnapKeyDown = (event: KeyboardEvent) => {
      if (event.altKey) {
        setRotationSnapSuppressed(true);
      }
    };

    const handleRotationSnapKeyUp = (event: KeyboardEvent) => {
      if (!event.altKey) {
        setRotationSnapSuppressed(false);
      }
    };

    const handleRotationSnapBlur = () => {
      setRotationSnapSuppressed(false);
    };

    const initFabric = () => {
      if (fabricRef.current) {
        fabricRef.current.dispose();
        fabricRef.current = null;
      }

      // Ensure custom per-object metadata survives canvas save/load.
      // Fabric only serializes known properties unless we extend `toObject`.
      const proto: any = fabric.Object.prototype;
      if (!proto.__memoToObjectPatched) {
        proto.__memoToObjectPatched = true;
        const originalToObject = proto.toObject;
        proto.toObject = function (...args: any[]) {
          const base = originalToObject.apply(this, args);
          const memoImageSourceProps = EDITOR_IMAGE_SOURCE_PROPS.reduce(
            (acc: Record<string, unknown>, prop) => {
              const value = (this as any)[prop];
              if (isTransientImageSource(value)) {
                return acc;
              }
              if (value !== undefined) {
                acc[prop] = value;
              }
              return acc;
            },
            {},
          );

          return {
            ...base,
            memoElementType: (this as any).memoElementType,
            iconColor: (this as any).iconColor,
            memoInitialDisplayWidth: this.memoInitialDisplayWidth,
            artworkAttribution: (this as any).artworkAttribution,
            qrConfig: (this as any).qrConfig,
            qrPixelSize: (this as any).qrPixelSize,
            ...memoImageSourceProps,
          };
        };
      }

      fabricRef.current = new fabric.Canvas(canvasRef.current, {
        backgroundColor: "#ffffff",
        imageSmoothingEnabled: false, //false,
        enableRetinaScaling: true, // false,
        preserveObjectStacking: true,
      });

      fabric.InteractiveFabricObject.ownDefaults = {
        ...fabric.InteractiveFabricObject.ownDefaults,

        transparentCorners: false,
        cornerStyle: "circle",
        cornerColor: "#3880ff",
        cornerSize: 15,
        touchCornerSize: 30,
        padding: 0,
        borderScaleFactor: 3,
        snapAngle: ROTATION_SNAP_ANGLE,
        snapThreshold: ROTATION_SNAP_THRESHOLD,
      };

      console.log("Fabric canvas initialized:", fabricRef.current);
      fabricRef.current.setDimensions({
        width: size.width,
        height: size.height,
      });

      // remember the base logical canvas size (unscaled)
      baseCanvasSizeRef.current = { width: size.width, height: size.height };
      currentScaleRef.current = 1;

      touchHandler({ canvas: fabricRef.current });

      // Fabric images share a global filter backend; do not allocate an unused
      // WebGL context for every editor mounted during a batch import.

      imageEditorTools.resizeCanvas({});

      fabricRef.current.on({
        "selection:created": function () {
          const ao = fabricRef.current.getActiveObject();
          applyRotationSnap(ao);
          imageEditorTools.setActiveObject(ao);
        },
      });

      fabricRef.current.on({
        "selection:updated": function () {
          const ao = fabricRef.current.getActiveObject();
          applyRotationSnap(ao);
          imageEditorTools.setActiveObject(ao);
        },
      });

      fabricRef.current.on({
        "selection:cleared": function () {
          imageEditorTools.setActiveObject(null);
        },
      });

      // When a QR element is scaled/modified, regenerate at a suitable resolution.
      fabricRef.current.on({
        "mouse:down": function () {
          hasUserInteractedRef.current = true;
        },
      });

      fabricRef.current.on({
        "mouse:up": function () {
          setCanvasRotationSnap(!isRotationSnapSuppressedRef.current);
        },
      });

      fabricRef.current.on({
        "before:transform": function (e: any) {
          const transform = e?.transform;
          const obj = transform?.target;

          if (transform?.action !== "rotate") return;
          if (!isAtRotationSnapPoint(obj)) return;

          setObjectRotationSnap(obj, false);
        },
      });

      fabricRef.current.on({
        "text:changed": function () {
          hasUserInteractedRef.current = true;
          markCanvasDirty({ e: true });
        },
      });

      fabricRef.current.on({
        "object:added": function (e: any) {
          applyRotationSnap(e?.target);
          markCanvasDirty(e);
        },
      });

      fabricRef.current.on({
        "object:removed": function (e: any) {
          markCanvasDirty(e);
        },
      });

      fabricRef.current.on({
        "path:created": function (e: any) {
          e?.path?.set?.({
            fill: "",
          });
          markCanvasDirty(e);
        },
      });

      fabricRef.current.on({
        "object:modified": function (e: any) {
          markCanvasDirty(e);

          const obj = e?.target;
          if (obj?.memoElementType !== "qr") return;
          if (!obj?.qrConfig) return;
          if (obj?.__updatingQr) return;

          // `object:modified` fires for move/rotate too; only regenerate on scaling.
          const action = e?.transform?.action;
          const isScaling =
            typeof action === "string" &&
            (action === "scale" || action === "scaleX" || action === "scaleY");
          if (!isScaling) return;
          // fire and forget
          imageEditorTools.updateQrCodeObject({ obj, config: obj.qrConfig });
        },
      });

      suppressDirtyRef.current = false;
      setIsCanvasReady(true);
    };

    suppressDirtyRef.current = params.paper !== "new";

    console.log("Initializing fabric canvas...", canvasRef.current);
    initFabric();
    window.addEventListener("keydown", handleRotationSnapKeyDown);
    window.addEventListener("keyup", handleRotationSnapKeyUp);
    window.addEventListener("blur", handleRotationSnapBlur);
    registerClarityIfNeeded();
    if (params.paper === "new") {
      suppressDirtyRef.current = false;
    }

    return () => {
      window.removeEventListener("keydown", handleRotationSnapKeyDown);
      window.removeEventListener("keyup", handleRotationSnapKeyUp);
      window.removeEventListener("blur", handleRotationSnapBlur);
      setIsCanvasReady(false);
      imageEditorTools.disposeFabric();
    };
  }, []);

  const loadSelectedImage = async () => {
    const canvas = fabricRef.current;
    imageEditorTools.setIsLoadingImageData(true);
    try {
      registerClarityIfNeeded();
      registerEpdImageAdjustmentsIfNeeded();
      if (initialState) {
        await loadCanvasFromJson({
          fabricCanvas: fabricRef.current,
          data: initialState.dataEditable,
        });
        if (canvas !== fabricRef.current) return;
        if (canvas.getObjects().length === 1) {
          imageEditorTools.setCurrentObjectActive();
        }
      } else {
        let source: File | string = image;
        if (shareId) {
          const attachment = getShareTargetPayload(shareId)?.images?.[0];
          if (!attachment) throw new Error("Shared photo unavailable");
          source = await getSharedPhoto(attachment);
          if (canvas !== fabricRef.current) return;
        }
        const loadedImage = await imageEditorTools.importPhoto(source);
        if (canvas !== fabricRef.current) return;
        if (!loadedImage) {
          throw new Error("Image could not be loaded.");
        }

        imageEditorTools.setCurrentObjectActive();
      }
      loadedImageRef.current = selectedSource;
      imageEditorTools.setImageLoadError(null);
      onSourceReady?.();
    } catch (err) {
      if (canvas !== fabricRef.current) return;
      imageEditorTools.setImageLoadError(photoImportError);
      onSourceReady?.(err instanceof Error ? err : new Error("Loading failed"));
      console.error("Failed to load image in editor", err);
    } finally {
      if (canvas === fabricRef.current) imageEditorTools.setIsLoadingImageData(false);
    }
  };

  useEffect(() => {
    if (!isCanvasReady || !selectedSource || loadedImageRef.current === selectedSource) return;
    void loadSelectedImage();
  }, [isCanvasReady, selectedSource]);

  useEffect(() => {
    window.addEventListener("paste", imageEditorTools.handlePasteAnywhere);
    window.addEventListener(
      "dragover",
      imageEditorTools.handleDragOverAnywhere,
    );
    window.addEventListener("drop", imageEditorTools.handleDropAnywhere);
    return () => {
      window.removeEventListener("paste", imageEditorTools.handlePasteAnywhere);
      window.removeEventListener(
        "dragover",
        imageEditorTools.handleDragOverAnywhere,
      );
      window.removeEventListener("drop", imageEditorTools.handleDropAnywhere);
    };
  }, []);

  React.useEffect(() => {
    /* const handleResize = () => {
      console.log("handleResize", wrapperRef?.current?.offsetWidth);

      imageEditorTools.resizeCanvas({});
      setPageWidth(wrapperRef?.current?.offsetWidth);
    };
    handleResize();
    window.addEventListener("resize", handleResize); */

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        imageEditorTools.resizeCanvas({});
        setPageWidth(wrapperRef?.current?.offsetWidth);
      }
    });

    ro.observe(wrapperRef?.current);
    return () => ro.disconnect();
  }, []);

  const containerRef = React.useRef(null);

  const handleClickOutside = (event) => {
    if (containerRef.current && !containerRef.current.contains(event.target)) {
      imageEditorTools.discardSelect();
    }
  };

  useEffect(() => {
    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const refreshPreview = React.useCallback(async () => {
    if (imageEditorToolsRef.current.isLoadingImageData) return;

    if (isPreviewRefreshingRef.current) {
      pendingPreviewRefreshRef.current = true;
      return;
    }

    isPreviewRefreshingRef.current = true;
    setIsPreviewRefreshing(true);
    try {
      do {
        pendingPreviewRefreshRef.current = false;
        await imageEditorToolsRef.current.openPreviewImage(true);
      } while (
        pendingPreviewRefreshRef.current &&
        !imageEditorToolsRef.current.isLoadingImageData
      );
    } finally {
      isPreviewRefreshingRef.current = false;
      setIsPreviewRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!preview) {
      lastPreviewDitheringSettingsRef.current = previewDitheringSettings;
      return;
    }

    if (lastPreviewDitheringSettingsRef.current === previewDitheringSettings) {
      return;
    }

    lastPreviewDitheringSettingsRef.current = previewDitheringSettings;
    const timeout = window.setTimeout(() => {
      void refreshPreview();
    }, 350);

    return () => window.clearTimeout(timeout);
  }, [preview, previewDitheringSettings, refreshPreview]);

  return (
    <>
      {imageEditorTools.imageLoadError && (
        <div role="alert">
          <p>{t(imageEditorTools.imageLoadError)}</p>
          <Button
            type="button"
            disabled={imageEditorTools.isLoadingImageData}
            onClick={selectedSource ? loadSelectedImage : loadeImageData}
          >
            <Trans>Try again</Trans>
          </Button>
        </div>
      )}
      {preview && (
        <Modal
          modalHeading={<Trans>Preview</Trans>}
          primaryButtonText={<Trans>Back</Trans>}
          onRequestClose={() => setPreview(false)}
          onRequestSubmit={() => setPreview(false)}
          kind="fullscreen"
          kindMobile="fullscreen"
          className="force-darkmode"
          overscrollBehavior="inside"
          open
        >
          <Preview
            previewImage={previewImage}
            previewImageRef={previewImageRef}
            ditheringSettings={previewDitheringSettings}
            previewDebugInfo={previewDebugInfo}
            isDebug={isDebug}
            isRefreshingPreview={isPreviewRefreshing}
            onDitheringSettingsChange={setPreviewDitheringSettings}
            onRefreshPreview={refreshPreview}
          />
        </Modal>
      )}

      <div className={styles.editor}>
        <div className={styles.outerWrapper}>
          <div
            className={styles.wrapper}
            ref={wrapperRef}
            //style={{ aspectRatio: `${size.width} /${size.height}` }}
          >
            <div
              className={styles.canvasWrapper}
              // style={{ transform: `scale(${scale})` }}
            >
              {/* Fabric owns the backing dimensions; React updates would clear the bitmap. */}
              <canvas
                ref={canvasRef}
                className={`${styles.canvas} ${styles[lut]}`}
                // onChange={updateImage}
              />
            </div>

            {imageEditorTools.activeObject && !preview && (
              <Button
                className={styles.activeObjectDelete}
                onClick={imageEditorTools.discardSelect}
                //kind="ghost"
                icon={<FontAwesomeIcon icon={faCheck} />}
                iconReverse
              >
                <Trans>Done</Trans>
              </Button>
            )}
          </div>
        </div>

        <div className={isDebug ? styles.debugPreview : styles.preview}>
          <canvas
            className={styles.renderCanvas}
            ref={renderCanvasRef}
            id="renderCanvas"
            height={size.width > size.height ? size.height : size.width}
            width={size.width > size.height ? size.width : size.height}
          />
          <canvas
            ref={previewCanvasRef}
            id="previewCanvas"
            height={size.height}
            width={size.width}
          />
        </div>
      </div>
    </>
  );
};

export default Editor;
