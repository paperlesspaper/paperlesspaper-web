import { beforeEach, afterEach, expect, it, vi } from "vitest";
import express from "express";
import { Types } from "mongoose";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  devices: vi.fn(),
  papers: vi.fn(),
  status: vi.fn(),
  sources: vi.fn(),
  logs: vi.fn(),
  token: vi.fn(),
}));
vi.mock("@internetderdinge/api", () => ({
  Device: {
    aggregate: () => ({ option: mocks.aggregate }),
    updateOne: async () => ({ matchedCount: 1 }),
  },
  devicesService: {
    queryDevicesByUser: mocks.devices,
    populateDeviceStatus: mocks.status,
  },
  getAuth0Token: mocks.token,
}));
vi.mock("../../src/papers/papers.service.ts", () => ({
  default: { getByIds: mocks.papers },
}));
vi.mock("../../src/papers/papers.model", () => ({
  default: {
    collection: { name: "papers" },
    find: () => ({
      select: () => ({ lean: () => ({ maxTimeMS: mocks.sources }) }),
    }),
  },
}));
vi.mock("../../src/devicesLogs/devicesLogs.model", () => ({
  default: {
    find: () => ({
      sort: () => ({
        limit: () => ({
          select: () => ({ lean: () => ({ maxTimeMS: mocks.logs }) }),
        }),
      }),
    }),
  },
}));
vi.mock("../../src/cronjobs/deviceUpdateSchedule.cronjob", () => ({
  getAllowedIntervals: () => [],
}));

import {
  authorizedMonitor,
  safeAttempt,
  slideshowSnapshot,
} from "../../src/slideshowMonitor/snapshot";
import {
  recordTelemetry,
  safeTelemetry,
} from "../../src/slideshowMonitor/telemetry";
import { cronjobPapers } from "../../src/cronjobs/papers.cronjob";
import router from "../../src/slideshowMonitor/route";
const secret = "s".repeat(40);
const app = express().use(router);
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SLIDESHOW_MONITOR_TOKEN", secret);
  vi.stubEnv("IOT_API_URL_EPAPER", "https://iot.example/");
  mocks.aggregate.mockResolvedValue([]);
  mocks.sources.mockResolvedValue([{ _id: "a".repeat(24) }]);
  mocks.logs.mockResolvedValue([]);
  mocks.token.mockResolvedValue("upstream-secret");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("fails closed for absent or weak secrets and wrong credentials", () => {
  expect(authorizedMonitor(`Bearer ${secret}`)).toBe(true);
  expect(authorizedMonitor(`Bearer wrong`)).toBe(false);
  expect(authorizedMonitor(undefined)).toBe(false);
  expect(authorizedMonitor("Bearer short", "short")).toBe(false);
  expect(authorizedMonitor(`Bearer ${secret}`, "")).toBe(false);
});
it("exposes only normalized evidence, never raw status, settings or error bodies", () => {
  expect(
    safeTelemetry({
      nextDeviceSync: "1793448000",
      fileVersion: 1793448000000,
      pictureSynced: true,
      password: "hidden",
      lastReachableAgo: null,
    })
  ).toEqual({
    nextDeviceSync: "2026-10-31T12:00:00.000Z",
    fileVersion: "2026-10-31T12:00:00.000Z",
    lastReachableAt: null,
    pictureSynced: true,
  });
  const serialized = JSON.stringify(
    safeAttempt({
      attemptId: "a",
      trigger: "cronjob-slideshow",
      status: "skipped",
      reason: "similarity-threshold-met",
      triggerMetadata: { sourcePaperId: "source", token: "secret" },
      iotResponse: { token: "secret" },
      failures: [{ url: "secret" }],
    })
  );
  expect(serialized).not.toContain("secret");
  expect(JSON.parse(serialized).identical).toBe(true);
});
it("protects the fleet inventory and validates pagination before touching the database", async () => {
  expect((await request(app).get("/slideshows")).status).toBe(401);
  expect(
    (
      await request(app)
        .get("/slideshows?after=bad")
        .set("Authorization", `Bearer ${secret}`)
    ).status
  ).toBe(400);
  expect(mocks.aggregate).not.toHaveBeenCalled();
  const response = await request(app)
    .get("/slideshows")
    .set("Authorization", `Bearer ${secret}`);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    schemaVersion: 1,
    results: [],
    nextCursor: null,
  });
  expect(response.headers["cache-control"]).toBe("no-store");
});
it("returns errors as errors instead of an empty healthy inventory", async () => {
  mocks.aggregate.mockRejectedValue(new Error("database-password-secret"));
  const response = await request(app)
    .get("/slideshows")
    .set("Authorization", `Bearer ${secret}`);
  expect(response.status).toBe(503);
  expect(response.text).not.toContain("secret");
});
it("pages assigned frames and reports upstream failure as unknown telemetry", async () => {
  mocks.aggregate.mockResolvedValue(
    Array.from({ length: 21 }, (_, i) => ({
      _id: i.toString(16).padStart(24, "0"),
      deviceId: `epd7-${i}`,
      paper: "b".repeat(24),
      organization: "org",
      meta: { sleepTime: 600 },
      slideshow: {
        organization: "org",
        meta: { selectedPapers: { ["a".repeat(24)]: true } },
      },
    }))
  );
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("secret")));
  const result = await slideshowSnapshot();
  expect(result.results).toHaveLength(20);
  expect(result.nextCursor).toBe((19).toString(16).padStart(24, "0"));
  expect(result.results[0].telemetry.nextDeviceSync).toBe(null);
  expect(result.results[0].sourceIds).toEqual(["a".repeat(24)]);
  expect(JSON.stringify(result)).not.toContain("secret");
});

