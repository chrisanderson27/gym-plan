import { expect, test, type Page } from '@playwright/test';
import { MIXED_AT, MIXED_TEMPLATE, PRIOR_LIFT, PRIOR_SET } from '../src/data/mixedSession.test-fixture';
import { session, settings } from '../src/data/p4-test-utils';
import { fakeSession, mockAuth, seedStoredSession } from './auth-mocks';
import { openLegacyBurn } from './fixtures';
import { guestStorageState } from './guest';
import { localDay, onboard, seedBackup } from './helpers';
import { mockRest, syncServer } from './sync-mocks';

test.skip(process.env.E2E_KEYLESS === '1', 'Needs the configured sync build');
test.use({
  viewport: { width: 390, height: 844 },
  serviceWorkers: 'block',
  storageState: guestStorageState('http://localhost:4173'),
});

const today = new Date('2026-11-20T17:00:00Z');
const profile = fakeSession({ email: 'athlete@example.test', name: 'Gym Plan Tester' });
const fab = (page: Page) => page.getByTestId('app-feedback');
const feedbackText = (page: Page) => page.getByTestId('app-feedback-text');
const send = (page: Page) => page.getByTestId('app-feedback-send');
const pending = (page: Page) => page.evaluate(() =>
  JSON.parse(localStorage.getItem('gym-plan:app-feedback:pending') ?? '[]') as { row: { id: string } }[]);

async function signedIn(page: Page) {
  const server = syncServer();
  await mockAuth(page);
  await mockRest(page, server);
  await seedStoredSession(page, profile);
  await onboard(page);
  await expect(fab(page)).toBeVisible();
  return server;
}

async function startSaved(page: Page) {
  await page.clock.setFixedTime(Date.parse(settings().updatedAt) - 1);
  await signedIn(page);
  await page.clock.setFixedTime(MIXED_AT);
  await seedBackup(page, {
    templates: [MIXED_TEMPLATE],
    settings: [settings({ programStart: '2026-07-03', activities: ['lift', 'run'] })],
    sessions: [PRIOR_LIFT], sets: [PRIOR_SET],
  }, 2);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Workouts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My Workouts', exact: true })).toBeVisible();
  await page.getByRole('region', { name: 'Saved workouts' }).getByRole('article', { name: 'Legs & Core', exact: true })
    .getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByRole('dialog', { name: 'Preview Legs & Core', exact: true })
    .getByRole('button', { name: 'Start workout', exact: true }).click();
  await expect(page).toHaveURL(/#\/workout\/session\//);
  await expect(page.getByRole('heading', { name: 'Preparation' })).toBeVisible();
}

async function startBurn(page: Page) {
  await signedIn(page);
  await page.clock.install();
  await onboard(page, { activities: ['burn'] });
  const now = new Date();
  await seedBackup(page, { sessions: [openLegacyBurn({ now, programStart: localDay(now) })] });
  await page.getByRole('link', { name: 'Today' }).click();
  await page.getByRole('link', { name: 'Resume', exact: true }).click();
  await expect(page).toHaveURL(/#\/burn\/session\//);
  await expect(page.getByTestId('burn-warmup-remaining')).toBeVisible();
}

async function overlaps(page: Page, bottom: boolean) {
  return fab(page).evaluate((button, atBottom) => {
    window.scrollTo(0, atBottom ? document.scrollingElement!.scrollHeight : 0);
    const fabRect = button.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('button, a[href]')].flatMap((control) => {
      if (button.contains(control) || !control.checkVisibility({ visibilityProperty: true })) return [];
      const rect = control.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight ||
          rect.right <= 0 || rect.left >= innerWidth) return [];
      if (rect.left >= fabRect.right || rect.right <= fabRect.left ||
          rect.top >= fabRect.bottom || rect.bottom <= fabRect.top) return [];
      let fixed = false;
      for (let el: HTMLElement | null = control; el; el = el.parentElement) {
        const position = getComputedStyle(el).position;
        if (position === 'fixed' || position === 'sticky') {
          fixed = true;
          break;
        }
      }
      return [{ name: control.getAttribute('aria-label') ?? control.textContent?.trim(), fixed }];
    });
  }, bottom);
}

