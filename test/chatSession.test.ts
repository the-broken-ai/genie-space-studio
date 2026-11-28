import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabricksApiError, OperationCancelledError, type PollOptions } from '../src/core/api/genieClient';
import type {
  AttachmentQueryResultResponse,
  GenieMessage,
  MessageFeedback,
  StartConversationResponse,
  StatementResponse,
} from '../src/core/api/types';
import {
  ChatSession,
  describeStatus,
  type ChatClient,
  type ChatEvent,
} from '../src/core/chat/chatSession';

const STATEMENT: StatementResponse = {
  statement_id: 'st-1',
  status: { state: 'SUCCEEDED' },
  manifest: {
    schema: {
      column_count: 3,
      columns: [
        { name: 'region_name', type_name: 'STRING' },
        { name: 'total_revenue', type_name: 'DECIMAL' },
        { name: 'deal_count', type_name: 'LONG' },
      ],
    },
    total_row_count: 3,
    truncated: false,
  },
  result: {
    chunk_index: 0,
    row_offset: 0,
    row_count: 2,
    data_array: [
      ['West', '1200000.00', '340'],
      ['East', '900000.50', '220'],
    ],
  },
};

const SECOND_STATEMENT: StatementResponse = {
  statement_id: 'st-2',
  status: { state: 'SUCCEEDED' },
  manifest: {
    schema: {
      column_count: 2,
      columns: [
        { name: 'order_day', type_name: 'DATE' },
        { name: 'orders', type_name: 'LONG' },
      ],
    },
    total_row_count: 1,
    truncated: false,
  },
  result: {
    chunk_index: 0,
    row_offset: 0,
    row_count: 1,
    data_array: [['2026-11-01', '42']],
  },
};

function completedMessage(overrides: Partial<GenieMessage> = {}): GenieMessage {
  return {
    message_id: 'm-1',
    conversation_id: 'c-1',
    space_id: 's-1',
    status: 'COMPLETED',
    attachments: [
      {
        attachment_id: 'a-text',
        text: { content: 'The West region leads.', purpose: 'TEXT_ATTACHMENT_PURPOSE_ANSWER' },
      },
      {
        attachment_id: 'a-clarify',
        text: { content: 'Do you mean the previous calendar month?', purpose: 'FOLLOW_UP_QUESTION' },
      },
      {
        attachment_id: 'a-query',
        query: {
          title: 'Top sales last month',
          query: 'SELECT region_name, SUM(revenue) FROM sales GROUP BY region_name',
          description: 'Revenue by region.',
          query_result_metadata: { row_count: 3 },
        },
      },
      { attachment_id: 'a-suggest', suggested_questions: { questions: ['Show top 5 by revenue', 'Compare to last quarter'] } },
    ],
    ...overrides,
  };
}

class FakeClient implements ChatClient {
  readonly calls: string[] = [];
  readonly feedback: Array<{ spaceId: string; conversationId: string; messageId: string; feedback: MessageFeedback }> = [];
  statuses = ['FETCHING_METADATA', 'ASKING_AI', 'EXECUTING_QUERY', 'COMPLETED'];
  message: GenieMessage = completedMessage();
  conversationId = 'c-1';

  async startConversation(_spaceId: string, _content: string): Promise<StartConversationResponse> {
    this.calls.push('start');
    return { message_id: 'm-1', conversation_id: this.conversationId, message: { message_id: 'm-1', conversation_id: this.conversationId } };
  }

  async createMessage(_spaceId: string, conversationId: string, _content: string): Promise<GenieMessage> {
    this.calls.push(`message:${conversationId}`);
    return { message_id: 'm-2', conversation_id: conversationId, status: 'SUBMITTED' };
  }

  async pollMessage(
    _spaceId: string,
    _conversationId: string,
    _messageId: string,
    options: PollOptions,
  ): Promise<GenieMessage> {
    this.calls.push('poll');
    for (const status of this.statuses) {
      options.onStatus?.(status);
    }
    return this.message;
  }

