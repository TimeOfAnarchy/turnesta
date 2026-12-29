import { expect, test } from '@playwright/test';

const tenant = '15f84bd5-0dfa-43b9-8fd9-171f526bad37';
const user = '1640756a-6d27-4ff1-b88a-ab4cbad8817a';
const point = 'e0c6c142-f8d4-42d1-a6db-6f84719fa843';
const specialistId = '0974dc70-c887-4aa2-95a1-071b1967e08f';
const workspacePath = `/app/organizations/${tenant}`;
const list = items => ({ items, next_cursor: null });

async function workspace(page) {
  const state = {
    userId: user,
    role: 'owner',
    organization: { id: tenant, name: 'Клиника', version: 1, visible_services: ['queues', 'bookings'], booking_retention_months: 24 },
    specialist: { id: specialistId, name: 'Доктор', description: '', enabled: true, version: 1 },
  };
  await page.clock.install();
  await page.route('**/auth/session', route => route.fulfill({ json: { user_id: state.userId } }));
  await page.route('**/api/organizations**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/organizations') return route.fulfill({ json: list([{ ...state.organization, role: state.role }]) });
    if (path === `/api/organizations/${tenant}`) return route.fulfill({ json: state.organization });
    if (path.endsWith('/locations')) return route.fulfill({ json: list([{ id: point, tenant_id: tenant, name: 'Клиника', time_zone: 'UTC', version: 1 }]) });
    if (path.endsWith('/specialists')) return route.fulfill({ json: list([state.specialist]) });
    if (path.endsWith('/presets')) return route.fulfill({ json: list([{ id: user, name: 'Приём', duration_minutes: 30, enabled: true, version: 1 }]) });
    return route.fulfill({ json: list([]) });
  });
  return state;
}

test('A changed login starts a separate workspace even for the same organization', async ({ page }) => {
  const state = await workspace(page);
  await page.goto(`${workspacePath}/settings`);
  const name = page.getByLabel('Название организации');
  await name.fill('Черновик предыдущего пользователя');
  state.userId = point;
  const session = page.waitForResponse(response => response.url().endsWith('/auth/session'));
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await session;
  await expect(name).toHaveValue(state.organization.name);
});

