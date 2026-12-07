// The APK bundle in Chromium: git repo on IndexedDB through isomorphic-git and lightning-fs.
import { test, expect } from "@playwright/test";

test("seeds the sample routine, saves into the device repo and keeps it across reloads", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.locator("#day").selectOption("MONDAY");
  await expect(page.locator("#list .row .name").first()).toHaveText("Deadlift");
  const first = page.locator("#list .row input").first();
  await expect(first).toHaveAttribute("placeholder", "3x5 / 80kg");

  const input = page.locator("#list .row input").first();
  await input.fill("2x4   150kg");
  await input.blur();
  await expect(input).toHaveValue("2x4 150kg");
  await page.locator("#save").click();
  await expect(page.locator("#status")).toContainText("saved 1 exercises");

  await page.reload();
  await page.locator("#day").selectOption("MONDAY");
  await expect(first).toHaveAttribute("placeholder", "2x4 150kg");
  expect(errors).toEqual([]);
});

test("edits routine in-app with validation, unsaved guard and persistence across reloads", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");

  await expect(page.locator("#tab-routine")).not.toHaveClass(/disabled/);
  await page.locator("#tab-routine").click();
  await expect(page.locator("#routine-view")).toBeVisible();
  await expect(page.locator("#routine-editor")).toHaveValue(/Deadlift/);

  // Invalid routine shows inline errors and leaves the session unchanged.
  await page.locator("#routine-editor").fill("MONDAY\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#routine-errors")).toBeVisible();
  await expect(page.locator("#routine-errors")).toContainText("no exercises");

  // Unsaved-change guard prompts on Cancel and returns to editing when dismissed.
  await page.locator("#routine-cancel").click();
  await expect(page.locator("#confirm-modal")).toBeVisible();
  await page.locator("#confirm-cancel").click();
  await expect(page.locator("#routine-view")).toBeVisible();

  // Save valid edit and verify it updates the session view and survives reload.
  await page
    .locator("#routine-editor")
    .fill("MONDAY\nSnatch Grip Deadlift / 3x3\nOverhead Squat / 3x5\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#routine-view")).toBeHidden();
  await expect(page.locator("#status")).toContainText("routine saved");

  await page.locator("#day").selectOption("MONDAY");
  await expect(page.locator("#list .row .name").nth(0)).toHaveText(
    "Snatch Grip Deadlift",
  );
  await expect(page.locator("#list .row .name").nth(1)).toHaveText(
    "Overhead Squat",
  );

  await page.reload();
  await page.locator("#day").selectOption("MONDAY");
  await expect(page.locator("#list .row .name").nth(0)).toHaveText(
    "Snatch Grip Deadlift",
  );
  expect(errors).toEqual([]);
});

test("exports and imports workout bundle verbatim and persists across reloads", async ({
  page,
  context,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");

  // Edit routine and log a session before exporting.
  await page.locator("#tab-routine").click();
  await page
    .locator("#routine-editor")
    .fill("MONDAY\nClean Pull / 3x3\n\nTHURSDAY\nBack Squat / 3x5\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#routine-view")).toBeHidden();

  await page.locator("#day").selectOption("MONDAY");
  await page.locator("#list .row input").first().fill("3x3 110kg");
  await page.locator("#save").click();
  await expect(page.locator("#status")).toContainText("saved 1 exercises");

  // Open Export / Import modal, download bundle and verify JSON structure.
  await page.locator("#data-btn").click();
  await expect(page.locator("#data-modal")).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#export-download").click(),
  ]);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const exportedJson = Buffer.concat(chunks).toString("utf8");
  const bundle = JSON.parse(exportedJson);
  expect(bundle.version).toBe(1);
  expect(typeof bundle.exportedAt).toBe("string");
  const paths = bundle.files.map((f) => f.path);
  expect(paths).toEqual([...paths].sort());
  expect(paths).toContain("routine.txt");
  expect(paths.some((p) => p.startsWith("log/"))).toBe(true);
  expect(paths.some((p) => p.includes("telemetry"))).toBe(false);

  // Copy JSON button succeeds cleanly.
  await page.locator("#export-copy").click();
  await expect(page.locator("#data-feedback")).toContainText("copied");
  await page.locator("#data-close").click();

  // Overwrite routine with something else so restore proves full replacement.
  await page.locator("#tab-routine").click();
  await page.locator("#routine-editor").fill("TUESDAY\nDip / 3x10\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#list .row .name").first()).toHaveText("Dip");

  // Invalid bundle input is rejected inline without replacing data.
  await page.locator("#data-btn").click();
  await page.locator("#import-input").fill('{"version":1,"files":[]}');
  await page.locator("#import-apply").click();
  await expect(page.locator("#data-feedback")).toContainText("exportedAt");
  await expect(page.locator("#confirm-modal")).toBeHidden();

  // Cancelling confirmation leaves current data untouched.
  await page.locator("#import-input").fill(exportedJson);
  await page.locator("#import-apply").click();
  await expect(page.locator("#confirm-modal")).toBeVisible();
  await page.locator("#confirm-cancel").click();
  await page.locator("#data-close").click();
  await expect(page.locator("#list .row .name").first()).toHaveText("Dip");

  // Restore via pasted JSON + confirm.
  await page.locator("#data-btn").click();
  await page.locator("#import-input").fill(exportedJson);
  await page.locator("#import-apply").click();
  await expect(page.locator("#confirm-modal")).toBeVisible();
  await page.locator("#confirm-ok").click();
  await expect(page.locator("#data-modal")).toBeHidden();
  await expect(page.locator("#status")).toContainText("imported");

  // Mutate again, then restore via web file picker (#import-pick -> #import-file).
  await page.locator("#tab-routine").click();
  await page.locator("#routine-editor").fill("TUESDAY\nDip / 3x10\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#list .row .name").first()).toHaveText("Dip");

  await page.locator("#data-btn").click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator("#import-pick").click(),
  ]);
  await chooser.setFiles({
    name: "swole-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(exportedJson, "utf8"),
  });
  await expect(page.locator("#confirm-modal")).toBeVisible();
  await page.locator("#confirm-ok").click();
  await expect(page.locator("#data-modal")).toBeHidden();
  await expect(page.locator("#status")).toContainText("imported");

  // Mutate again, then restore via window.__swoleImport (Android bridge callback).
  await page.locator("#tab-routine").click();
  await page.locator("#routine-editor").fill("WEDNESDAY\nChin-Up / 3x5\n");
  await page.locator("#routine-save").click();
  await expect(page.locator("#list .row .name").first()).toHaveText("Chin-Up");

  await page.evaluate((raw) => window.__swoleImport?.(raw), exportedJson);
  await expect(page.locator("#confirm-modal")).toBeVisible();
  await page.locator("#confirm-ok").click();
  await expect(page.locator("#data-modal")).toBeHidden();
  await expect(page.locator("#status")).toContainText("imported");

  await page.locator("#day").selectOption("MONDAY");
  await expect(page.locator("#list .row .name").first()).toHaveText(
    "Clean Pull",
  );
  await expect(page.locator("#list .row input").first()).toHaveAttribute(
    "placeholder",
    "3x3 110kg",
  );

  await page.reload();
  await page.locator("#day").selectOption("MONDAY");
  await expect(page.locator("#list .row .name").first()).toHaveText(
    "Clean Pull",
  );
  await expect(page.locator("#list .row input").first()).toHaveAttribute(
    "placeholder",
    "3x3 110kg",
  );
  expect(errors).toEqual([]);
});
