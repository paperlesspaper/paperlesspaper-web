import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { setupIntegrationTest } from "./testUtils";

const baseUrl = "/v1/papers";
const { getApp, getApiKey, getSeedData, recordResponse } =
  setupIntegrationTest("papers");

describe("Papers API", () => {
  it("resumes a frame's shuffle after reloading and saving stale editor settings", async () => {
    const { default: Paper } = await import("../../src/papers/papers.model");
    const { default: service } =
      await import("../../src/papers/papers.service");
    const { default: iot } =
      await import("../../src/iotdevice/iotdevice.service");
    const { organizationId, deviceObjectId, deviceId } = getSeedData()!;
    const owner = { organization: organizationId, deviceId: deviceObjectId };
    const sources = await Paper.create(
      Array.from({ length: 3 }, () => ({
        ...owner,
        kind: "calendar",
        meta: { orientation: "portrait" },
      })),
    );
    const ids = sources.map((source) => source.id);
    const settings = {
      ...owner,
      kind: "slides",
      meta: {
        order: "random",
        selectedPapers: Object.fromEntries(ids.map((id) => [id, true])),
      },
    };
    const slideshow = await Paper.create(settings);
    const frame = { _id: deviceObjectId, deviceId, kind: "epd7" };
    const advance = async () => {
      const loaded = await Paper.findById(slideshow.id);
      return (await service.updateNextSlide(loaded, frame))?.selectedRandom.key;
    };
    try {
      const upload = vi
        .spyOn(iot, "uploadSingleImage")
        .mockResolvedValue({ skippedUpload: false });
      vi.spyOn(Math, "random").mockReturnValue(0);
      expect(await advance()).toBe(ids[0]);
      expect(await advance()).toBe(ids[1]);
      const response = await request(getApp())
        .post(`${baseUrl}/${slideshow.id}`)
        .set("x-api-key", getApiKey())
        .send({ ...settings, name: "Renamed" })
        .expect(200);
      expect(response.body).not.toHaveProperty("shuffleByDevice");
      upload.mockRejectedValueOnce(new Error("offline"));
      await expect(advance()).rejects.toThrow("offline");
      expect(await advance()).toBe(ids[2]);
      expect(await advance()).toBe(ids[0]);
      await service.updateById(slideshow._id, {
        meta: { ...settings.meta, order: "default" },
      });
      expect(
        (await Paper.findById(slideshow.id))!.shuffleByDevice,
      ).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("removes a deleted image from every slideshow while preserving slide order", async () => {
    const { default: Paper } = await import("../../src/papers/papers.model");
    const { organizationId, deviceObjectId, paperId } = getSeedData()!;
    const owner = { organization: organizationId, deviceId: deviceObjectId };
    const image = await Paper.create({ ...owner, kind: "image" });
    const other = await Paper.create({ ...owner, kind: "image" });
    const selectedPapers = {
      [other.id]: true,
      [image.id]: true,
      [paperId]: true,
    };
    const [mixed, single] = await Paper.create([
      {
        ...owner,
        kind: "slides",
        meta: { selectedPapers, order: "sequential" },
      },
      {
        ...owner,
        kind: "slides",
        meta: { selectedPapers: { [image.id]: true } },
      },
    ]);

    await request(getApp())
      .delete(`${baseUrl}/${image.id}`)
      .set("x-api-key", getApiKey())
      .expect(200);

    expect(await Paper.findById(image.id)).toBeNull();
    const mixedMeta = (await Paper.findById(mixed.id))!.meta;
    expect(Object.keys(mixedMeta.selectedPapers)).toEqual([other.id, paperId]);
    expect(mixedMeta.order).toBe("sequential");
    expect((await Paper.findById(single.id))!.meta.selectedPapers).toEqual({});
  });

  it("omits an already deleted image when opening an existing slideshow", async () => {
    const { default: Paper } = await import("../../src/papers/papers.model");
    const { organizationId, deviceObjectId, paperId } = getSeedData()!;
    const missingId = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const slides = await Paper.create({
      organization: organizationId,
      deviceId: deviceObjectId,
      kind: "slides",
      meta: { selectedPapers: { [missingId]: true, [paperId]: true } },
    });

    const response = await request(getApp())
      .get(`${baseUrl}/${slides.id}`)
      .set("x-api-key", getApiKey())
      .expect(200);
    expect(response.body.meta.selectedPapers).toEqual({ [paperId]: true });
  });

  it("lists papers by organization and fetches a paper", async () => {
    const testName = "lists papers by organization and fetches a paper";
    const app = getApp();
    const apiKey = getApiKey();
    const seed = getSeedData();
    expect(seed).toBeTruthy();

    const listRes = await request(app)
      .get(baseUrl)
      .query({ organization: seed!.organizationId })
      .set("x-api-key", apiKey)
      .expect(200);
    recordResponse(testName, "list", listRes);
    expect(Array.isArray(listRes.body.results)).toBe(true);

    const listed = listRes.body.results.find(
      (entry: { id?: string; _id?: string }) =>
        (entry.id || entry._id) === seed!.paperId,
    );
    expect(listed).toBeTruthy();

    const getRes = await request(app)
      .get(`${baseUrl}/${seed!.paperId}`)
      .set("x-api-key", apiKey)
      .expect(200);
    recordResponse(testName, "get", getRes);
    expect(getRes.body.id || getRes.body._id).toBe(seed!.paperId);
  });
});
