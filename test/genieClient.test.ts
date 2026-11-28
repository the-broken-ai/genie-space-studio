import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DatabricksApiError,
  GenieClient,
  OperationCancelledError,
  PollTimeoutError,
  resolveConversationId,
  retryAfterMs,
} from '../src/core/api/genieClient';
import type { GenieMessage, GenieMessageStatus } from '../src/core/api/types';
import type { FetchFn } from '../src/core/auth/types';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function makeClient(
  handler: (call: RecordedCall, index: number) => Response | Promise<Response>,
  options: {
    getToken?: (force?: boolean) => Promise<string>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): { client: GenieClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchFn = async (input, init) => {
    const headers = new Headers(init?.headers);
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const client = new GenieClient({
    host: 'https://dbc-test.cloud.databricks.com',
    getToken: options.getToken ?? (async () => 'token-1'),
    fetchFn,
    sleep: options.sleep,
    now: options.now,
    userAgent: 'genie-space-studio/test',
  });
  return { client, calls };
}

const ACTIVE_MESSAGE: GenieMessage = {
  space_id: '3c409c00b54a44c79f79da06b82460e2',
  conversation_id: '6a64adad2e664ee58de08488f986af3e',
  message_id: 'e1ef34712a29169db030324fd0e1df5f',
  status: 'COMPLETED',
  content: 'Give me top sales for last month',
};

test('listAllSpaces follows next_page_token', async () => {
  const { client, calls } = makeClient((call) =>
    call.url.includes('page_token=page-2')
      ? jsonResponse({ spaces: [{ space_id: 'b' }] })
      : jsonResponse({ spaces: [{ space_id: 'a' }], next_page_token: 'page-2' }),
  );
  const spaces = await client.listAllSpaces();
  assert.deepEqual(spaces.map((space) => space.space_id), ['a', 'b']);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /page_size=100/);
  assert.match(calls[1].url, /page_token=page-2/);
  assert.equal(calls[0].headers.authorization, 'Bearer token-1');
  assert.equal(calls[0].headers['user-agent'], 'genie-space-studio/test');
});

test('getSpace requests serialized_space and returns the etag', async () => {
  const { client, calls } = makeClient(() =>
    jsonResponse({ space_id: 'space-1', etag: 'etag-1', serialized_space: '{"version":2}' }),
  );
  const space = await client.getSpace('space-1', true);
  assert.equal(space.etag, 'etag-1');
  assert.equal(space.serialized_space, '{"version":2}');
  assert.match(calls[0].url, /\/api\/2\.0\/genie\/spaces\/space-1\?include_serialized_space=true$/);
});

test('getSpace omits include_serialized_space when not requested', async () => {
  const { client, calls } = makeClient(() => jsonResponse({ space_id: 'space-1' }));
  await client.getSpace('space-1', false);
  assert.ok(!calls[0].url.includes('include_serialized_space'));
});

test('updateSpace sends PATCH with serialized_space and etag', async () => {
  const { client, calls } = makeClient(() => jsonResponse({ space_id: 'space-1', etag: 'etag-2' }));
  const updated = await client.updateSpace('space-1', {
    serialized_space: '{"version":2}',
    etag: 'etag-1',
  });
  assert.equal(updated.etag, 'etag-2');
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), { serialized_space: '{"version":2}', etag: 'etag-1' });
});

test('createSpace, trashSpace, warehouses and me use the documented endpoints', async () => {
  const { client, calls } = makeClient((call) => {
    if (call.method === 'DELETE') {
      return jsonResponse({});
    }
    if (call.url.includes('/sql/warehouses')) {
      return jsonResponse({ warehouses: [{ id: 'wh-1', name: 'sql' }] });
    }
    if (call.url.includes('/scim/v2/Me')) {
      return jsonResponse({ userName: 'user@example.com' });
    }
    return jsonResponse({ space_id: 'space-9', etag: 'e' });
  });
  const created = await client.createSpace({ warehouse_id: 'wh-1', serialized_space: '{}', title: 'T' });
  assert.equal(created.space_id, 'space-9');
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
    warehouse_id: 'wh-1',
    serialized_space: '{}',
    title: 'T',
  });
  await client.trashSpace('space-9');
  assert.equal(calls[1].method, 'DELETE');
  assert.match(calls[1].url, /\/spaces\/space-9$/);
  const warehouses = await client.listWarehouses();
  assert.equal(warehouses.warehouses?.[0].id, 'wh-1');
  const me = await client.me();
  assert.equal(me.userName, 'user@example.com');
});

