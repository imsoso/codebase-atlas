import { chromium } from 'playwright';
import type { Page } from 'playwright';

export function launchChrome() {
  return chromium.launch({
    ...(process.env.ATLAS_CHROME ? { executablePath: process.env.ATLAS_CHROME } : { channel: 'chrome' }),
    args: ['--enable-webgl', '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
  });
}

export async function canvasReady(page: Page, level: 'modules' | 'files' | 'symbols') {
  await page.locator('canvas[data-level="' + level + '"]').waitFor({ timeout: 12000 });
}
