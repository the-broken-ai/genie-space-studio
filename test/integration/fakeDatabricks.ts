import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A tiny stand-in for a Databricks workspace. It implements only the Genie endpoints the extension
 * calls, copies response shapes from the official Databricks API reference, pages the space list over two pages, checks
 * etags on PATCH and progresses a message through SUBMITTED → ASKING_AI → EXECUTING_QUERY →
 * COMPLETED across polls. Every request is recorded for assertions (`GET /__test__/requests`).
 */

export interface RecordedRequest {
  method: string;
  path: string;
  authorization?: string;
  body?: unknown;
}

export interface FakeDatabricksOptions {
  token: string;
  /** Path to a serialized_space fixture returned for the "Sales Analytics" space. */
  spaceFixture: string;
}

export interface FakeDatabricksServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

interface SpaceRecord {
  space_id: string;
  title: string;
  description: string;
  warehouse_id: string;
  create_time: string;
  update_time: string;
  serialized_space?: string;
  etag?: string;
}

interface StoredMessage {
  id: string;
  conversationId: string;
  content: string;
  polls: number;
}

const LINE_ARRAY_KEYS = new Set(['content', 'question', 'sql', 'instruction', 'comment', 'description', 'usage_guidance']);

/** Mimics the workspace: join a line array and split it again after every newline (not join spec sql pairs). */
function resplitLineArrays(value: unknown, key?: string, inJoinSpec = false): unknown {
  if (Array.isArray(value)) {
    if (key && !(inJoinSpec && key === 'sql') && LINE_ARRAY_KEYS.has(key) && value.every((part) => typeof part === 'string')) {
      return (value.join('') as string).match(/[^\n]*\n|[^\n]+$/g) ?? [];
    }
    return value.map((item) => resplitLineArrays(item, undefined, inJoinSpec));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([name, child]) => [name, resplitLineArrays(child, name, inJoinSpec || name === 'join_specs')]),
    );
  }
  return value;
}