test('a 401 is retried once with a forced token refresh', async () => {
  const tokenCalls: boolean[] = [];
  const { client, calls } = makeClient(
    (_call, index) => (index === 0 ? jsonResponse({ message: 'unauthorized' }, 401) : jsonResponse({ spaces: [] })),
    {
      getToken: async (force) => {
        tokenCalls.push(Boolean(force));
        return force ? 'token-2' : 'token-1';
      },
    },
  );
  await client.listSpaces();
  assert.deepEqual(tokenCalls, [false, true]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.authorization, 'Bearer token-1');
  assert.equal(calls[1].headers.authorization, 'Bearer token-2');
});

test('429 honors Retry-After and backs off up to three times', async () => {
  const sleeps: number[] = [];
  const { client, calls } = makeClient(
    (_call, index) =>
      index === 0
        ? jsonResponse({ message: 'slow down' }, 429, { 'retry-after': '2' })
        : index === 1
          ? jsonResponse({ message: 'unavailable' }, 503)
          : jsonResponse({ spaces: [] }),
    { sleep: async (ms) => { sleeps.push(ms); } },
  );
  await client.listSpaces();
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [2000, 1000]);
});

// Fake token, assembled at runtime so secret scanners don't flag the fixture.
const FAKE_TOKEN = ['dapi', '0123456789abcdef', '01234567'].join('');

test('non-2xx responses become DatabricksApiError with a redacted message', async () => {
  const { client } = makeClient(() =>
    jsonResponse(
      { error_code: 'GENIE_SPACE_NOT_FOUND', message: `missing space for token ${FAKE_TOKEN}` },
      404,
    ),
  );
  await assert.rejects(
    () => client.getSpace('nope', true),
    (err: unknown) => {
      assert.ok(err instanceof DatabricksApiError);
      assert.equal(err.status, 404);
      assert.equal(err.errorCode, 'GENIE_SPACE_NOT_FOUND');
      assert.ok(!err.message.includes(FAKE_TOKEN));
      assert.match(err.message, /missing space/);
      return true;
    },
  );
});

test('pollMessage reports statuses and uses 1s ×1.5 backoff', async () => {
  const statuses: GenieMessageStatus[] = ['SUBMITTED', 'ASKING_AI', 'EXECUTING_QUERY', 'COMPLETED'];
  const seen: string[] = [];
  const sleeps: number[] = [];
  const clientWithSleep = new GenieClient({
    host: 'https://dbc-test.cloud.databricks.com',
    getToken: async () => 't',
    fetchFn: async () => jsonResponse({ ...ACTIVE_MESSAGE, status: statuses.shift() ?? 'COMPLETED' }),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 0,
  });
  const message = await clientWithSleep.pollMessage('s', 'c', 'm', {
    timeoutMs: 60_000,
    onStatus: (status) => seen.push(status),
  });
  assert.equal(message.status, 'COMPLETED');
  assert.deepEqual(seen, ['SUBMITTED', 'ASKING_AI', 'EXECUTING_QUERY', 'COMPLETED']);
  assert.deepEqual(sleeps, [1000, 1500, 2250]);
});

test('pollMessage times out and respects cancellation', async () => {
  let clock = 0;
  const timeoutClient = new GenieClient({
    host: 'https://dbc-test.cloud.databricks.com',
    getToken: async () => 't',
    fetchFn: async () => jsonResponse({ ...ACTIVE_MESSAGE, status: 'ASKING_AI' }),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
  await assert.rejects(
    () => timeoutClient.pollMessage('s', 'c', 'm', { timeoutMs: 2000 }),
    PollTimeoutError,
  );

  const controller = new AbortController();
  const abortClient = new GenieClient({
    host: 'https://dbc-test.cloud.databricks.com',
    getToken: async () => 't',
    fetchFn: async () => jsonResponse({ ...ACTIVE_MESSAGE, status: 'ASKING_AI' }),
    sleep: async () => {
      controller.abort();
    },
    now: () => 0,
  });
  await assert.rejects(
    () => abortClient.pollMessage('s', 'c', 'm', { timeoutMs: 60_000, signal: controller.signal }),
    OperationCancelledError,
  );
});

test('attachment query result and execute-query use the documented paths', async () => {
  const statement = { statement_id: 'st-1', status: { state: 'SUCCEEDED' }, result: { data_array: [['West']] } };
  const { client, calls } = makeClient(() => jsonResponse({ statement_response: statement }));
  const result = await client.getAttachmentQueryResult('s', 'c', 'm', 'a');
  assert.equal(result.statement_response?.statement_id, 'st-1');
  assert.match(
    calls[0].url,
    /\/spaces\/s\/conversations\/c\/messages\/m\/attachments\/a\/query-result$/,
  );
  await client.executeAttachmentQuery('s', 'c', 'm', 'a');
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].url, /\/attachments\/a\/execute-query$/);
});

