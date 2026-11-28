import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { parseWebviewMessage } from '../src/vscode/chat/protocol';

test('valid webview messages are accepted', () => {
  assert.deepEqual(parseWebviewMessage({ type: 'ready' }), { type: 'ready' });
  assert.deepEqual(parseWebviewMessage({ type: 'cancel' }), { type: 'cancel' });
  assert.deepEqual(parseWebviewMessage({ type: 'newConversation' }), { type: 'newConversation' });
  assert.deepEqual(parseWebviewMessage({ type: 'rerunQuery', queryIndex: 0 }), { type: 'rerunQuery', queryIndex: 0 });
  assert.deepEqual(parseWebviewMessage({ type: 'rerunQuery', queryIndex: 2 }), { type: 'rerunQuery', queryIndex: 2 });
  assert.deepEqual(parseWebviewMessage({ type: 'export' }), { type: 'export' });
  assert.deepEqual(parseWebviewMessage({ type: 'ask', text: 'Top sales?' }), { type: 'ask', text: 'Top sales?' });
  assert.deepEqual(parseWebviewMessage({ type: 'openSql', sql: 'SELECT 1' }), {
    type: 'openSql',
    sql: 'SELECT 1',
  });
  assert.deepEqual(parseWebviewMessage({ type: 'copySql', sql: 'SELECT 1' }), {
    type: 'copySql',
    sql: 'SELECT 1',
  });
  assert.deepEqual(parseWebviewMessage({ type: 'addTrustedSql', question: 'Q', sql: 'SELECT 1' }), {
    type: 'addTrustedSql',
    question: 'Q',
    sql: 'SELECT 1',
  });
  assert.deepEqual(parseWebviewMessage({ type: 'feedback', messageId: 'm-1', rating: 'POSITIVE' }), {
    type: 'feedback',
    messageId: 'm-1',
    rating: 'POSITIVE',
  });
  assert.deepEqual(
    parseWebviewMessage({ type: 'feedback', messageId: 'm-1', rating: 'NEGATIVE', comment: 'Wrong range' }),
    { type: 'feedback', messageId: 'm-1', rating: 'NEGATIVE', comment: 'Wrong range' },
  );
});

test('malformed or unknown webview messages are rejected', () => {
  const rejected: unknown[] = [
    undefined,
    null,
    0,
    'ask',
    [],
    {},
    { type: 42 },
    { type: 'unknown' },
    { type: 'ask' },
    { type: 'ask', text: '' },
    { type: 'ask', text: '   ' },
    { type: 'ask', text: 42 },
    { type: 'openSql' },
    { type: 'openSql', sql: '' },
    { type: 'copySql', sql: null },
    { type: 'addTrustedSql', question: 'Q' },
    { type: 'addTrustedSql', question: '', sql: 'SELECT 1' },
    { type: 'feedback' },
    { type: 'feedback', messageId: 'm-1' },
    { type: 'feedback', messageId: 'm-1', rating: 'MAYBE' },
    { type: 'feedback', messageId: '', rating: 'POSITIVE' },
    { type: 'feedback', messageId: 'm-1', rating: 'POSITIVE', comment: 42 },
    { type: 'rerunQuery' },
    { type: 'rerunQuery', queryIndex: -1 },
    { type: 'rerunQuery', queryIndex: 1.5 },
    { type: 'rerunQuery', queryIndex: '1' },
  ];
  for (const raw of rejected) {
    assert.equal(parseWebviewMessage(raw), undefined, `expected rejection for ${JSON.stringify(raw)}`);
  }
});

test('the webview script never assigns innerHTML', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', '..', 'media', 'chat.js'), 'utf8');
  assert.equal(/\.innerHTML\s*=/.test(script), false);
  assert.equal(/insertAdjacentHTML/.test(script), false);
  assert.match(script, /textContent/);
  assert.match(script, /acquireVsCodeApi/);
});