  async getAttachmentQueryResult(
    _spaceId: string,
    _conversationId: string,
    _messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse> {
    this.calls.push(`query-result:${attachmentId}`);
    return { statement_response: STATEMENT };
  }

  async executeAttachmentQuery(
    _spaceId: string,
    _conversationId: string,
    _messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse> {
    this.calls.push(`execute-query:${attachmentId}`);
    return { statement_response: STATEMENT };
  }

  async sendMessageFeedback(
    spaceId: string,
    conversationId: string,
    messageId: string,
    feedback: MessageFeedback,
  ): Promise<void> {
    this.feedback.push({ spaceId, conversationId, messageId, feedback });
  }
}

function sessionFor(client: FakeClient, events: ChatEvent[], maxRows?: number): ChatSession {
  return new ChatSession({
    client,
    spaceId: 's-1',
    timeoutMs: 5_000,
    initialDelayMs: 1,
    onEvent: (event) => events.push(event),
    maxRows,
  });
}

function assistantTurn(events: ChatEvent[]) {
  const assistant = events.find((event) => event.type === 'assistant');
  assert.ok(assistant && assistant.type === 'assistant', 'an assistant event is emitted');
  return assistant.turn;
}

test('ask starts a conversation, reports statuses and returns text, SQL and rows', async () => {
  const client = new FakeClient();
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('  Top sales last month  ');

  assert.deepEqual(
    events.map((event) => event.type),
    ['user', 'status', 'status', 'status', 'status', 'assistant'],
  );
  assert.deepEqual(events[0], { type: 'user', text: 'Top sales last month' });
  assert.deepEqual(
    events.filter((event) => event.type === 'status').map((event) => (event.type === 'status' ? event.label : '')),
    ['Reading metadata…', 'Asking the model…', 'Executing the query…', 'Completed.'],
  );
  const turn = assistantTurn(events);
  assert.equal(turn.messageId, 'm-1');
  assert.deepEqual(turn.texts, ['The West region leads.']);
  assert.deepEqual(turn.followUpQuestions, ['Do you mean the previous calendar month?']);
  assert.equal(turn.queries.length, 1);
  const query = turn.queries[0];
  assert.equal(query.attachmentId, 'a-query');
  assert.equal(query.sqlTitle, 'Top sales last month');
  assert.match(query.sql ?? '', /SELECT region_name/);
  assert.equal(query.description, 'Revenue by region.');
  assert.deepEqual(query.columns.map((column) => column.name), ['region_name', 'total_revenue', 'deal_count']);
  assert.deepEqual(query.columns.map((column) => column.numeric), [false, true, true]);
  assert.equal(query.rows.length, 2);
  assert.deepEqual(query.rows[0], ['West', '1200000.00', '340']);
  assert.equal(query.totalRows, 3);
  assert.equal(query.truncated, false);
  assert.equal(query.queryExpired, false);
  assert.deepEqual(turn.suggestedQuestions, ['Show top 5 by revenue', 'Compare to last quarter']);
  assert.equal(session.currentConversationId, 'c-1');
  assert.equal(session.history.length, 2);
  assert.deepEqual(client.calls.slice(0, 1), ['start']);
  assert.ok(client.calls.includes('query-result:a-query'));
});

test('caps result rows and reports truncation', async () => {
  const client = new FakeClient();
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events, 1);
  await session.ask('Top sales');
  const query = assistantTurn(events).queries[0];
  assert.equal(query.rows.length, 1);
  assert.equal(query.truncated, true);
  assert.equal(query.totalRows, 3);
});

test('every query attachment gets its own SQL and result table', async () => {
  const client = new FakeClient();
  client.message = completedMessage({
    attachments: [
      {
        attachment_id: 'a-text',
        text: { content: 'Two queries follow.', purpose: 'TEXT_ATTACHMENT_PURPOSE_ANSWER' },
      },
      {
        attachment_id: 'a-q1',
        query: { title: 'Revenue by region', query: 'SELECT region_name, SUM(revenue) FROM sales GROUP BY 1' },
      },
      {
        attachment_id: 'a-q2',
        query: { title: 'Orders per day', query: 'SELECT order_day, COUNT(*) FROM orders GROUP BY 1' },
      },
      { attachment_id: 'a-suggest', suggested_questions: { questions: ['Compare regions'] } },
    ],
  });
  client.getAttachmentQueryResult = async (_spaceId, _conversationId, _messageId, attachmentId) => {
    client.calls.push(`query-result:${attachmentId}`);
    return { statement_response: attachmentId === 'a-q2' ? SECOND_STATEMENT : STATEMENT };
  };

  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('Revenue and orders');

  const turn = assistantTurn(events);
  assert.equal(turn.queries.length, 2, 'both query attachments are kept, not just the first');
  assert.deepEqual(
    turn.queries.map((query) => query.attachmentId),
    ['a-q1', 'a-q2'],
  );
  assert.deepEqual(
    turn.queries.map((query) => query.sql),
    ['SELECT region_name, SUM(revenue) FROM sales GROUP BY 1', 'SELECT order_day, COUNT(*) FROM orders GROUP BY 1'],
  );
  assert.deepEqual(
    turn.queries.map((query) => query.sqlTitle),
    ['Revenue by region', 'Orders per day'],
  );
  assert.deepEqual(
    turn.queries[0].columns.map((column) => column.name),
    ['region_name', 'total_revenue', 'deal_count'],
  );
  assert.deepEqual(
    turn.queries[1].columns.map((column) => column.name),
    ['order_day', 'orders'],
  );
  assert.deepEqual(turn.queries[1].rows, [['2026-11-01', '42']]);
  assert.deepEqual(
    client.calls.filter((call) => call.startsWith('query-result:')),
    ['query-result:a-q1', 'query-result:a-q2'],
    'each result is fetched with its own attachment id, in order',
  );
});

test('only the expired attachment is re-run, and its table is replaced', async () => {
  const client = new FakeClient();
  client.message = completedMessage({
    attachments: [
      { attachment_id: 'a-q1', query: { title: 'First', query: 'SELECT 1' } },
      { attachment_id: 'a-q2', query: { title: 'Second', query: 'SELECT 2' } },
    ],
  });
  client.getAttachmentQueryResult = async (_spaceId, _conversationId, _messageId, attachmentId) => {
    client.calls.push(`query-result:${attachmentId}`);
    if (attachmentId === 'a-q2') {
      throw new DatabricksApiError('The query result expired.', 410, 'QUERY_RESULT_EXPIRED');
    }
    return { statement_response: STATEMENT };
  };
  client.executeAttachmentQuery = async (_spaceId, _conversationId, _messageId, attachmentId) => {
    client.calls.push(`execute-query:${attachmentId}`);
    return { statement_response: SECOND_STATEMENT };
  };

  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('Two queries');
  const turn = assistantTurn(events);
  assert.equal(turn.queries[0].queryExpired, false);
  assert.equal(turn.queries[0].rows.length, 2);
  assert.equal(turn.queries[1].queryExpired, true);
  assert.equal(turn.queries[1].rows.length, 0);

  await session.rerunQuery(1);
  assert.ok(client.calls.includes('execute-query:a-q2'));
  assert.equal(client.calls.filter((call) => call.startsWith('execute-query:')).length, 1);
  const result = events.find((event) => event.type === 'queryResult');
  assert.ok(result && result.type === 'queryResult');
  assert.equal(result.messageId, 'm-1');
  assert.equal(result.queryIndex, 1);
  assert.deepEqual(result.result.rows, [['2026-11-01', '42']]);
  assert.equal(turn.queries[1].queryExpired, false);
  assert.equal(turn.queries[1].rows.length, 1);
  assert.equal(turn.queries[0].rows.length, 2, 'the other query keeps its own result');
});

test('a follow-up uses createMessage on the same conversation', async () => {
  const client = new FakeClient();
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('First question');
  client.message = completedMessage({ message_id: 'm-2' });
  await session.ask('And by region?');

  assert.deepEqual(client.calls.filter((call) => call.startsWith('message:')), ['message:c-1']);
  assert.equal(session.currentConversationId, 'c-1');
  assert.equal(session.history.filter((entry) => entry.kind === 'user').length, 2);
});

test('cancel aborts polling without emitting an assistant turn', async () => {
  const client = new FakeClient();
  let aborted = false;
  client.pollMessage = (_spaceId, _conversationId, _messageId, options) =>
    new Promise<GenieMessage>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new OperationCancelledError());
      });
    });
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  const pending = session.ask('A long question');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.busy, true);
  session.cancel();
  await pending;
  assert.equal(aborted, true);
  assert.equal(session.busy, false);
  assert.equal(events.some((event) => event.type === 'assistant'), false);
  assert.equal(events.some((event) => event.type === 'error'), false);
});

