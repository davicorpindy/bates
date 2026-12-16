import { expect, it } from 'vitest';
import { conversationReceipts } from './acknowledgments.js';

it('requires explicit agent acknowledgment of the current operator reply', () => {
  const question = { id: '1', author_type: 'user', author_id: 'operator', body: 'Proceed', created_at: 'now', edited_at: null };
  const ack = { ...question, id: '2', author_type: 'agent', author_id: 'worker', body: '[bates-ack:1:now]\nProceeding' };
  expect(conversationReceipts([question, ack]).confirmed.get('1')).toEqual(new Set(['worker']));
  expect(conversationReceipts([{ ...question, edited_at: 'later' }, ack]).confirmed.size).toBe(0);
  expect(conversationReceipts([question, { ...ack, author_type: 'user' }]).confirmed.size).toBe(0);
  expect(conversationReceipts([question, { ...ack, body: 'working' }]).confirmed.size).toBe(0);
});
