import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  createTemporaryOrganization,
  maybeDeleteOrganization,
} from "./utils/app";
import { apiJson } from "./utils/api";
import { testPngDataUrl } from "./utils/imageFixture";
import { readFile } from "node:fs/promises";
import { captureMilestone } from "./utils/screenshots";

type DeviceResponse = {
  id: string;
};

type SharedImage = {
  uri: string;
  name: string;
  mimeType: string;
};

const testDeviceKind = "epd7";

async function createTemporaryEpaperDevice(
  page: Page,
  request: APIRequestContext,
  organizationId: string,
) {
  return apiJson<DeviceResponse>(page, request, "/devices", {
    method: "POST",
    expectedStatus: 201,
    data: {
      kind: testDeviceKind,
      organization: organizationId,
      paper: null,
      patient: null,
    },
  });
}

async function openShareTarget(
  page: Page,
  shareTargetId: string,
  images: SharedImage[],
) {
  await page.addInitScript(
    ({ id, sharedImages }) => {
      window.sessionStorage.setItem(
        `paperlesspaper-share-target:${id}`,
        JSON.stringify({
          id,
          images: sharedImages,
          title: "Playwright shared image",
          texts: [],
          createdAt: Date.now(),
        }),
      );
    },
    { id: shareTargetId, sharedImages: images },
  );

  await page.goto(`/share-target?shareTargetId=${shareTargetId}`);
  await expect(
    page.getByRole("heading", { name: "Select target" }),
  ).toBeVisible({ timeout: 30_000 });
}

