import { expect } from '@playwright/test';
import { appFeedbackRows, seedFeedbackAdmin, test, user, userId } from './helpers';

test('feedback POST is write-only for the sender and readable by an admin', async ({ request, device }) => {
  const sender = await user(request, 'fb-sender');
  const { page } = await device(sender.email);
  const body = `Live feedback from ${sender.email}`;
  await page.getByTestId('app-feedback').click();
  await page.getByTestId('app-feedback-text').fill(body);
  const posted = page.waitForResponse((response) =>
    response.url().includes('/rest/v1/app_feedback') && response.request().method() === 'POST');
  await page.getByTestId('app-feedback-send').click();
  const response = await posted;
  expect(response.status()).toBe(201);
  const { id } = response.request().postDataJSON() as { id: string };
  expect(await appFeedbackRows(request, sender.token)).toEqual([]);

  const admin = await seedFeedbackAdmin(request);
  const rows = await appFeedbackRows(request, admin.token);
  expect(rows.filter((row) => row.id === id)).toEqual([{
    id, body, user_id: userId(sender.token), route: expect.stringMatching(/^#\//),
  }]);
});
