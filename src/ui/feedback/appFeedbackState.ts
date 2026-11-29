import type { AppFeedbackKind } from '../../data/appFeedback';

const empty = { open: false, kind: 'idea' as AppFeedbackKind, text: '' };
let state = { ...empty, userId: null as string | null };
const listeners = new Set<() => void>();

function update(patch: Partial<typeof state>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const appFeedbackState = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  setOpen: (open: boolean) => update({ open }),
  setKind: (kind: AppFeedbackKind) => update({ kind }),
  setText: (text: string) => update({ text }),
  clear: () => update(empty),
  forUser(userId: string | null) {
    if (state.userId !== userId) update({ ...empty, userId });
  },
};
