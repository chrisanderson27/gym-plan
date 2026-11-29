import { isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthState, AuthUser } from '../sync/auth';
import { isCloudConfigured } from '../sync/client';
import type { Database } from '../sync/database.types';
import { newId } from './ids';

export type AppFeedbackKind = 'bug' | 'idea';
export type AppFeedbackRow = Pick<Database['public']['Tables']['app_feedback']['Insert'],
  'id' | 'kind' | 'body' | 'route' | 'app_version' | 'user_agent' | 'viewport' | 'email'>;
type QueueEntry = { userId: string; row: AppFeedbackRow };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type AppFeedbackClient = Pick<SupabaseClient<Database>, 'from'> & {
  auth: Pick<SupabaseClient<Database>['auth'], 'getSession'>;
};
export type AppFeedbackRejection =
  | { rejected: 'auth' }
  | { rejected: 'permission' }
  | { rejected: 'storage' }
  | { rejected: 'server'; code: string };
type SendResult = 'sent' | 'queued' | AppFeedbackRejection;

const PENDING = 'gym-plan:app-feedback:pending';
const PARKED = 'gym-plan:app-feedback:parked';
const parkedChanges = new EventTarget();

export function appFeedbackStorage(): Store | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function buildAppFeedback({ kind, body, route, user, env }: {
  kind: AppFeedbackKind;
  body: string;
  route: string;
  user: Pick<AuthUser, 'email'>;
  env: { appVersion: string; userAgent: string; viewport: { w: number; h: number } };
}): AppFeedbackRow {
  return {
    id: newId(), kind, body: body.trim(), route, app_version: env.appVersion,
    user_agent: env.userAgent, viewport: `${env.viewport.w}x${env.viewport.h}`, email: user.email,
  };
}

export function classifySendError(error: { code?: string } | null, status: number): SendResult {
  if (!error || error.code === '23505') return 'sent';
  if (status === 0 || status >= 500 || status === 408 || status === 429) return 'queued';
  if (status === 401 || ['PGRST301', 'PGRST302', 'PGRST303'].includes(error.code ?? '')) {
    return { rejected: 'auth' };
  }
  if (error.code === '42501') return { rejected: 'permission' };
  return { rejected: 'server', code: error.code || String(status) };
}

async function send(client: AppFeedbackClient, { userId, row }: QueueEntry): Promise<SendResult> {
  try {
    // Bind the request to the verified session even if auth changes while it is in flight.
    const { data, error } = await client.auth.getSession();
    if (isAuthRetryableFetchError(error)) return 'queued';
    if (error || data.session?.user.id !== userId) return { rejected: 'auth' };
    const { error: insertError, status } = await client.from('app_feedback').insert(row)
      .setHeader('Authorization', `Bearer ${data.session.access_token}`);
    return classifySendError(insertError, status);
  } catch {
    return 'queued';
  }
}

function read(storage: Store | undefined, key: string): QueueEntry[] {
  try {
    const entries: unknown = JSON.parse(storage?.getItem(key) ?? '[]');
    if (!Array.isArray(entries)) return [];
    return entries.filter((entry): entry is QueueEntry =>
      typeof entry?.userId === 'string' && typeof entry.row?.id === 'string' && typeof entry.row.body === 'string');
  } catch {
    return [];
  }
}

function write(storage: Store | undefined, key: string, entries: QueueEntry[]): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(entries));
    if (key === PARKED) parkedChanges.dispatchEvent(new Event('change'));
    return true;
  } catch {
    return false;
  }
}

export const readQueue = (storage: Store | undefined) => read(storage, PENDING);
export const readParked = (storage: Store | undefined) => read(storage, PARKED);

export function subscribeParkedFeedback(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === PARKED || event.key === null) listener();
  };
  parkedChanges.addEventListener('change', listener);
  globalThis.window?.addEventListener('storage', onStorage);
  return () => {
    parkedChanges.removeEventListener('change', listener);
    globalThis.window?.removeEventListener('storage', onStorage);
  };
}

export function enqueue(storage: Store | undefined, entry: QueueEntry): boolean {
  return write(storage, PENDING, [...readQueue(storage), entry]);
}

export async function submitAppFeedback(client: AppFeedbackClient, row: AppFeedbackRow, { userId, storage, online }: {
  userId: string; storage: Store | undefined; online: boolean;
}): Promise<SendResult> {
  const entry = { userId, row };
  const result = online === false ? 'queued' : await send(client, entry);
  return result === 'queued' && !enqueue(storage, entry) ? { rejected: 'storage' } : result;
}

type FlushResult = { sent: number; parked: number; remaining: number };
let inFlight: Promise<FlushResult> | undefined;

export function flushQueue(client: AppFeedbackClient, userId: string, storage: Store | undefined): Promise<FlushResult> {
  return inFlight ??= flush(client, userId, storage).finally(() => { inFlight = undefined; });
}

async function flush(client: AppFeedbackClient, userId: string, storage: Store | undefined): Promise<FlushResult> {
  for (const key of [PENDING, PARKED]) {
    const entries = read(storage, key);
    const own = entries.filter((entry) => entry.userId === userId);
    if (own.length !== entries.length) write(storage, key, own);
  }

  let sent = 0;
  let parked = 0;
  for (const entry of readQueue(storage).filter((entry) => entry.userId === userId)) {
    const result = await send(client, entry);
    if (result === 'queued' || (typeof result === 'object' && result.rejected === 'auth')) break;
    if (result === 'sent') {
      sent++;
    } else {
      const entries = readParked(storage);
      if (!entries.some(({ row }) => row.id === entry.row.id) && !write(storage, PARKED, [...entries, entry])) break;
      parked++;
    }
    if (!write(storage, PENDING, readQueue(storage).filter(({ row }) => row.id !== entry.row.id))) break;
  }
  return { sent, parked, remaining: readQueue(storage).length };
}

export function canSendAppFeedback(state: AuthState, cloud = isCloudConfigured): boolean {
  return cloud && state.status === 'signed-in' && !!state.user;
}
