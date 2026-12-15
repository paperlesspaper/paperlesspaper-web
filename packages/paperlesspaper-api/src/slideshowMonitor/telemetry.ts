import { normalizeTimestamp } from "../utils/normalizeTimestamp";

export const iso = (value: unknown) => {
  const ms = normalizeTimestamp(value);
  return ms !== null && ms > 0 ? new Date(ms).toISOString() : null;
};

// Whitelist fields: never return raw IoT responses, image URLs, settings or errors.
export function safeTelemetry(raw: any) {
  return {
    nextDeviceSync: iso(raw?.nextDeviceSync),
    lastReachableAt: iso(raw?.lastReachableAgo),
    fileVersion: iso(raw?.fileVersion),
    pictureSynced:
      typeof raw?.pictureSynced === "boolean" ? raw.pictureSynced : null,
  };
}

// Only the monitor reads these observations. Scheduling, authorization and
// uploads must always fetch their own live status.
const MAX_AGE_MS = 4 * 60_000;
const MAX_DEVICES = 10_000;
const observations = new Map<
  string,
  {
    assignment: string;
    requestedAt: number;
    telemetry: ReturnType<typeof safeTelemetry>;
  }
>();

type Frame = {
  _id: unknown;
  deviceId?: string;
  organization?: unknown;
  paper?: unknown;
  updatedAt?: Date;
  meta?: Record<string, any>;
};

const assignment = (frame: Frame) =>
  JSON.stringify([
    frame.deviceId,
    frame.organization,
    frame.paper,
    frame.updatedAt,
  ]);

export function recordTelemetry(
  frame: Frame,
  raw: unknown,
  requestedAt: number
) {
  const id = String(frame._id);
  const previous = observations.get(id);
  if (previous && previous.requestedAt > requestedAt) return;
  observations.delete(id);
  const telemetry = safeTelemetry(raw);
  if (
    !telemetry.pictureSynced ||
    !telemetry.fileVersion ||
    !telemetry.lastReachableAt ||
    !telemetry.nextDeviceSync
  )
    return;

  if (observations.size >= MAX_DEVICES) {
    observations.delete(observations.keys().next().value!);
  }
  observations.set(id, {
    assignment: assignment(frame),
    requestedAt,
    telemetry,
  });
}

export function recentTelemetry(
  frame: Frame,
  logs: { startedAt: Date; finishedAt?: Date | null; status: string }[]
) {
  const observation = observations.get(String(frame._id));
  if (!observation || observation.assignment !== assignment(frame)) return;
  const { requestedAt, telemetry } = observation;
  const now = Date.now();
  if (now < requestedAt || now - requestedAt >= MAX_AGE_MS) return;

  // A preparation can be due earlier than the device's latest prediction.
  const claim = frame.meta?.paperCronjobSync;
  if (
    claim?.status === "processing" ||
    (claim?.status === "pending" &&
      (normalizeTimestamp(claim.nextDeviceSync) ?? 0) <= now) ||
    (normalizeTimestamp(telemetry.nextDeviceSync) ?? 0) <= now
  )
    return;

  // An upload may start or complete while the status request is in flight.
  if (
    logs.some(
      (log) =>
        log.status === "started" ||
        (normalizeTimestamp(log.startedAt) ?? Infinity) >= requestedAt ||
        (normalizeTimestamp(log.finishedAt) ?? Infinity) >= requestedAt
    )
  )
    return;
  return telemetry;
}
