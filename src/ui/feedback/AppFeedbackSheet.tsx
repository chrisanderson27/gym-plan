import { useEffect, useRef } from 'preact/hooks';
import type { AppFeedbackKind } from '../../data/appFeedback';
import { Sheet } from '../Sheet';
import { appFeedbackState } from './appFeedbackState';

function grow(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight}px`;
}

export function AppFeedbackSheet({ kind, text, route, version, sending, error, onDismiss, onCancel, onSend }: {
  kind: AppFeedbackKind;
  text: string;
  route: string;
  version: string;
  sending: boolean;
  error: string;
  onDismiss: () => void;
  onCancel: () => void;
  onSend: () => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (textarea.current) {
      grow(textarea.current);
      textarea.current.focus();
    }
  }, []);

  const disabled = sending || text.trim() === '';
  return (
    <Sheet label="Send feedback" onClose={onDismiss}>
      <h2>Send feedback</h2>
      <div class="chips">
        {(['bug', 'idea'] as const).map((option) => (
          <button key={option} type="button" class={kind === option ? 'chip on' : 'chip'}
            aria-pressed={kind === option} data-testid={`app-feedback-kind-${option}`}
            onClick={() => appFeedbackState.setKind(option)}>
            {option === 'bug' ? 'Bug' : 'Idea'}
          </button>
        ))}
      </div>
      <textarea ref={textarea} aria-label="Feedback" placeholder="What did you notice?" data-testid="app-feedback-text"
        rows={3} value={text} onInput={(event) => {
          grow(event.currentTarget);
          appFeedbackState.setText(event.currentTarget.value);
        }} onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
            event.preventDefault();
            if (!disabled) onSend();
          }
        }} />
      <p class="dim" data-testid="app-feedback-context">Logs page: {route} · v{version}</p>
      {error && <p class="warn" role="alert">{error}</p>}
      <div class="sheet-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" class="primary" data-testid="app-feedback-send" disabled={disabled} onClick={onSend}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </Sheet>
  );
}