async function expectNoOverlap(page: Page, includeInFlowAtTop = false) {
  await expect(fab(page)).toBeVisible();
  expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  expect(await fab(page).boundingBox()).toMatchObject({ width: 44, height: 44 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const atTop = await overlaps(page, false);
  expect(atTop.filter(({ fixed }) => includeInFlowAtTop || fixed), `${page.url()} at scroll-top`).toEqual([]);
  expect(await overlaps(page, true), page.url()).toEqual([]);
}

async function expectTodayNoOverlap(page: Page, state: string) {
  await expect(page.getByTestId('hero-state')).toHaveAttribute('data-state', state);
  await expect(page.getByTestId('week-card').getByRole('link', { name: 'View weekly progress' })).toBeVisible();
  await expectNoOverlap(page, true);
}

test('app-feedback has no overlap on Today with a recommendation or a workout in progress', async ({ page }) => {
  await page.clock.setFixedTime(today);
  await signedIn(page);
  await expect(page.getByRole('region', { name: 'Workout lineup' })).toBeVisible();
  await expectTodayNoOverlap(page, 'workout');

  await page.getByRole('button', { name: 'Start workout', exact: true }).click();
  await expect(page).toHaveURL(/#\/workout\/session\//);
  await page.goto('./#/');
  await expectTodayNoOverlap(page, 'resume');

  // The week row can move into the FAB's vertical band as the Today layout varies.
  const weekLink = await page.getByRole('link', { name: 'View weekly progress' }).boundingBox();
  const feedback = await fab(page).boundingBox();
  expect(weekLink!.x + weekLink!.width, 'weekly progress right edge').toBeLessThanOrEqual(feedback!.x);
});

test('app-feedback has no overlap on Today after a completed workout', async ({ page }) => {
  await page.clock.setFixedTime(today);
  await signedIn(page);
  await seedBackup(page, { sessions: [session('today-completed', 0, {
    date: new Date(today.getTime() - 3_600_000).toISOString(), endedAt: today.toISOString(),
  })] });
  await page.goto('./#/');
  await expectTodayNoOverlap(page, 'done');
});

for (const state of ['rest', 'unavailable'] as const) {
  test(`app-feedback has no overlap on Today in the ${state} state`, async ({ page }) => {
    await page.clock.setFixedTime(today);
    await signedIn(page);
    const updatedAt = new Date(today.getTime() + 60_000).toISOString();
    const stores: Record<string, unknown[]> = state === 'rest'
      ? {
        settings: [settings({ daysPerWeek: 3, programStart: '2026-11-15', updatedAt })],
        sessions: [17, 18, 19].map((day) => session(`trained-${day}`, 0, {
          date: `2026-11-${day}T16:00:00Z`, endedAt: `2026-11-${day}T17:00:00Z`,
        })),
      }
      : { settings: [settings({ activities: ['run'], programStart: localDay(today), updatedAt })] };
    await seedBackup(page, stores);
    await page.goto('./#/');
    await expectTodayNoOverlap(page, state);
  });
}

test('app-feedback visible with no overlap on Workouts, Settings and Progress', async ({ page }) => {
  await page.clock.setFixedTime(today);
  await signedIn(page);
  for (const [hash, ready] of [
    ['#/workouts', page.getByRole('heading', { name: 'My Workouts', exact: true })],
    ['#/settings', page.getByRole('heading', { name: 'Preferences' })],
    ['#/progress', page.getByRole('heading', { name: 'Progress', exact: true })],
  ] as const) {
    await page.goto('./' + hash);
    await expect(ready).toBeVisible();
    await expectNoOverlap(page, true);
  }
});

test('app-feedback visible with no overlap in the mixed session and hidden under More', async ({ page }) => {
  await startSaved(page);
  await expectNoOverlap(page);
  await page.getByTestId('more').click();
  await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible();
  await expect(fab(page)).toBeHidden();
});

test('app-feedback visible with no overlap on the cardio timer', async ({ page }) => {
  await startBurn(page);
  await expectNoOverlap(page);
});

test('app-feedback absent for a guest', async ({ page }) => {
  await mockAuth(page);
  await onboard(page);
  await expect(fab(page)).toHaveCount(0);
});

test.describe('signed-out gate', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('app-feedback absent on sign-in', async ({ page }) => {
    await mockAuth(page);
    await page.goto('./#/sign-in');
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(fab(page)).toHaveCount(0);
  });
});

test('app-feedback sends a 20,000-character body intact', async ({ page }) => {
  const server = await signedIn(page);
  const body = 'a'.repeat(20_000);
  await fab(page).click();
  await feedbackText(page).fill('   ');
  await expect(send(page)).toBeDisabled();
  await feedbackText(page).fill(body);
  await send(page).click();
  await expect(page.getByText('Thanks — feedback sent', { exact: true })).toBeVisible();
  await expect.poll(() => server.feedback.posts.length).toBe(1);
  expect(server.feedback.posts[0]!.body.body).toBe(body);
  expect(server.feedback.posts[0]!.prefer).not.toContain('return=representation');
  expect(server.feedback.posts[0]!.body).not.toHaveProperty('user_id');
  expect(server.feedback.posts[0]!.body.route).toMatch(/^#\//);
});

test('app-feedback offline queue delivers the same id once on reconnect', async ({ context, page }) => {
  const server = await signedIn(page);
  await fab(page).click();
  await feedbackText(page).fill('Offline feedback');
  server.feedback.mode = 'offline';
  await context.setOffline(true);
  await send(page).click();
  await expect(page.getByText("Saved — will send when you're back online", { exact: true })).toBeVisible();
  const queued = await pending(page);
  expect(queued).toHaveLength(1);
  expect(server.feedback.posts).toHaveLength(0);
  server.feedback.mode = 'ok';
  await context.setOffline(false);
  await expect.poll(() => server.feedback.posts.length).toBe(1);
  expect(server.feedback.posts[0]!.body.id).toBe(queued[0]!.row.id);
  await expect.poll(() => pending(page)).toEqual([]);
  expect(server.feedback.posts).toHaveLength(1);
});

test('app-feedback draft survives backdrop dismissal and clears on Cancel', async ({ page }) => {
  await signedIn(page);
  await fab(page).click();
  await feedbackText(page).fill('Keep this draft');
  await page.getByTestId('app-feedback-kind-bug').click();
  await page.getByTestId('sheet-backdrop').click({ position: { x: 10, y: 10 } });
  await expect(fab(page)).toBeFocused();
  await fab(page).click();
  await expect(feedbackText(page)).toHaveValue('Keep this draft');
  await expect(page.getByTestId('app-feedback-kind-bug')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await fab(page).click();
  await expect(feedbackText(page)).toHaveValue('');
  await expect(page.getByTestId('app-feedback-kind-idea')).toHaveAttribute('aria-pressed', 'true');
});

test('Settings updates when an offline feedback entry is parked', async ({ page }) => {
  const server = await signedIn(page);
  server.feedback.mode = 'reject403';
  await page.goto('./#/settings');
  await page.getByText('Developer', { exact: true }).click();
  const parked = page.getByTestId('app-feedback-parked');
  await expect(parked).toHaveText('Unsent feedback: 0');

  await page.evaluate((userId) => {
    localStorage.setItem('gym-plan:app-feedback:pending', JSON.stringify([
      { userId, row: { id: 'queued-feedback', body: 'Kept for copying' } },
    ]));
    window.dispatchEvent(new Event('online'));
  }, profile.user.id);
  await expect.poll(() => pending(page)).toEqual([]);
  await expect(parked).toHaveText('Unsent feedback: 1');
  await expect(page.getByRole('button', { name: 'Copy unsent feedback' })).toBeVisible();
});

for (const mode of ['reject401', 'reject403'] as const) {
  test(`app-feedback ${mode} keeps the draft and prompts the user to sign in again`, async ({ page }) => {
    const server = await signedIn(page);
    server.feedback.mode = mode;
    await fab(page).click();
    await feedbackText(page).fill('Keep me');
    await send(page).click();
    const dialog = page.getByRole('dialog', { name: 'Send feedback' });
    await expect(dialog.getByRole('alert')).toHaveText("Couldn't send. Sign in again and retry.");
    await expect(feedbackText(page)).toHaveValue('Keep me');
  });
}

test('app-feedback duplicate id is treated as sent', async ({ page }) => {
  const server = await signedIn(page);
  server.feedback.mode = 'conflict';
  await fab(page).click();
  await feedbackText(page).fill('Already stored');
  await send(page).click();
  await expect(page.getByText('Thanks — feedback sent', { exact: true })).toBeVisible();
});