test('A downgrade removes client data from loaded offers and an open appointment', async ({ page }) => {
  const state = await workspace(page);
  const visit = { id: user, specialist_id: specialistId, offer_id: point, client_name: 'Тестовый клиент',
    phone: '8005550123', email: '', note: '', status: 'confirmed', confirmation_number: '001234',
    title: 'Приём', source: 'staff', mode: 'by_agreement', date: null, starts_local: null,
    ends_local: null, time_zone: 'UTC', created_at: '2026-01-01T10:00:00Z', version: 1 };
  await page.route('**/bookings/offers?*', route => route.fulfill({
    json: {
      items: [{ id: point, title: visit.title, mode: visit.mode, date: null, places: 1,
        reserved_places: state.role === 'employee' ? null : 1, state: 'ready', time_zone: 'UTC' }],
      next_cursor: point,
      summary: { ready: 80, total: 80, booked: 12, free: 68, next_day: null },
    },
  }));
  await page.route('**/bookings/appointments?*', route => route.fulfill({ json: list([visit]) }));
  await page.route(`**/appointments/${user}`, route => route.fulfill({ json: visit }));
  await page.goto(`${workspacePath}/bookings`);
  await expect(page.locator('.booking-day-head')).toContainText('приёмов: 80, записано: 12, свободно: 68');
  await page.getByRole('button', { name: /Открыть запись Тестовый клиент/ }).click();
  await expect(page.getByRole('dialog')).toContainText(visit.phone);
  state.role = 'employee';
  await page.clock.fastForward(15_000);
  await expect(page.getByText('Сотрудник', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.booking-offer')).toBeVisible();
  for (const value of [visit.client_name, visit.phone, visit.confirmation_number]) {
    await expect(page.locator('body')).not.toContainText(value);
  }
  await expect(page.locator('.booking-day-head')).not.toContainText('записано');
});

test('A delayed receipt read cannot undo a cancellation shown by a newer refresh', async ({ page }) => {
  const slug = point;
  const profile = { enabled: false, location_name: 'Клиника', specialists: [], today: '2031-02-01', time_zone: 'UTC' };
  const receipt = { reference: user, status: 'confirmed', title: 'Приём', specialist_name: 'Врач',
    organization_name: 'Клиника', location_name: 'Точка', time_zone: 'UTC', version: 1,
    date: null, starts_local: null, ends_local: null, confirmation_number: '000001' };
  await page.clock.install();
  await page.addInitScript(slug => localStorage.setItem(`turnesta:public-booking:v1:${slug}`, JSON.stringify({
    pending: null, history: [{ token: 'a'.repeat(64), created_at: '2031-02-01T10:00:00Z' }],
  })), slug);
  await page.route(`**/book/${slug}`, route => route.fulfill({ contentType: 'text/html',
    body: `<main id="booking-app" data-slug="${slug}"><div id="booking-root"></div></main>
      <script type="module" src="/assets/bookings.js"></script>` }));
  await page.route(`**/api/public/bookings/${slug}`, route => route.fulfill({ json: profile }));
  let delayed;
  let calls = 0;
  await page.route('**/receipt', route => {
    if (++calls === 2) { delayed = route; return; }
    return route.fulfill({ json: calls === 1 ? receipt : { ...receipt, status: 'cancelled', version: 2 } });
  });
  await page.goto(`/book/${slug}`);
  await page.getByText('Мои записи на этом устройстве').click();
  await page.getByRole('button', { name: /Запись 1/ }).click();
  await expect(page.getByRole('heading', { name: 'Вы записаны' })).toBeVisible();
  await page.clock.fastForward(15_000);
  await expect.poll(() => calls).toBe(2);
  await page.getByRole('button', { name: 'Обновить запись' }).click();
  const cancelled = page.getByRole('heading', { name: 'Запись отменена' });
  await expect(cancelled).toBeVisible();
  const finished = page.waitForEvent('requestfinished', request => request.url().endsWith('/receipt'));
  await delayed.fulfill({ json: receipt });
  await finished;
  await page.clock.runFor(100);
  await expect(cancelled).toBeVisible();
});

test('Settings preserve drafts during polling and adopt fresh data after an explicit reset', async ({ page }) => {
  const state = await workspace(page);
  await page.goto(`${workspacePath}/settings`);
  const name = page.getByLabel('Название организации');
  const months = page.getByLabel('Срок в месяцах');
  const queues = page.getByLabel('Показывать «Очереди»');
  await name.fill('Мой черновик');
  await months.fill('6');
  await queues.uncheck();
  state.organization = { ...state.organization, version: 2, name: 'Другое название', visible_services: ['tips'], booking_retention_months: 12 };
  await page.clock.fastForward(15_000);
  await expect(page.getByRole('button', { name: 'Загрузить текущую версию' })).toBeVisible();
  await expect(name).toHaveValue('Мой черновик');
  await expect(months).toHaveValue('6');
  await expect(queues).not.toBeChecked();
  await expect(page.getByLabel('Показывать «Запись»')).toBeChecked();
  await page.getByRole('button', { name: 'Загрузить текущую версию' }).click();
  await page.getByRole('button', { name: 'Использовать текущее название' }).click();
  await page.getByRole('button', { name: 'Загрузить текущие настройки' }).click();
  await page.getByRole('button', { name: 'Использовать сохранённый выбор' }).click();
  await page.getByRole('button', { name: 'Использовать текущие значения' }).click();
  await expect(name).toHaveValue('Другое название');
  await expect(months).toHaveValue('12');
  await expect(page.getByLabel('Показывать «Чаевые»')).toBeChecked();
  state.organization = { ...state.organization, version: 3, name: 'Новые данные', visible_services: ['queues'], booking_retention_months: 36 };
  await page.clock.fastForward(15_000);
  await expect(name).toHaveValue('Новые данные');
  await expect(months).toHaveValue('36');
  await expect(queues).toBeChecked();
});

test('A changed specialist cancels the batch preview, preserves entered times and accepts a new preview', async ({ page }) => {
  const state = await workspace(page);
  const held = [];
  await page.route('**/bookings/batch-preview', route => { held.push(route); });
  await page.goto(`${workspacePath}/bookings`);
  await page.getByRole('button', { name: 'Заполнить на несколько дней', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Начало периода').fill('09:00');
  await dialog.getByLabel('Конец периода').fill('10:00');
  const preview = dialog.getByRole('button', { name: 'Предпросмотр', exact: true });
  await preview.click();
  await expect.poll(() => held.length).toBe(1);
  state.specialist = { ...state.specialist, name: 'Доктор — обновлён', version: 2 };
  await page.clock.fastForward(10_000);
  await expect(dialog).toContainText('Доктор — обновлён');
  await expect(preview).toBeEnabled();
  await expect(dialog.getByLabel('Начало периода')).toHaveValue('09:00');
  await expect(dialog.getByLabel('Конец периода')).toHaveValue('10:00');
  await preview.click();
  await expect.poll(() => held.length).toBe(2);
  const response = (route, title) => {
    const body = route.request().postDataJSON();
    const date = body.source.dates[0];
    return { token: 'a'.repeat(64), rows: [{ index: 1, title, mode: 'interval', date,
      starts_local: `${date}T09:00`, ends_local: `${date}T09:30`, starts_at: `${date}T09:00:00Z`,
      ends_at: `${date}T09:30:00Z`, time_zone: 'UTC', places: 1, state: 'ready' }],
      conflicts: [], conflicts_truncated: false, has_duplicates: false };
  };
  await held[1].fulfill({ json: response(held[1], 'Новый предпросмотр') });
  await expect(dialog.getByText('Новый предпросмотр', { exact: true })).toBeVisible();
  await held[0].fulfill({ json: response(held[0], 'Старый предпросмотр') });
  await expect(dialog.getByText('Старый предпросмотр', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Добавить талоны · 1' })).toBeEnabled();
});

test('The resend button becomes available when its cooldown expires', async ({ page }) => {
  await workspace(page);
  const now = Date.now();
  await page.clock.setFixedTime(now);
  await page.route('**/team?*', route => route.fulfill({
    json: list([{ user_id: user, display_name: 'Сотрудник', email: 'staff@example.test',
      role: 'operator', active: true, version: 1, delivery_state: 'deferred', delivery_attempts: null,
      delivery_expires_at: null, resend_after: new Date(now + 2000).toISOString() }]),
  }));
  await page.goto(`${workspacePath}/team`);
  const resend = page.getByRole('button', { name: 'Отправить письмо для входа', exact: true });
  await expect(resend).toBeDisabled();
  await page.clock.setFixedTime(now + 3000);
  await page.clock.runFor(1000);
  await expect(resend).toBeEnabled();
});
