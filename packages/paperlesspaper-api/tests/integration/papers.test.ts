import { describe, expect, it } from "vitest";
import request from "supertest";
import { setupIntegrationTest } from "./testUtils";

const baseUrl = "/v1/papers";
const { getApp, getApiKey, getSeedData, recordResponse } =
  setupIntegrationTest("papers");

describe("Papers API", () => {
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
