import { isPhotoCandidate, photoImportError } from "helpers/photoFile";
import { faImage } from "@fortawesome/pro-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import React from "react";
import { useTranslation } from "react-i18next";
import styles from "./addImage.module.scss";
import EditorButton from "./EditorButton";
import { Trans } from "react-i18next";
import { useImageEditorContext } from "./ImageEditor";

export default function AddImage() {
  const { fabricRef, imageEditorTools }: any = useImageEditorContext();
  const hiddenFileInput = React.useRef<HTMLInputElement | null>(null);
  const { t } = useTranslation();

  const addPhoto = () => {
    hiddenFileInput.current?.click();
  };

  const addImage = async (e) => {
    // Guard against non-image uploads
    const file = e.target?.files?.[0];
    if (!file) return;

    if (!isPhotoCandidate(file.type)) {
      window.alert(t(photoImportError));
      e.target.value = "";
      return;
    }

    if (!fabricRef.current) return;

    e.target.value = "";
    try {
      await imageEditorTools.importPhoto(file);
    } catch (error) {
      console.error("Could not import photo", error);
      window.alert(t(photoImportError));
    }
  };

  return (
    <>
      <input
        id="uploader"
        type="file"
        className={styles.hiddenFileInput}
        accept="image/*"
        onChange={addImage}
        ref={hiddenFileInput}
      />
      <EditorButton
        id="addImage"
        text={<Trans>Photo</Trans>}
        onClick={addPhoto}
        kind="secondary"
        icon={<FontAwesomeIcon icon={faImage} />}
      />
    </>
  );
}