const STATEMENT = {
  statement_id: '01ef3ec6-2a9b-1f2e-9c4d-5a6b7c8d9e0f',
  status: { state: 'SUCCEEDED' },
  manifest: {
    format: 'JSON_ARRAY',
    schema: {
      column_count: 3,
      columns: [
        { name: 'region_name', position: 0, type_name: 'STRING', type_text: 'STRING' },
        { name: 'total_revenue', position: 1, type_name: 'DECIMAL', type_precision: 18, type_scale: 2, type_text: 'DECIMAL(18,2)' },
        { name: 'deal_count', position: 2, type_name: 'LONG', type_text: 'BIGINT' },
      ],
    },
    total_chunk_count: 1,
    total_row_count: 2,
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

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

export async function startFakeDatabricks(options: FakeDatabricksOptions): Promise<FakeDatabricksServer> {
  const fixtureText = await fs.readFile(options.spaceFixture, 'utf8');
  const spaces: SpaceRecord[] = [
    {
      space_id: 'space-sales',
      title: 'Sales Analytics',
      description: 'Ask questions about orders and customers.',
      warehouse_id: 'wh-1',
      create_time: '2026-11-10T09:15:00Z',
      update_time: '2026-11-28T06:30:00Z',
      serialized_space: fixtureText,
      etag: 'etag-1',
    },
    {
      space_id: 'space-marketing',
      title: 'Marketing Analytics',
      description: 'Campaign performance and attribution.',
      warehouse_id: 'wh-1',
      create_time: '2026-10-02T14:05:00Z',
      update_time: '2026-10-28T11:20:00Z',
    },
    {
      space_id: 'space-support',
      title: 'Support Analytics',
      description: 'Ticket volume and response times.',
      warehouse_id: 'wh-1',
      create_time: '2026-09-01T08:00:00Z',
      update_time: '2026-09-01T08:00:00Z',
    },
  ];
  const requests: RecordedRequest[] = [];
  const conversations = new Map<string, { id: string; messages: string[] }>();
  const messages = new Map<string, StoredMessage>();
  let etagCounter = 1;
  let messageCounter = 1;
  /** One-shot switch so a test can exercise the PATCH-rejected conflict fallback. */
  let rejectNextPatch = false;

  const metadata = (space: SpaceRecord): Omit<SpaceRecord, 'serialized_space' | 'etag'> => ({
    space_id: space.space_id,
    title: space.title,
    description: space.description,
    warehouse_id: space.warehouse_id,
    create_time: space.create_time,
    update_time: space.update_time,
  });

  const full = (space: SpaceRecord): SpaceRecord => ({ ...metadata(space), ...(space.serialized_space ? { serialized_space: space.serialized_space } : {}), ...(space.etag ? { etag: space.etag } : {}) });

  const messageBody = (message: StoredMessage): Record<string, unknown> => {
    const statuses = ['SUBMITTED', 'ASKING_AI', 'EXECUTING_QUERY', 'COMPLETED'];
    const status = statuses[Math.min(message.polls, statuses.length - 1)];
    const body: Record<string, unknown> = {
      message_id: message.id,
      conversation_id: message.conversationId,
      space_id: 'space-sales',
      content: message.content,
      status,
      created_timestamp: 1719769718000,
      last_updated_timestamp: 1719769745000,
    };
    if (status === 'COMPLETED') {
      body.attachments = [
        {
          attachment_id: `att-text-${message.id}`,
          text: {
            content: 'The West region leads with **$1.2M** in revenue across 340 deals.',
            purpose: 'TEXT_ATTACHMENT_PURPOSE_ANSWER',
          },
        },
        {
          attachment_id: `att-query-${message.id}`,
          query: {
            title: 'Top sales last month',
            description: 'Revenue and deal count by region for the previous month.',
            query:
              'SELECT region_name, SUM(total_revenue) AS total_revenue, deal_count FROM sales.analytics.orders GROUP BY region_name ORDER BY total_revenue DESC LIMIT 10',
            query_result_metadata: { row_count: 2 },
            statement_id: STATEMENT.statement_id,
          },
        },
        {
          attachment_id: `att-suggest-${message.id}`,
          suggested_questions: {
            questions: ['Show the top 5 regions by revenue', 'Compare to the same month last year'],
          },
        },
      ];
    }
    return body;
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    // Admin endpoint, deliberately unauthenticated: the extension-host test reads recorded calls.
    if (pathname === '/__test__/requests') {
      send(res, 200, { requests });
      return;
    }
    if (pathname === '/__test__/reset') {
      requests.length = 0;
      rejectNextPatch = false;
      send(res, 200, {});
      return;
    }
    if (pathname === '/__test__/reject-next-patch') {
      rejectNextPatch = true;
      send(res, 200, {});
      return;
    }

    const record: RecordedRequest = {
      method,
      path: `${pathname}${url.search}`,
      authorization: req.headers.authorization,
    };
    requests.push(record);

    if (req.headers.authorization !== `Bearer ${options.token}`) {
      send(res, 401, { error_code: 'UNAUTHENTICATED', message: 'Invalid access token.' });
      return;
    }

    const raw = method === 'GET' || method === 'DELETE' ? '' : await readBody(req);
    if (raw) {
      try {
        record.body = JSON.parse(raw) as unknown;
      } catch {
        record.body = raw;
      }
    }

    if (pathname === '/api/2.0/sql/warehouses' && method === 'GET') {
      send(res, 200, { warehouses: [{ id: 'wh-1', name: 'Smoke warehouse', state: 'RUNNING', warehouse_type: 'PRO' }] });
      return;
    }
    if (pathname === '/api/2.0/preview/scim/v2/Me' && method === 'GET') {
      send(res, 200, { id: '1', userName: 'smoke@example.com', displayName: 'Smoke Test' });
      return;
    }

    const segments = pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (segments[0] !== 'api' || segments[1] !== '2.0' || segments[2] !== 'genie' || segments[3] !== 'spaces') {
      send(res, 404, { error_code: 'ENDPOINT_NOT_FOUND', message: `No route for ${method} ${pathname}` });
      return;
    }

    if (segments.length === 4 && method === 'GET') {
      if (!url.searchParams.get('page_token')) {
        send(res, 200, { spaces: spaces.slice(0, 2).map(metadata), next_page_token: 'page-2' });
      } else {
        send(res, 200, { spaces: spaces.slice(2).map(metadata) });
      }
      return;
    }

    const space = spaces.find((candidate) => candidate.space_id === segments[4]);
    if (!space) {
      send(res, 404, { error_code: 'GENIE_SPACE_NOT_FOUND', message: 'The space does not exist.' });
      return;
    }

    if (segments.length === 5) {
      if (method === 'GET') {
        const include = url.searchParams.get('include_serialized_space') === 'true';
        send(res, 200, include ? full(space) : metadata(space));
        return;
      }
      if (method === 'PATCH') {
        const body = record.body as { etag?: string; serialized_space?: string; title?: string };
        if (rejectNextPatch) {
          rejectNextPatch = false;
          send(res, 409, {
            error_code: 'ABORTED',
            message: 'The space was modified by someone else; the etag does not match.',
          });
          return;
        }
        if (body.etag && body.etag !== space.etag) {
          send(res, 409, {
            error_code: 'ABORTED',
            message: 'The space was modified by someone else; the etag does not match.',
          });
          return;
        }
        if (typeof body.serialized_space === 'string') {
          // A real workspace re-splits line arrays when it stores a space (verified on Databricks Free Edition).
          space.serialized_space = JSON.stringify(resplitLineArrays(JSON.parse(body.serialized_space)), null, 2);
        }
        if (typeof body.title === 'string') {
          space.title = body.title;
        }
        etagCounter += 1;
        space.etag = `etag-${etagCounter}`;
        space.update_time = new Date().toISOString();
        send(res, 200, full(space));
        return;
      }
    }

    if (segments.length === 6 && segments[5] === 'start-conversation' && method === 'POST') {
      const body = record.body as { content?: string };
      const conversationId = 'conv-1';
      const messageId = `msg-${messageCounter++}`;
      conversations.set(conversationId, { id: conversationId, messages: [messageId] });
      messages.set(messageId, { id: messageId, conversationId, content: body.content ?? '', polls: 0 });
      send(res, 200, {
        message_id: messageId,
        conversation_id: conversationId,
        message: messageBody(messages.get(messageId) as StoredMessage),
        conversation: {
          conversation_id: conversationId,
          id: conversationId,
          space_id: space.space_id,
          title: body.content ?? '',
        },
      });
      return;
    }

    if (segments.length === 8 && segments[5] === 'conversations' && segments[7] === 'messages' && method === 'POST') {
      const conversationId = segments[6];
      const conversation = conversations.get(conversationId);
      if (!conversation) {
        send(res, 404, { error_code: 'CONVERSATION_NOT_FOUND', message: 'No such conversation.' });
        return;
      }
      const body = record.body as { content?: string };
      const messageId = `msg-${messageCounter++}`;
      conversation.messages.push(messageId);
      messages.set(messageId, { id: messageId, conversationId, content: body.content ?? '', polls: 0 });
      send(res, 200, messageBody(messages.get(messageId) as StoredMessage));
      return;
    }

    if (segments.length === 9 && segments[5] === 'conversations' && segments[7] === 'messages' && method === 'GET') {
      const message = messages.get(segments[8]);
      if (!message) {
        send(res, 404, { error_code: 'MESSAGE_NOT_FOUND', message: 'No such message.' });
        return;
      }
      const body = messageBody(message);
      message.polls += 1;
      send(res, 200, body);
      return;
    }

    if (segments.length === 10 && segments[9] === 'feedback' && method === 'POST') {
      send(res, 200, {});
      return;
    }

    if (segments.length === 12 && segments[9] === 'attachments' && method === 'GET' && segments[11] === 'query-result') {
      send(res, 200, { statement_response: STATEMENT });
      return;
    }
    if (segments.length === 12 && segments[9] === 'attachments' && method === 'POST' && segments[11] === 'execute-query') {
      send(res, 200, { statement_response: STATEMENT });
      return;
    }

    send(res, 404, { error_code: 'ENDPOINT_NOT_FOUND', message: `No route for ${method} ${pathname}` });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
