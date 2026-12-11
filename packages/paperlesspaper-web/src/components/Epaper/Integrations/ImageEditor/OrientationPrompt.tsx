import React from "react";
import { Modal } from "@progressiveui/react";
import { Trans, useTranslation } from "react-i18next";
import type { Orientation } from "./useLastPhotoOrientation";
import styles from "./styles.module.scss";

export default function OrientationPrompt({
  current,
  image,
  batch,
  onChoose,
}: {
  current: Orientation;
  image: string;
  batch?: boolean;
  onChoose: (choice: Orientation) => void;
}) {
  const { t } = useTranslation();
  const landscape = current === "landscape";
  return (
    <Modal
      open
      inPortal
      className="force-darkmode"
      modalAriaLabel={t("Canvas orientation")}
      selectorPrimaryFocus="#primaryButton"
      modalHeading={<Trans>Canvas orientation</Trans>}
      width="narrow"
      kindMobile="dialog"
      primaryButtonText={
        landscape ? (
          <Trans>Switch to portrait</Trans>
        ) : (
          <Trans>Switch to landscape</Trans>
        )
      }
      secondaryButtonText={
        landscape ? <Trans>Keep landscape</Trans> : <Trans>Keep portrait</Trans>
      }
      onRequestSubmit={() => onChoose(landscape ? "portrait" : "landscape")}
      onRequestClose={() => onChoose(current)}
      onSecondarySubmit={() => onChoose(current)}
    >
      <div className={styles.orientationPrompt}>
        <img src={image} alt="" />
        <p>
          {batch ? (
            <Trans>
              Some photos have a different orientation. Switch the canvas for
              this batch?
            </Trans>
          ) : landscape ? (
            <Trans>
              This photo is portrait. Switch the canvas to portrait?
            </Trans>
          ) : (
            <Trans>
              This photo is landscape. Switch the canvas to landscape?
            </Trans>
          )}
        </p>
      </div>
    </Modal>
  );
}
