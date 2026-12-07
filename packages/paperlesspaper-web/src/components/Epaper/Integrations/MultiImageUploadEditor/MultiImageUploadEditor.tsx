import React from "react";
import useAccount from "helpers/useAccount";
import { dismissUploadNotice, recordSuccessfulUpload } from "helpers/uploadNotice";
import {
  Button,
  Callout,
  Modal,
  Select,
  SelectItem,
} from "@progressiveui/react";
import { Trans, useTranslation } from "react-i18next";
import { useHistory, useLocation, useParams } from "react-router-dom";
import { v4 as uuidv4 } from "uuid";
import OverlayLoading from "components/OverlayLoading";
import { devicesApi } from "ducks/devices";
import { papersApi } from "ducks/ePaper/papersApi";
import { useActiveUserDevice } from "helpers/useUsers";
import {
  prepareImageFileSourcesForEditor,
  prepareImageUrlForEditor,
} from "../ImageEditor/imageDataUrl";
import ImageEditor, {
  ImageEditorHandle,
  ImageEditorState,
} from "../ImageEditor/ImageEditor";
import useQs from "helpers/useQs";
import {
  getShareTargetImageDataUrl,
  getShareTargetPayload,
} from "helpers/shareTarget";

import ImageUploadCarousel from "./ImageUploadCarousel";
import styles from "./multiImageUploadEditor.module.scss";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faImages } from "@fortawesome/pro-solid-svg-icons";

import { photoOrientation, useLastPhotoOrientation, type Orientation } from "../ImageEditor/useLastPhotoOrientation";
import OrientationPrompt from "../ImageEditor/OrientationPrompt";

type EditorParams = {
  organization: string;
  page: string;
  entry: string;
};

export type SelectedImage = {
  id: string;
  fileName: string;
  imageUrl: string;
  aspect?: Orientation;
  orientation?: Orientation;
  editorState?: ImageEditorState;
  status?: "pending" | "uploading" | "failed" | "uploaded";
};

