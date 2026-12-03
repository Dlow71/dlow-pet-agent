import type { Page } from 'playwright-core';

export async function openMoreTools(page: Page): Promise<void> {
  if (!(await page.locator('.sidebar').isVisible()))
    await page.locator('.sidebar-mobile-toggle').click();
  const button = page.getByRole('button', { name: /^(More tools|更多工具)$/ });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

export async function openSettings(page: Page): Promise<void> {
  if (await page.locator('.settings-workspace').isVisible()) return;
  await openMoreTools(page);
  await page
    .locator('.sidebar-tools-list')
    .getByRole('button', { name: /^(Settings|设置)$/ })
    .click();
}

export async function openConversationResource(
  page: Page,
  label: 'Project files' | 'Attachments and outputs',
): Promise<void> {
  const direct = page.getByRole('button', { name: label, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  await page.getByRole('button', { name: /^(Conversation resources|当前会话资源)$/ }).click();
  await page.getByRole('button', { name: label, exact: true }).click();
}
