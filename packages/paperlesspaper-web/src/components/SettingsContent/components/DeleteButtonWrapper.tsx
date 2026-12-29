import React from "react";
import { useIsDesktop } from "@internetderdinge/web";
import styles from "../styles.module.scss";
import { useSettingsContent } from "../SettingsContentContext";
import DeleteModalSettings from "./DeleteModalSettings";

export const DeleteButtonWrapper = (props: any) => {
  const { additionalHeader, customDelete, deleteBelowForm, urlId, hideDelete } =
    useSettingsContent();
  const isDesktop = useIsDesktop();
  const showDelete =
    urlId !== "new" && !hideDelete && (!isDesktop || deleteBelowForm);

  if (!additionalHeader && !showDelete) return null;

  return (
    <div className={styles.deleteButtonWrapper}>
      {additionalHeader}
      {customDelete ? (
        customDelete
      ) : showDelete ? (
        <div className={styles.deleteButtonWrapperTitle}>
          <DeleteModalSettings {...props} />
        </div>
      ) : null}
    </div>
  );
};
