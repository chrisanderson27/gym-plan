import { beforeEach, expect, it } from 'vitest';
import { appFeedbackState as draft } from './appFeedbackState';

beforeEach(() => {
  draft.forUser('a');
  draft.setOpen(true);
  draft.setKind('bug');
  draft.setText('kept text');
});

it('keeps the draft across dismissal and reopen', () => {
  draft.setOpen(false);
  draft.setOpen(true);
  expect(draft.get()).toEqual({ userId: 'a', open: true, kind: 'bug', text: 'kept text' });
});

it('clears and closes on Send or Cancel', () => {
  draft.clear();
  expect(draft.get()).toEqual({ userId: 'a', open: false, kind: 'idea', text: '' });
});

it('keeps the draft for the same user', () => {
  draft.forUser('a');
  expect(draft.get()).toEqual({ userId: 'a', open: true, kind: 'bug', text: 'kept text' });
});

it.each(['b', null])('clears and closes when the user changes to %s', (userId) => {
  draft.forUser(userId);
  expect(draft.get()).toEqual({ userId, open: false, kind: 'idea', text: '' });
});
