import { describe, expect, expectTypeOf, it } from 'vitest';
import type { AuthState } from '../sync/auth';
import {
  buildAppFeedback, canSendAppFeedback, classifySendError, enqueue, flushQueue, readParked, readQueue, submitAppFeedback,
  type AppFeedbackClient, type AppFeedbackRow,
} from './appFeedback';

const row = (id: string): AppFeedbackRow => ({ id, body: 'feedback' });
const entry = (id: string, userId = 'a') => ({ row: row(id), userId });
const ok = { status: 201, error: null };
const network = { status: 0, error: { code: '' } };
const expired = { status: 401, error: { code: 'PGRST301' } };
const gatewayUnauthorized = { status: 401, error: {} };
const gatewayTooLarge = { status: 413, error: {} };
const forbidden = { status: 403, error: { code: '42501' } };

function store() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

type InsertResponse = { status: number; error: Parameters<typeof classifySendError>[0] };

function fakeClient(...results: (InsertResponse | Promise<InsertResponse>)[]) {
  const rows: AppFeedbackRow[] = [];
  const client = {
    auth: { getSession: async () => ({
      data: { session: { user: { id: 'a' }, access_token: 'test-access-token' } }, error: null,
    }) },
    from(table: string) {
      expect(table).toBe('app_feedback');
      return { insert(value: AppFeedbackRow) {
        rows.push(value);
        return { setHeader: () => results[rows.length - 1] ?? ok };
      } };
    },
  } as unknown as AppFeedbackClient;
  return { client, rows };
}

it('builds a ULID and captures only insert fields with outer whitespace trimmed', () => {
  const result = buildAppFeedback({
    kind: 'bug', body: '  a\n  b  ', route: '#/workouts', user: { email: 'sender@example.test' },
    env: { appVersion: 'dev', userAgent: 'test', viewport: { w: 390, h: 844 } },
  });
  expect(result).toEqual({
    id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/), kind: 'bug', body: 'a\n  b',
    route: '#/workouts', app_version: 'dev', user_agent: 'test', viewport: '390x844', email: 'sender@example.test',
  });
});

it.each([
  [null, 201, 'sent'],
  ['23505', 409, 'sent'],
  ['', 0, 'queued'],
  ['unavailable', 503, 'queued'],
  ['timeout', 408, 'queued'],
  ['limited', 429, 'queued'],
  ['expired', 401, { rejected: 'auth' }],
  ['PGRST301', 400, { rejected: 'auth' }],
  ['42501', 403, { rejected: 'permission' }],
  ['too_large', 413, { rejected: 'server', code: 'too_large' }],
  ['invalid', 400, { rejected: 'server', code: 'invalid' }],
  [undefined, 401, { rejected: 'auth' }],
  [undefined, 413, { rejected: 'server', code: '413' }],
  ['storage', 400, { rejected: 'server', code: 'storage' }],
] as const)('classifies code %s at status %s', (code, status, result) => {
  expect(classifySendError(code === null ? null : { code }, status)).toEqual(result);
});

describe('submitAppFeedback', () => {
  it('requires a client with session lookup', () => {
    expectTypeOf<Pick<AppFeedbackClient, 'auth'>>().toMatchTypeOf<{ auth: { getSession: unknown } }>();
  });

  it.each([true, false])('queues once, attempting an insert only if online (%s)', async (online) => {
    const storage = store();
    const { client, rows } = fakeClient(network);
    expect(await submitAppFeedback(client, row('1'), { userId: 'a', storage, online })).toBe('queued');
    expect(rows).toHaveLength(online ? 1 : 0);
    expect(readQueue(storage)).toEqual([entry('1')]);
  });

  it('binds the insert to the matching session and skips it after an account switch or sign-out', async () => {
    let currentUser: string | null = 'a';
    const headers: string[][] = [];
    const request = Promise.resolve(ok);
    const client = {
      auth: { getSession: async () => ({
        data: { session: currentUser ? { user: { id: currentUser }, access_token: 'test-access-token' } : null },
        error: null,
      }) },
      from: () => ({ insert: () => Object.assign(request, {
        setHeader: (name: string, value: string) => { headers.push([name, value]); return request; },
      }) }),
    } as unknown as AppFeedbackClient;
    const options = { userId: 'a', storage: store(), online: true };
    expect(await submitAppFeedback(client, row('1'), options)).toBe('sent');
    currentUser = 'b';
    expect(await submitAppFeedback(client, row('2'), options)).toEqual({ rejected: 'auth' });
    currentUser = null;
    expect(await submitAppFeedback(client, row('3'), options)).toEqual({ rejected: 'auth' });
    expect(headers).toEqual([['Authorization', 'Bearer test-access-token']]);
  });

  it('rejects when offline storage throws', async () => {
    const storage = { ...store(), setItem() { throw new Error('quota'); } };
    expect(await submitAppFeedback(fakeClient().client, row('1'), { userId: 'a', storage, online: false }))
      .toEqual({ rejected: 'storage' });
  });
});

