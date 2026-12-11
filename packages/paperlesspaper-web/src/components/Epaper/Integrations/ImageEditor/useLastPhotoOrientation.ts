import { useParams } from "react-router-dom";
import { papersApi } from "ducks/ePaper/papersApi";
import { useActiveUserDevice } from "helpers/useUsers";

export type Orientation = "portrait" | "landscape";

export function photoOrientation(width?: number, height?: number) {
  if (!width || !height || width === height) return undefined;
  return width > height ? "landscape" : "portrait";
}

export function useLastPhotoOrientation(enabled = true) {
  const { entry, kind } = useParams();
  const device = useActiveUserDevice();
  const deviceId = kind === "device" ? entry : device.data?.id;
  const hasDevice = Boolean(deviceId && deviceId !== "new");
  const history = papersApi.useGetAllPapersQuery(
    {
      queryOptions: {
        deviceId,
        orientedImagesOnly: "true",
        sortBy: "updatedAt:desc",
        limit: 1,
      },
    },
    { skip: !enabled || !hasDevice }
  );
  const loading =
    enabled &&
    (device.isLoading || (hasDevice && !history.currentData && !history.isError));
  const last = history.currentData?.find(
    (paper) =>
      paper.kind === "image" &&
      ["portrait", "landscape"].includes(paper.meta?.orientation)
  );
  const orientation: Orientation = last?.meta.orientation || (device.data?.meta?.orientation === "landscape" ? "landscape" : "portrait");
  return { orientation, loading, deviceId };
}
