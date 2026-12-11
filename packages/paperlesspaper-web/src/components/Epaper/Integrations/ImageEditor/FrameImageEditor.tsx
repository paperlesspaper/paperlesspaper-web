import React from "react";
import { useParams } from "react-router-dom";
import { Trans } from "react-i18next";
import OverlayLoading from "components/OverlayLoading";
import ImageEditor from "./ImageEditor";
import { useLastPhotoOrientation } from "./useLastPhotoOrientation";

export default function FrameImageEditor() {
  const { paper } = useParams();
  const { orientation, loading, deviceId } = useLastPhotoOrientation(
    paper === "new"
  );
  if (loading)
    return (
      <OverlayLoading description={<Trans>Loading...</Trans>} fullscreen />
    );
  return (
    <ImageEditor
      key={`${deviceId}-${paper}`}
      initialOrientation={orientation}
    />
  );
}