test('an expired query result can be re-run with execute-query', async () => {
  const client = new FakeClient();
  client.getAttachmentQueryResult = async () => {
    client.calls.push('query-result');
    throw new DatabricksApiError('The query result expired.', 410, 'QUERY_RESULT_EXPIRED');
  };
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('Top sales');

  const turn = assistantTurn(events);
  assert.equal(turn.queries.length, 1);
  assert.equal(turn.queries[0].queryExpired, true);
  assert.equal(turn.queries[0].rows.length, 0);

  await session.rerunQuery(0);
  assert.ok(client.calls.includes('execute-query:a-query'));
  const result = events.find((event) => event.type === 'queryResult');
  assert.ok(result && result.type === 'queryResult');
  assert.equal(result.messageId, 'm-1');
  assert.equal(result.queryIndex, 0);
  assert.equal(result.result.rows.length, 2);
  assert.equal(turn.queries[0].queryExpired, false);
  assert.equal(turn.queries[0].rows.length, 2);
});

test('feedback is posted with the conversation and message ids', async () => {
  const client = new FakeClient();
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('Top sales');
  await session.sendFeedback('m-1', 'NEGATIVE', 'The date range is wrong.');
  assert.deepEqual(client.feedback, [
    {
      spaceId: 's-1',
      conversationId: 'c-1',
      messageId: 'm-1',
      feedback: { rating: 'NEGATIVE', comment: 'The date range is wrong.' },
    },
  ]);
  await session.sendFeedback('m-1', 'POSITIVE');
  assert.deepEqual(client.feedback[1].feedback, { rating: 'POSITIVE' });
});

test('request failures become an error event, and newConversation resets state', async () => {
  const client = new FakeClient();
  client.startConversation = async () => {
    throw new DatabricksApiError('No access to this space.', 403, 'PERMISSION_DENIED');
  };
  const events: ChatEvent[] = [];
  const session = sessionFor(client, events);
  await session.ask('Hello');
  const error = events.find((event) => event.type === 'error');
  assert.ok(error && error.type === 'error');
  assert.equal(error.errorType, 'PERMISSION_DENIED');
  assert.equal(error.message, 'No access to this space.');

  session.newConversation();
  assert.equal(session.currentConversationId, undefined);
  assert.equal(session.history.length, 0);
  assert.equal(events[events.length - 1].type, 'reset');
});

test('describeStatus gives every known status a friendly label', () => {
  assert.equal(describeStatus('FETCHING_METADATA'), 'Reading metadata…');
  assert.equal(describeStatus('FILTERING_CONTEXT'), 'Filtering context…');
  assert.equal(describeStatus('PENDING_WAREHOUSE'), 'Waiting for the SQL warehouse…');
  assert.equal(describeStatus('SOMETHING_NEW'), 'SOMETHING_NEW');
});