describe('flushQueue', () => {
  it('drops other users’ pending and parked rows and sends own rows in order', async () => {
    const storage = store();
    storage.setItem('gym-plan:app-feedback:parked', JSON.stringify([entry('old', 'b'), entry('keep')]));
    for (const item of [entry('1'), entry('2', 'b'), entry('3')]) enqueue(storage, item);
    const { client, rows } = fakeClient();
    expect(await flushQueue(client, 'a', storage)).toEqual({ sent: 2, parked: 0, remaining: 0 });
    expect(rows).toEqual([row('1'), row('3')]);
    expect(readParked(storage)).toEqual([entry('keep')]);
  });

  it.each([network, expired, gatewayUnauthorized])('stops on status $status and leaves both entries pending', async (result) => {
    const storage = store();
    enqueue(storage, entry('1'));
    enqueue(storage, entry('2'));
    const { client, rows } = fakeClient(result);
    expect(await flushQueue(client, 'a', storage)).toEqual({ sent: 0, parked: 0, remaining: 2 });
    expect(rows).toEqual([row('1')]);
    expect(readQueue(storage)).toEqual([entry('1'), entry('2')]);
    expect(readParked(storage)).toEqual([]);
  });

  it.each([forbidden, gatewayTooLarge])('parks a $status rejection and continues', async (result) => {
    const storage = store();
    enqueue(storage, entry('1'));
    enqueue(storage, entry('2'));
    const { client, rows } = fakeClient(result, ok);
    expect(await flushQueue(client, 'a', storage)).toEqual({ sent: 1, parked: 1, remaining: 0 });
    expect(rows).toEqual([row('1'), row('2')]);
    expect(readParked(storage)).toEqual([entry('1')]);
  });

  it('shares the in-flight flush and preserves a concurrent enqueue', async () => {
    const storage = store();
    enqueue(storage, entry('1'));
    const { client, rows } = fakeClient(Promise.resolve(ok));
    const run = flushQueue(client, 'a', storage);
    expect(flushQueue(client, 'a', storage)).toBe(run);
    enqueue(storage, entry('2'));
    expect(await run).toEqual({ sent: 1, parked: 0, remaining: 1 });
    expect(rows).toEqual([row('1')]);
    expect(readQueue(storage)).toEqual([entry('2')]);
  });
});

it('reads inaccessible or corrupt storage as empty', () => {
  const storage = store();
  expect(readQueue({ ...storage, getItem() { throw new Error('blocked'); } })).toEqual([]);
  storage.setItem('gym-plan:app-feedback:pending', 'invalid');
  expect(readQueue(storage)).toEqual([]);
});

it.each([
  ['guest', true, false], ['signed-out', true, false], ['loading', true, false],
  ['signed-in', true, true], ['signed-in', false, false],
] as const)('gates state %s with cloud %s', (status, cloud, expected) => {
  const user = status === 'signed-in' ? { id: 'a', email: null, name: null } : null;
  const state: AuthState = { status, user, recovery: false, notice: null };
  expect(canSendAppFeedback(state, cloud)).toBe(expected);
});
