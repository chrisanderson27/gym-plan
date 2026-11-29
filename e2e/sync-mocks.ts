import type { Page } from '@playwright/test';
import type { TableName } from '../src/sync/tables';
import type { PushRow, SyncRow } from '../src/sync/transport';

export function syncServer() {
  const tables = new Map<string, Map<string, SyncRow>>();
  const pushes: { table: TableName; rows: PushRow[] }[] = [];

  function rows(table: string) {
    let data = tables.get(table);
    if (!data) {
      data = new Map();
      tables.set(table, data);
    }
    return data;
  }

  const feedback: {
    posts: { body: Record<string, unknown>; prefer: string }[];
    mode: 'ok' | 'offline' | 'reject401' | 'reject403' | 'conflict';
  } = { posts: [], mode: 'ok' };
  return { rows, pushes, feedback, rejectPush: false, rejectDelete: false, deleteCalls: 0 };
}

export async function mockRest(page: Page, server: ReturnType<typeof syncServer>) {
  const seen = new WeakSet<SyncRow>();
  await page.route('**/rest/v1/**', async (route) => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }

    const url = new URL(request.url());
    const path = url.pathname.split('/rest/v1/')[1]!;
    if (path === 'rpc/delete_my_account' && request.method() === 'POST') {
      server.deleteCalls++;
      if (server.rejectDelete) {
        await route.fulfill({ status: 500, headers, json: { code: 'test', message: 'Delete unavailable' } });
      } else {
        await route.fulfill({ status: 204, headers });
      }
      return;
    }
    if (path === 'rpc/push_rows' && request.method() === 'POST') {
      const { p_table: table, p_rows: rows } = request.postDataJSON() as { p_table: TableName; p_rows: PushRow[] };
      server.pushes.push({ table, rows });
      if (server.rejectPush) {
        await route.fulfill({ status: 500, headers, json: { code: 'test', message: 'Push unavailable' } });
        return;
      }
      const updated_at = new Date().toISOString();
      const accepted = rows.map((row) => {
        const saved = { ...row, updated_at, deleted_at: row.deleted_at ?? null };
        server.rows(table).set(row.id, saved);
        return saved;
      });
      await route.fulfill({ headers, json: accepted });
      return;
    }

    if (path === 'app_feedback' && request.method() === 'POST') {
      const { feedback } = server;
      if (feedback.mode === 'offline') {
        await route.abort('internetdisconnected');
      } else if (feedback.mode === 'reject401') {
        await route.fulfill({ status: 401, headers, json: { code: 'PGRST301', message: 'JWT expired' } });
      } else if (feedback.mode === 'reject403') {
        await route.fulfill({ status: 403, headers, json: { code: '42501', message: 'Permission denied' } });
      } else if (feedback.mode === 'conflict') {
        await route.fulfill({ status: 409, headers, json: { code: '23505' } });
      } else {
        feedback.posts.push({ body: request.postDataJSON(), prefer: request.headers().prefer ?? '' });
        await route.fulfill({ status: 201, headers });
      }
      return;
    }

    const incoming = [...server.rows(path).values()].filter((row) => !seen.has(row)).sort((a, b) =>
      a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id));
    for (const row of incoming) seen.add(row);
    await route.fulfill({ headers, json: incoming });
  });
}
