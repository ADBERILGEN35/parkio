import { expect, type Page } from '@playwright/test';
import { testPhotoFile } from './photo';

const pressNext = (page: Page) => page.getByRole('button', { name: 'Devam et' }).click();

/** From the first step of the share wizard, in Turkish, to its third: a photo and a place are chosen. */
export async function fillPhotoAndPlace(page: Page) {
  await page.locator('input[type="file"]').setInputFiles(testPhotoFile());
  await expect(page.getByText('Yüklemeye hazır')).toBeVisible();
  await pressNext(page);
  await page.getByText('Gelişmiş koordinatlar').click();
  await page.getByLabel('Enlem').fill('38.4192');
  await page.getByLabel('Boylam').fill('27.1287');
  await pressNext(page);
}

/** From the third step to the last one. */
export async function fillDetails(page: Page) {
  await page.getByText('Sedan').click();
  await page.getByLabel('Park yerinin türü').selectOption('STREET_PARKING');
  await page.getByRole('radio').first().press('Space');
  await pressNext(page);
}