it.each([
  [7200, 300],
  [7201, 600],
  [28800, 600],
  [28801, 900],
  [86400, 1500],
  [undefined, 300],
])(
  "exports the same preparation policy for interval %s to the monitor",
  async (interval, seconds) => {
    mocks.aggregate.mockResolvedValue([
      {
        _id: "c".repeat(24),
        deviceId: "epd7-policy-test",
        paper: "b".repeat(24),
        organization: "org",
        meta: { sleepTime: interval },
        slideshow: {
          organization: "org",
          meta: { selectedPapers: { ["a".repeat(24)]: true } },
        },
      },
    ]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unavailable")));
    const result = await slideshowSnapshot();
    expect(result.results[0].preparationAheadSeconds).toBe(seconds);
  }
);

const frame = () => ({
  _id: new Types.ObjectId(),
  deviceId: "epd7-test",
  paper: "b".repeat(24),
  organization: "org",
  updatedAt: new Date(Date.now() - 60_000),
  meta: { sleepTime: 7200 },
  slideshow: {
    organization: "org",
    meta: { selectedPapers: { ["a".repeat(24)]: true } },
  },
});

const synced = () => ({
  lastReachableAgo: Date.now() - 1000,
  fileVersion: Date.now() - 2000,
  nextDeviceSync: Date.now() + 2 * 3600_000,
  pictureSynced: true,
  token: "secret",
});

it("takes 15 live readings for 15 worker runs and 30 monitor scans of an idle frame", async () => {
  vi.useFakeTimers();
  const device = frame();
  const status = synced();
  mocks.devices.mockResolvedValue({ results: [device] });
  mocks.papers.mockResolvedValue([
    { ...device.slideshow, _id: device.paper, kind: "slides" },
  ]);
  mocks.status.mockResolvedValue(status);
  mocks.aggregate.mockResolvedValue([device]);
  mocks.logs.mockResolvedValue([
    {
      status: "uploaded",
      startedAt: new Date(Date.now() - 3000),
      finishedAt: new Date(Date.now() - 2000),
    },
  ]);
  const fetchStatus = vi.fn();
  vi.stubGlobal("fetch", fetchStatus);
  for (let run = 0; run < 15; run++) {
    expect((await cronjobPapers({})).meta.errors).toEqual([]);
    for (let scan = 0; scan < 2; scan++) {
      const result = await slideshowSnapshot();
      expect(result.statusReads).toEqual({ reused: 1, requested: 0 });
      expect(result.results[0].telemetry).toEqual(safeTelemetry(status));
      expect(JSON.stringify(result)).not.toContain("secret");
      vi.advanceTimersByTime(120_000);
    }
  }
  expect(mocks.status).toHaveBeenCalledTimes(15);
  expect(fetchStatus).not.toHaveBeenCalled();
  // Stopping the worker must not leave the monitor serving a stale reading.
  fetchStatus.mockRejectedValue(new Error("unavailable"));
  expect((await slideshowSnapshot()).results[0].telemetry).toEqual(
    safeTelemetry(null)
  );
  expect(fetchStatus).toHaveBeenCalledOnce();
});

it.each([
  "pending",
  "missing",
  "failed",
  "due",
  "earlier claim",
  "processing",
  "reassigned",
  "updated",
  "uploading",
  "uploaded",
])(
  "gets live evidence instead of reusing a worker reading when %s",
  async (reason) => {
    vi.useFakeTimers();
    const device = frame();
    const status = synced();
    const start = Date.now();
    recordTelemetry(device, status, start - 1000);
    mocks.aggregate.mockResolvedValue([device]);
    expect((await slideshowSnapshot()).statusReads.reused).toBe(1);
    if (reason === "pending") status.pictureSynced = false;
    if (reason === "missing") status.fileVersion = 0;
    if (reason === "due") status.nextDeviceSync = start + 60_000;
    recordTelemetry(device, reason === "failed" ? null : status, start);
    vi.advanceTimersByTime(60_000);
    const claim = {
      status: reason === "processing" ? "processing" : "pending",
      nextDeviceSync: Date.now(),
    };
    if (reason === "earlier claim" || reason === "processing") {
      Object.assign(device.meta, { paperCronjobSync: claim });
    }
    if (reason === "reassigned") device.organization = "other";
    if (reason === "updated") device.updatedAt = new Date();
    if (reason === "uploading" || reason === "uploaded") {
      mocks.logs.mockResolvedValue([
        {
          status: reason === "uploading" ? "started" : "uploaded",
          startedAt: new Date(start - 1000),
          finishedAt: reason === "uploaded" ? new Date() : null,
        },
      ]);
    }
    const live = synced();
    const fetchStatus = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => live });
    vi.stubGlobal("fetch", fetchStatus);
    const result = await slideshowSnapshot();
    expect(result.results[0].telemetry).toEqual(safeTelemetry(live));
    expect(result.statusReads).toEqual({ reused: 0, requested: 1 });
    expect(fetchStatus).toHaveBeenCalledOnce();
  }
);

it("reports unknown telemetry on failed authentication even with a recent reading", async () => {
  const device = frame();
  recordTelemetry(device, synced(), Date.now());
  mocks.aggregate.mockResolvedValue([device]);
  mocks.token.mockRejectedValue(new Error("unavailable"));
  expect((await slideshowSnapshot()).results[0].telemetry).toEqual(
    safeTelemetry(null)
  );
});