async function chooseShareTargetDestination(
  page: Page,
  organizationId: string,
  deviceId: string,
) {
  const organizationInput = page.locator(
    `input[name="shareTargetOrganization"][value="${organizationId}"]`,
  );

  await expect(organizationInput).toBeAttached({ timeout: 30_000 });
  const organizationInputId = await organizationInput.getAttribute("id");
  if (organizationInputId) {
    await page.locator(`label[for="${organizationInputId}"]`).click();
  } else {
    await organizationInput.evaluate((input: HTMLInputElement) => {
      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  await expect(
    page.locator(`input[name="shareTargetDevice"][value="${deviceId}"]`),
  ).toBeChecked({ timeout: 30_000 });
  await page.getByRole("button", { name: "Continue" }).click();
}

async function expectImageOnEditorCanvas(page: Page) {
  await expect
    .poll(
      async () =>
        page.locator("canvas").evaluateAll((canvases) =>
          canvases.some((canvas) => {
            const context = canvas.getContext("2d");
            if (!context || canvas.width === 0 || canvas.height === 0) {
              return false;
            }

            const pixels = context.getImageData(
              0,
              0,
              canvas.width,
              canvas.height,
            ).data;

            for (let index = 0; index < pixels.length; index += 40) {
              const alpha = pixels[index + 3];
              const red = pixels[index];
              const green = pixels[index + 1];
              const blue = pixels[index + 2];

              if (alpha > 0 && (red < 245 || green < 245 || blue < 245)) {
                return true;
              }
            }

            return false;
          }),
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

test.describe("Native share target handoff", () => {
  let createdOrganizationId: string | undefined;
  let createdDeviceId: string | undefined;
  let historyPaperId: string | undefined;

  test.afterEach(async ({ page, request }) => {
    if (historyPaperId) {
      await apiJson(page, request, `/papers/${historyPaperId}`, {
        method: "DELETE", expectedStatus: [200, 404],
      });
      historyPaperId = undefined;
    }
    if (createdDeviceId) {
      await apiJson(page, request, `/devices/${createdDeviceId}`, {
        method: "DELETE",
        expectedStatus: [200, 404],
      });
      createdDeviceId = undefined;
    }

    if (createdOrganizationId) {
      await maybeDeleteOrganization(page, createdOrganizationId, request);
      createdOrganizationId = undefined;
    }
  });

  test("routes a single shared image to the image editor", async ({
    page,
    request,
  }) => {
    createdOrganizationId = await createTemporaryOrganization(page);
    const device = await createTemporaryEpaperDevice(
      page,
      request,
      createdOrganizationId,
    );
    createdDeviceId = device.id;

    await openShareTarget(page, "single-image-share", [
      {
        uri: testPngDataUrl,
        name: "shared-single.png",
        mimeType: "image/png",
      },
    ]);
    await chooseShareTargetDestination(
      page,
      createdOrganizationId,
      createdDeviceId,
    );

    await expect(page).toHaveURL(
      new RegExp(
        `/${createdOrganizationId}/calendar/device/${createdDeviceId}/new/image\\?shareTargetId=single-image-share$`,
      ),
      { timeout: 30_000 },
    );
    await expectImageOnEditorCanvas(page);
  });

  test("blocks a broken attachment until a retry loads the photo", async ({
    page,
    request,
  }) => {
    createdOrganizationId = await createTemporaryOrganization(page);
    const device = await createTemporaryEpaperDevice(page, request, createdOrganizationId);
    createdDeviceId = device.id;
    const id = "unreadable-share";
    await openShareTarget(page, id, [
      { uri: "data:image/jpeg;base64,YmFk", name: "broken.jpg", mimeType: "image/jpeg" },
    ]);
    await chooseShareTargetDestination(page, createdOrganizationId, device.id);

    const retry = page.getByRole("button", { name: "Try again" });
    const next = page.getByRole("button", { name: "Continue" });
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await expect(next).toBeDisabled();

    // Simulate the provider making the image bytes available on the next read.
    await page.evaluate(({ id, uri }) => {
      const key = `paperlesspaper-share-target:${id}`;
      const payload = JSON.parse(sessionStorage.getItem(key)!);
      payload.images = [{ uri, name: "photo", mimeType: "application/octet-stream" }];
      sessionStorage.setItem(key, JSON.stringify(payload));
    }, { id, uri: testPngDataUrl.replace("image/png", "application/octet-stream") });
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expectImageOnEditorCanvas(page);
    await expect(next).toBeEnabled();
  });

  test("routes multiple shared images to the multi image upload editor", async ({
    page,
    request,
  }, testInfo) => {
    createdOrganizationId = await createTemporaryOrganization(page);
    const device = await createTemporaryEpaperDevice(
      page,
      request,
      createdOrganizationId,
    );
    createdDeviceId = device.id;

    const historyPhoto = await apiJson<{ id: string }>(page, request, "/papers", {
      method: "POST",
      expectedStatus: 201,
      data: { organization: createdOrganizationId, deviceId: device.id, kind: "image", meta: { orientation: "landscape" } },
    });
    historyPaperId = historyPhoto.id;
    const portrait = await readFile("tests/e2e/fixtures/portrait-phone.jpg");
    const heic = await readFile("tests/mobile-import/test-pattern.heic");
    await openShareTarget(page, "multi-image-share", [
      {
        uri: testPngDataUrl,
        name: "shared-one.png",
        mimeType: "image/png",
      },
      {
        uri: `data:image/jpeg;base64,${portrait.toString("base64")}`,
        name: "shared-two.jpg",
        mimeType: "image/jpeg",
      },
      {
        uri: `data:application/octet-stream;base64,${heic.toString("base64")}`,
        name: "no-extension",
        mimeType: "application/octet-stream",
      },
    ]);
    await chooseShareTargetDestination(
      page,
      createdOrganizationId,
      createdDeviceId,
    );

    await expect(page).toHaveURL(
      new RegExp(
        `/${createdOrganizationId}/calendar/device/${createdDeviceId}/new/image-multi-upload\\?shareTargetId=multi-image-share$`,
      ),
      { timeout: 30_000 },
    );
    const prompt = page.getByRole("dialog", { name: "Canvas orientation" });
    await expect(prompt).toContainText("Switch the canvas for this batch?");
    await captureMilestone(page, testInfo, "batch-orientation-choice.png");
    await prompt.getByRole("button", { name: "Keep landscape" }).click();
    await expect(page.getByRole("button", { name: "2. shared-two.jpg" })).toBeVisible();
    await expect(page.getByRole("button", { name: "3. no-extension" })).toBeVisible();
    await expect(prompt).toHaveCount(0);
  });
});
