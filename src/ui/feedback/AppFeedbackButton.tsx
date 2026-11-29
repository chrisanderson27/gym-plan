import { useEffect, useRef, useState } from 'preact/hooks';
import { appFeedbackStorage, buildAppFeedback, flushQueue, submitAppFeedback, type AppFeedbackRejection } from '../../data/appFeedback';
import type { AuthUser } from '../../sync/auth';
import { supabase } from '../../sync/client';
import { FeedbackIcon } from '../icons';
import { AppFeedbackSheet } from './AppFeedbackSheet';
import { appFeedbackState } from './appFeedbackState';

declare const __APP_VERSION__: string;
const version = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

function errorMessage(result: AppFeedbackRejection) {
  switch (result.rejected) {
    case 'auth':
    case 'permission':
      return "Couldn't send. Sign in again and retry.";
    case 'storage':
      return "Couldn't save offline. Your text is kept. Try again later.";
    case 'server':
      return `Couldn't send (${result.code}). Your text is kept. Try again later.`;
  }
}

export function AppFeedbackButton({ user }: { user: AuthUser }) {
  const [draft, setDraft] = useState(appFeedbackState.get);
  const [route, setRoute] = useState('#/');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{ text: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    const unsubscribe = appFeedbackState.subscribe(() => setDraft(appFeedbackState.get()));
    setDraft(appFeedbackState.get());
    return () => {
      unsubscribe();
      appFeedbackState.setOpen(false);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 2500);
    return () => clearTimeout(timer);
  }, [toast]);

  function open() {
    setRoute(location.hash || '#/');
    setError('');
    appFeedbackState.setOpen(true);
    void flushQueue(supabase!, user.id, appFeedbackStorage());
  }

  function close(clear = false) {
    if (clear) appFeedbackState.clear();
    else appFeedbackState.setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function send() {
    const { kind, text } = appFeedbackState.get();
    if (inFlight.current || !text.trim()) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    const row = buildAppFeedback({
      kind, body: text, route, user, env: {
        appVersion: version, userAgent: navigator.userAgent, viewport: { w: innerWidth, h: innerHeight },
      },
    });
    const result = await submitAppFeedback(supabase!, row, {
      userId: user.id, storage: appFeedbackStorage(), online: navigator.onLine,
    });
    inFlight.current = false;
    setSending(false);
    const latest = appFeedbackState.get();
    if (latest.userId !== user.id) return;
    if (typeof result === 'object') {
      setError(errorMessage(result));
    } else {
      if (latest.text === text && latest.kind === kind) close(true);
      setToast({ text: result === 'sent' ? 'Thanks — feedback sent' : "Saved — will send when you're back online" });
    }
  }

  return (
    <>
      <button ref={trigger} type="button" class="app-fb-fab" data-testid="app-feedback"
        aria-label="Send feedback" aria-haspopup="dialog" onClick={open}><FeedbackIcon /></button>
      {toast && <span role="status" class="app-fb-toast">{toast.text}</span>}
      {draft.open && draft.userId === user.id && (
        <AppFeedbackSheet kind={draft.kind} text={draft.text} route={route} version={version} sending={sending}
          error={error} onDismiss={() => close()} onCancel={() => close(true)} onSend={() => void send()} />
      )}
    </>
  );
}
