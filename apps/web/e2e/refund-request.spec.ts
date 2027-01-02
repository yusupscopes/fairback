import { expect, test } from "@playwright/test";
import { shortId } from "../lib/ids";
import { EMAIL, PASSWORD } from "../lib/testing";
import { REQUEST_ID } from "./values";

test("T15: sign in, open a request, approve it, and see the refund on the payment", async ({
  page,
}) => {
  await page.goto("/refunds");
  await expect(page).toHaveURL(/\/sign-in/);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/refunds/);
  await page.getByRole("link", { name: shortId(REQUEST_ID) }).click();
  await expect(page).toHaveURL(new RegExp(REQUEST_ID));
  await expect(page.getByText("“The blender arrived")).toBeVisible();
  await expect(
    page.getByText("Above the $50.00 automatic limit"),
  ).toBeVisible();

  await page.getByRole("button", { name: "Approve refund" }).click();
  const dialog = page.getByRole("dialog", { name: /^Approve refund/ });
  await expect(dialog).toHaveAccessibleName("Approve refund of $312.50?");
  await dialog.getByLabel("Amount").fill("$300.00");
  await expect(dialog).toHaveAccessibleName("Approve refund of $300.00?");
  // Two clicks are one refund.
  await dialog.getByRole("button", { name: "Approve refund" }).dblclick();

  await expect(
    page.getByText("The refund of $300.00 is on its way."),
  ).toBeVisible();
  await expect(dialog).toBeHidden();
  // The worker sends it, and the page updates itself.
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /^pay_/ }).click();

  await expect(page).toHaveURL(/\/payments\/pay_/);
  await expect(page.getByText("Refund of $300.00 created")).toHaveCount(1);
  await expect(page.getByText("Refund confirmed")).toHaveCount(1);
  // What is left to refund. The page has it twice, for a phone and for a wide screen.
  await expect(
    page.getByText("$12.50").filter({ visible: true }).first(),
  ).toBeVisible();
});