export default function MultiImageUploadEditor() {
  const history = useHistory();
  const accountId = useAccount().user?.sub;
  const location = useLocation();
  const params = useParams<EditorParams>();
  const { shareTargetId } = useQs();
  const { t } = useTranslation();
  const activeUserDevices = useActiveUserDevice();

  const devices = devicesApi.useGetAllDevicesQuery(
    { organizationId: params.organization },
    { skip: !params.organization || Boolean(activeUserDevices.data?.id) }
  );
  const [uploadErrors, setUploadErrors] = React.useState<
    Record<string, string>
  >({});
  const [preparationErrors, setPreparationErrors] = React.useState<string[]>(
    []
  );
  const [isPreparingImages, setIsPreparingImages] = React.useState(false);
  const operationInProgress = React.useRef(false);
  const createdPaperIds = React.useRef<Record<string, string>>({});
  const [updatePaper] = papersApi.useUpdateSinglePapersMutation();
  const [createPaper] = papersApi.useCreateSinglePapersMutation();
  const [uploadSingleImage] = papersApi.useUploadSingleImageMutation();

  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const editorRef = React.useRef<ImageEditorHandle | null>(null);
  const pendingEditor = React.useRef<{
    resolve: () => void;
    reject: (error: Error) => void;
  } | null>(null);
  const mounted = React.useRef(true);
  const [activeEditor, setActiveEditor] = React.useState<{
    id: string;
    mode: "edit" | "upload";
  } | null>(null);
  const [isUploading, setIsUploading] = React.useState(false);
  const [progress, setProgress] = React.useState({
    current: 0,
    total: 0,
    name: "",
  });
  const [selectedImages, setSelectedImages] = React.useState<SelectedImage[]>(
    []
  );

  const [currentImageId, setCurrentImageId] = React.useState<string | null>(
    null
  );

  const historyOrientation = useLastPhotoOrientation();
  const [pendingImages, setPendingImages] = React.useState<SelectedImage[]>([]);
  const mismatch = pendingImages.find((image) =>
    image.aspect && image.aspect !== historyOrientation.orientation
  );
  const confirmBatch = React.useCallback((orientation: Orientation) => {
    setSelectedImages((previous) => [
      ...previous,
      ...pendingImages.map((image) => ({ ...image, orientation })),
    ]);
    setPendingImages([]);
  }, [pendingImages]);

  React.useEffect(() => {
    if (pendingImages.length && !historyOrientation.loading && !mismatch) {
      confirmBatch(historyOrientation.orientation);
    }
  }, [pendingImages, mismatch, historyOrientation.loading, historyOrientation.orientation, confirmBatch]);

  const isBusy = isUploading || isPreparingImages || pendingImages.length > 0;
  const remainingImages = selectedImages.filter(
    (image) => image.status !== "uploaded"
  );
  const editorImage = selectedImages.find(
    (image) => image.id === activeEditor?.id
  );
  const onEditorReady = React.useCallback((error?: Error) => {
    const pending = pendingEditor.current;
    if (!pending) return;
    pendingEditor.current = null;
    if (error) pending.reject(error);
    else pending.resolve();
  }, []);

  const closeEditor = () => {
    const editorState = editorRef.current?.getEditorState();
    if (editorState) {
      setSelectedImages((previous) =>
        previous.map((image) =>
          image.id === activeEditor?.id ? { ...image, editorState } : image
        )
      );
    }
    setActiveEditor(null);
  };

  const exportSelectedImage = async (image: SelectedImage) => {
    let timer: ReturnType<typeof setTimeout>;
    try {
      await new Promise<void>((resolve, reject) => {
        pendingEditor.current = { resolve, reject };
        timer = setTimeout(() => {
          pendingEditor.current = null;
          reject(new Error("Image editor timed out"));
        }, 35_000);
        setActiveEditor({ id: image.id, mode: "upload" });
      });
      const data = await editorRef.current?.exportImageData();
      if (!data) throw new Error("Image editor is not ready");
      return data;
    } finally {
      clearTimeout(timer);
      pendingEditor.current = null;
      setActiveEditor(null);
    }
  };

  const overviewUrl = `/${params.organization}/${params.page}/device/${params.entry}`;

  const openPicker = () => {
    if (!operationInProgress.current && !activeEditor)
      inputRef.current?.click();
  };

  const selectDevice = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const device = devices.data?.find((item) => item.id === event.target.value);
    if (!device) return;
    const query = new URLSearchParams(location.search);
    query.set("frameKind", device.kind);
    history.replace({
      pathname: `/${params.organization}/${params.page}/device/${device.id}/new/image-multi-upload`,
      search: `?${query.toString()}`,
    });
  };

  const uploadImagesAsNewPapers = async () => {
    if (
      operationInProgress.current ||
      activeEditor ||
      !activeUserDevices.data?.id ||
      remainingImages.length === 0
    )
      return;

    operationInProgress.current = true;
    dismissUploadNotice(accountId);
    setIsUploading(true);
    setUploadErrors({});
    const failedImages: Record<string, string> = {};

    try {
      for (const [index, selectedImage] of remainingImages.entries()) {
        if (!mounted.current) break;
        setProgress({
          current: index + 1,
          total: remainingImages.length,
          name: selectedImage.fileName,
        });
        setSelectedImages((previous) =>
          previous.map((image) =>
            image.id === selectedImage.id
              ? { ...image, status: "uploading" }
              : image
          )
        );
        try {
          const editorData = await exportSelectedImage(selectedImage);
          if (!mounted.current) break;

          const values = {
            organization: params.organization,
            kind: "image",
            name: selectedImage.fileName,
            deviceId: activeUserDevices.data.id,
            meta: {
              id: uuidv4(),
              lut: "default",
              ...editorData.meta,
              frameKind: activeUserDevices.data.kind,
            },
          };
          let paperId = createdPaperIds.current[selectedImage.id];
          if (paperId) {
            await updatePaper({ id: paperId, values }).unwrap();
          } else {
            const paper = await createPaper({ values }).unwrap();
            if (!paper?.id) throw new Error("Could not create image");
            paperId = paper.id;
            createdPaperIds.current[selectedImage.id] = paperId;
          }

          const formData = new FormData();
          formData.append(
            "picture",
            editorData.dataDirect,
            selectedImage.fileName
          );
          formData.append(
            "picture",
            editorData.dataOriginal,
            selectedImage.fileName
          );
          formData.append("pictureEditable", editorData.dataEditable);

          await uploadSingleImage({
            id: paperId,
            body: formData,
            deviceId: activeUserDevices.data.id,
          }).unwrap();

          recordSuccessfulUpload(accountId, {
            organization: params.organization,
            frameIds: [activeUserDevices.data.id],
            addedToSlideshow: false,
          });

          // Keep the result in selection order, but release the image and editor data.
          delete createdPaperIds.current[selectedImage.id];
          setSelectedImages((previous) =>
            previous.map((image) =>
              image.id === selectedImage.id
                ? {
                    ...image,
                    status: "uploaded",
                    imageUrl: "",
                    editorState: undefined,
                  }
                : image
            )
          );
        } catch (error) {
          console.error(
            "Multi image upload failed",
            selectedImage.fileName,
            error
          );
          failedImages[selectedImage.id] = selectedImage.fileName;
          setSelectedImages((previous) =>
            previous.map((image) =>
              image.id === selectedImage.id
                ? { ...image, status: "failed" }
                : image
            )
          );
          setUploadErrors({ ...failedImages });
        }
      }

      setUploadErrors(failedImages);
      if (Object.keys(failedImages).length)
        setCurrentImageId(Object.keys(failedImages)[0]);
      if (
        mounted.current &&
        Object.keys(failedImages).length === 0 &&
        preparationErrors.length === 0
      )
        history.push(overviewUrl);
    } finally {
      operationInProgress.current = false;
      setIsUploading(false);
    }
  };

  const onFilesSelected = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    // Reset before awaiting so selecting the same file again always fires change.
    input.value = "";
    if (!files.length || operationInProgress.current) return;

    operationInProgress.current = true;
    setIsPreparingImages(true);
    setPreparationErrors([]);
    const nextSelected: SelectedImage[] = [];
    const failedFiles: string[] = [];

    try {
      // Decode one original at a time to limit peak memory use on phones.
      for (const [index, file] of files.entries()) {
        if (!mounted.current) break;
        setProgress({
          current: index + 1,
          total: files.length,
          name: file.name,
        });
        const isImage = file.type
          ? file.type.toLowerCase().startsWith("image/")
          : /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp|tiff?|svg)$/i.test(
              file.name
            );
        if (!isImage) {
          failedFiles.push(file.name);
          continue;
        }
        try {
          const source = await prepareImageFileSourcesForEditor(file);
          nextSelected.push({
            id: uuidv4(),
            fileName: file.name,
            imageUrl: source.previewUrl,
            aspect: photoOrientation(source.fullWidth, source.fullHeight),
          });
        } catch (error) {
          console.error("Could not prepare image", file.name, error);
          failedFiles.push(file.name);
        }
      }
      setPendingImages(nextSelected);
      setPreparationErrors(failedFiles);
    } finally {
      operationInProgress.current = false;
      setIsPreparingImages(false);
    }
  };

  const removeImage = (id: string) => {
    const index = selectedImages.findIndex((image) => image.id === id);
    const next = selectedImages[index + 1] || selectedImages[index - 1];
    setCurrentImageId((current) =>
      current === id ? next?.id || null : current
    );
    setUploadErrors((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    if (activeEditor?.id === id) setActiveEditor(null);
    setSelectedImages((previous) =>
      previous.filter((image) => image.id !== id)
    );
  };

  React.useEffect(() => {
    let isMounted = true;
    const payload = getShareTargetPayload(shareTargetId);
    if (!payload?.images?.length || !activeUserDevices.data?.id) return;

    operationInProgress.current = true;
    setIsPreparingImages(true);
    void (async () => {
      const sharedImages: SelectedImage[] = [];
      const failedFiles: string[] = [];
      try {
        for (const [index, image] of payload.images.entries()) {
          if (!isMounted) return;
          const fileName = image.name || "shared-image.png";
          setProgress({
            current: index + 1,
            total: payload.images.length,
            name: fileName,
          });
          try {
            const source = await prepareImageUrlForEditor({
              imageUrl: await getShareTargetImageDataUrl(image),
              mimeType: image.mimeType,
            });
            sharedImages.push({
              id: uuidv4(), fileName, imageUrl: source.previewUrl,
              aspect: photoOrientation(source.fullWidth, source.fullHeight),
            });
          } catch {
            failedFiles.push(fileName);
          }
        }
        if (!isMounted) return;
        setPendingImages(sharedImages);
        setPreparationErrors(failedFiles);
      } finally {
        if (isMounted) {
          operationInProgress.current = false;
          setIsPreparingImages(false);
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [shareTargetId, activeUserDevices.data?.id]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingEditor.current?.reject(new Error("Import closed"));
      pendingEditor.current = null;
    };
  }, []);

  return (
    <>
      {(isPreparingImages || isUploading || (pendingImages.length > 0 && historyOrientation.loading)) && (
        <OverlayLoading
          description={
            <span role="status">
              {!isUploading ? (
                <Trans>Preparing images...</Trans>
              ) : (
                <Trans>Uploading images and creating papers...</Trans>
              )}{" "}
              {progress.current}/{progress.total}: {progress.name}
            </span>
          }
          fullscreen
        />
      )}

      <Modal
        open={activeEditor?.mode !== "edit"}
        modalHeading={<Trans>Your photos</Trans>}
        className={styles.uploadModal}
        primaryButtonText={<Trans>Upload images</Trans>}
        primaryButtonDisabled={
          isBusy ||
          Boolean(activeEditor) ||
          !activeUserDevices.data?.id ||
          remainingImages.length === 0
        }
        secondaryButtonText={
          selectedImages.length ? undefined : <Trans>Add images</Trans>
        }
        kindMobile="fullscreen"
        overscrollBehavior="inside"
        onRequestClose={() => {
          if (!isBusy) history.push(overviewUrl);
        }}
        onRequestSubmit={uploadImagesAsNewPapers}
        onSecondarySubmit={() => {
          if (!isBusy && activeUserDevices.data?.id) openPicker();
        }}
      >
        <div className={styles.content}>
          <div className={styles.notices}>
            {!activeUserDevices.data?.id && (
              <Select
                id="multi-upload-device"
                labelText={<Trans>Select picture frame</Trans>}
                value=""
                onChange={selectDevice}
                disabled={devices.isLoading || isBusy}
              >
                <SelectItem value="" text={t("Select picture frame")} />
                {(devices.data || []).map((device) => (
                  <SelectItem
                    key={device.id}
                    value={device.id}
                    text={device.name || device.deviceId || device.id}
                  />
                ))}
              </Select>
            )}
            {preparationErrors.length > 0 && (
              <Callout
                kind="error"
                title={<Trans>Some images could not be loaded</Trans>}
              >
                <Trans>
                  The following files could not be read as images. Try selecting
                  them again or export them as JPEG or PNG. Other images can
                  still be uploaded.
                </Trans>
                <ul>
                  {preparationErrors.map((name, index) => (
                    <li key={index}>{name}</li>
                  ))}
                </ul>
              </Callout>
            )}
            {Object.keys(uploadErrors).length > 0 && (
              <Callout kind="error" title={<Trans>Upload failed</Trans>}>
                <Trans>
                  Some images could not be uploaded. Please try again.
                  Successfully uploaded images will not be uploaded again.
                </Trans>
                <ul>
                  {Object.entries(uploadErrors).map(([id, name]) => (
                    <li key={id}>{name}</li>
                  ))}
                </ul>
              </Callout>
            )}
          </div>
          {selectedImages.length ? (
            <ImageUploadCarousel
              images={selectedImages}
              selectedId={currentImageId}
              onSelect={setCurrentImageId}
              onEdit={(id) => {
                setCurrentImageId(id);
                setActiveEditor({ id, mode: "edit" });
              }}
              onRemove={removeImage}
              onAdd={openPicker}
              disabled={
                isBusy || Boolean(activeEditor) || !activeUserDevices.data?.id
              }
            />
          ) : (
            <div className={styles.empty}>
              <FontAwesomeIcon icon={faImages} />
              <p>
                <Trans>
                  Select your favorite photos. Each image becomes a separate
                  paper.
                </Trans>
              </p>
              <Button
                kind="primary"
                onClick={openPicker}
                disabled={isBusy || !activeUserDevices.data?.id}
              >
                <Trans>Select images</Trans>
              </Button>
            </div>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            disabled={isBusy}
            style={{ display: "none" }}
            onChange={onFilesSelected}
          />
        </div>
      </Modal>
      {mismatch && !historyOrientation.loading && (
        <OrientationPrompt
          current={historyOrientation.orientation}
          image={mismatch.imageUrl}
          batch={pendingImages.length > 1}
          onChoose={confirmBatch}
        />
      )}
      {editorImage && (
        <div
          style={
            activeEditor.mode === "upload"
              ? {
                  position: "fixed",
                  left: -10000,
                  width: 360,
                  pointerEvents: "none",
                }
              : undefined
          }
          aria-hidden={activeEditor.mode === "upload" || undefined}
        >
          <ImageEditor
            key={editorImage.id}
            ref={editorRef}
            open={activeEditor.mode === "edit"}
            inline={activeEditor.mode === "upload"}
            image={editorImage.imageUrl}
            initialOrientation={editorImage.orientation}
            initialState={editorImage.editorState}
            onSourceReady={onEditorReady}
            onRequestCloseOverride={closeEditor}
          />
        </div>
      )}
    </>
  );
}