test('sendMessageFeedback posts the documented rating and comment', async () => {
  const { client, calls } = makeClient(() => jsonResponse({}));
  await client.sendMessageFeedback('s', 'c', 'm', { rating: 'NEGATIVE', comment: 'Wrong date range.' });
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, /\/spaces\/s\/conversations\/c\/messages\/m\/feedback$/);
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), { rating: 'NEGATIVE', comment: 'Wrong date range.' });
  await client.sendMessageFeedback('s', 'c', 'm', { rating: 'POSITIVE' });
  assert.deepEqual(JSON.parse(calls[1].body ?? '{}'), { rating: 'POSITIVE' });
});

test('startConversation reads the conversation id from the message when needed', async () => {
  const { client, calls } = makeClient(() =>
    jsonResponse({
      message_id: 'm-1',
      message: { message_id: 'm-1', conversation_id: 'c-1', status: 'SUBMITTED' },
    }),
  );
  const response = await client.startConversation('s', 'hello');
  assert.equal(resolveConversationId(response), 'c-1');
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), { content: 'hello' });
  assert.match(calls[0].url, /\/spaces\/s\/start-conversation$/);
});

test('benchmark evaluation flow: create, poll, list and details', async () => {
  const runRunning = {
    eval_run_id: 'run-1',
    eval_run_status: 'RUNNING',
    num_questions: 2,
    num_done: 0,
  };
  const runDone = { ...runRunning, eval_run_status: 'DONE', num_done: 2, num_correct: 1 };
  const { client, calls } = makeClient((call) => {
    if (call.method === 'POST') {
      return jsonResponse(runRunning);
    }
    if (call.url.includes('/results/result-1')) {
      return jsonResponse({ result_id: 'result-1', space_id: 's', benchmark_question_id: 'q-1', assessment: 'GOOD' });
    }
    if (call.url.includes('/results')) {
      return jsonResponse({
        eval_results: [
          {
            result_id: 'result-1',
            space_id: 's',
            benchmark_question_id: 'q-1',
            status: 'DONE',
            question: 'Q1',
            benchmark_answer: 'SELECT 1',
          },
        ],
      });
    }
    if (call.url.endsWith('/eval-runs/run-1')) {
      return jsonResponse(runDone);
    }
    return jsonResponse({});
  });
  const created = await client.createEvalRun('s', ['q-1', 'q-2']);
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), { benchmark_question_ids: ['q-1', 'q-2'] });
  const finished = await client.pollEvalRun('s', created.eval_run_id ?? '', {
    timeoutMs: 60_000,
    initialDelayMs: 1,
    maxDelayMs: 1,
  });
  assert.equal(finished.eval_run_status, 'DONE');
  const results = await client.listAllEvalResults('s', 'run-1');
  assert.equal(results.length, 1);
  const details = await client.getEvalResultDetails('s', 'run-1', 'result-1');
  assert.equal(details.assessment, 'GOOD');
  assert.match(calls[calls.length - 1].url, /\/eval-runs\/run-1\/results\/result-1$/);
});

test('createEvalRun without ids sends an empty object', async () => {
  const { client, calls } = makeClient(() => jsonResponse({ eval_run_id: 'run-2', eval_run_status: 'RUNNING' }));
  await client.createEvalRun('s');
  assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {});
});

test('retryAfterMs parses seconds and HTTP dates', () => {
  assert.equal(retryAfterMs('3', 0), 3000);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4_000), 6000);
  assert.equal(retryAfterMs(undefined, 0), undefined);
  assert.equal(retryAfterMs('garbage', 0), undefined);
});

// Shape captured from a live Databricks Free Edition workspace on 2026-11-28 for a wrong PAT:
// HTTP 403 {"error_code":403,"message":"Invalid access token. [ReqId: ...]"}
test('a rejected PAT (403, numeric error_code) becomes a string code with a hint, and is not retried', async () => {
  const { client, calls } = makeClient(() =>
    jsonResponse({ error_code: 403, message: 'Invalid access token. [ReqId: 1234]' }, 403),
  );
  await assert.rejects(
    () => client.me(),
    (err: unknown) => {
      assert.ok(err instanceof DatabricksApiError);
      assert.equal(err.status, 403);
      assert.equal(err.errorCode, '403');
      assert.match(err.message, /Invalid access token\./);
      assert.match(err.message, /wrong, expired or revoked/);
      return true;
    },
  );
  assert.equal(calls.length, 1);
});

test('an etag conflict from a live workspace (409 ABORTED) is recognised', async () => {
  const { etagConflict } = await import('../src/core/api/errors');
  const { client } = makeClient(() =>
    jsonResponse(
      {
        error_code: 'ABORTED',
        message:
          'Space configuration has been modified since this export was taken. Re-export the space and merge your changes, or omit the etag to skip conflict detection.',
      },
      409,
    ),
  );
  await assert.rejects(
    () => client.updateSpace('s1', { serialized_space: '{}', etag: 'old' }),
    (err: unknown) => {
      assert.equal(etagConflict(err), true);
      return true;
    },
  );
});
