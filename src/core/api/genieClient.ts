import type { FetchFn } from '../auth/types';
import { redact } from '../auth/redact';
import { USER_AGENT } from '../version';
import type {
  AttachmentQueryResultResponse,
  CreateSpaceRequest,
  EvalResult,
  EvalResultDetails,
  EvalRun,
  EvalRunStatus,
  GenieMessage,
  GenieMessageStatus,
  GenieSpace,
  ListEvalResultsResponse,
  ListEvalRunsResponse,
  ListSpacesResponse,
  ListWarehousesResponse,
  MessageFeedback,
  ScimUser,
  StartConversationResponse,
  UpdateSpaceRequest,
} from './types';

export interface RequestLogEntry {
  method: string;
  path: string;
  status?: number;
  durationMs?: number;
  attempt?: number;
  error?: string;
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface GenieClientOptions {
  host: string;
  getToken: (force?: boolean) => Promise<string>;
  fetchFn?: FetchFn;
  /** Per-request timeout. Defaults to 60 s. */
  timeoutMs?: number;
  userAgent?: string;
  now?: () => number;
  sleep?: SleepFn;
  onLog?: (entry: RequestLogEntry) => void;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  signal?: AbortSignal;
}

export interface PollOptions {
  timeoutMs: number;
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
  /** Defaults to 1000 ms. */
  initialDelayMs?: number;
  /** Defaults to 10 000 ms, within the docs' suggestion to cap polling at one minute. */
  maxDelayMs?: number;
}

export class DatabricksApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode?: string,
    readonly path?: string,
  ) {
    super(message);
    this.name = 'DatabricksApiError';
  }
}

export class OperationCancelledError extends Error {
  constructor() {
    super('The operation was cancelled.');
    this.name = 'AbortError';
  }
}

export class PollTimeoutError extends Error {
  constructor(
    message: string,
    readonly lastStatus?: string,
  ) {
    super(message);
    this.name = 'PollTimeoutError';
  }
}

const TERMINAL_MESSAGE_STATUSES: GenieMessageStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED', 'QUERY_RESULT_EXPIRED'];
const TERMINAL_EVAL_STATUSES: EvalRunStatus[] = ['DONE', 'EVALUATION_CANCELLED', 'EVALUATION_TIMEOUT'];

const defaultSleep: SleepFn = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new OperationCancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OperationCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export function isTerminalMessageStatus(status: string | undefined): boolean {
  return status !== undefined && (TERMINAL_MESSAGE_STATUSES as string[]).includes(status);
}

export function isTerminalEvalStatus(status: string | undefined): boolean {
  return status !== undefined && (TERMINAL_EVAL_STATUSES as string[]).includes(status);
}

/** Reads the conversation id from whichever place the workspace filled in. */
export function resolveConversationId(response: StartConversationResponse): string {
  const id = response.conversation_id ?? response.conversation?.conversation_id ?? response.message?.conversation_id;
  if (!id) {
    throw new Error('Databricks started the conversation but did not return a conversation id.');
  }
  return id;
}

/** Parses a Retry-After header (seconds or an HTTP date) into milliseconds. */
export function retryAfterMs(value: string | null | undefined, now: number): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

function buildUrl(host: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(host.replace(/\/+$/, '') + path);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export class GenieClient {
  readonly host: string;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly now: () => number;
  private readonly sleep: SleepFn;
  private readonly onLog?: (entry: RequestLogEntry) => void;

  constructor(private readonly options: GenieClientOptions) {
    this.host = options.host.replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.userAgent = options.userAgent ?? USER_AGENT;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.onLog = options.onLog;
  }

  // ---------------------------------------------------------------- spaces

  listSpaces(pageToken?: string): Promise<ListSpacesResponse> {
    return this.request<ListSpacesResponse>('GET', '/api/2.0/genie/spaces', {
      query: { page_size: 100, page_token: pageToken },
    });
  }

  async listAllSpaces(): Promise<GenieSpace[]> {
    const spaces: GenieSpace[] = [];
    let token: string | undefined;
    do {
      const page = await this.listSpaces(token);
      spaces.push(...(page.spaces ?? []));
      token = page.next_page_token || undefined;
    } while (token);
    return spaces;
  }

  getSpace(spaceId: string, includeSerialized: boolean): Promise<GenieSpace> {
    return this.request<GenieSpace>('GET', `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}`, {
      query: { include_serialized_space: includeSerialized ? 'true' : undefined },
    });
  }

  createSpace(request: CreateSpaceRequest): Promise<GenieSpace> {
    return this.request<GenieSpace>('POST', '/api/2.0/genie/spaces', { body: request });
  }

  updateSpace(spaceId: string, request: UpdateSpaceRequest): Promise<GenieSpace> {
    return this.request<GenieSpace>('PATCH', `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}`, {
      body: request,
    });
  }

  async trashSpace(spaceId: string): Promise<void> {
    await this.request<unknown>('DELETE', `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}`);
  }

  // ---------------------------------------------------------- conversations

  startConversation(spaceId: string, content: string): Promise<StartConversationResponse> {
    return this.request<StartConversationResponse>(
      'POST',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/start-conversation`,
      { body: { content } },
    );
  }

  createMessage(spaceId: string, conversationId: string, content: string): Promise<GenieMessage> {
    return this.request<GenieMessage>(
      'POST',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}/messages`,
      { body: { content } },
    );
  }

  getMessage(spaceId: string, conversationId: string, messageId: string, signal?: AbortSignal): Promise<GenieMessage> {
    return this.request<GenieMessage>(
      'GET',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(
        conversationId,
      )}/messages/${encodeURIComponent(messageId)}`,
      { signal },
    );
  }

  /** POST .../messages/{message_id}/feedback — POSITIVE, NEGATIVE or NONE, with an optional comment. */
  async sendMessageFeedback(
    spaceId: string,
    conversationId: string,
    messageId: string,
    feedback: MessageFeedback,
  ): Promise<void> {
    await this.request<unknown>(
      'POST',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(
        conversationId,
      )}/messages/${encodeURIComponent(messageId)}/feedback`,
      { body: feedback },
    );
  }

  getAttachmentQueryResult(
    spaceId: string,
    conversationId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse> {
    return this.request<AttachmentQueryResultResponse>(
      'GET',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(
        conversationId,
      )}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/query-result`,
    );
  }

  executeAttachmentQuery(
    spaceId: string,
    conversationId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse> {
    return this.request<AttachmentQueryResultResponse>(
      'POST',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(
        conversationId,
      )}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/execute-query`,
    );
  }

  /** Polls a message until it reaches a terminal status, backing off 1 s ×1.5 up to 10 s. */
  async pollMessage(
    spaceId: string,
    conversationId: string,
    messageId: string,
    options: PollOptions,
  ): Promise<GenieMessage> {
    const startedAt = this.now();
    let delay = options.initialDelayMs ?? 1000;
    const maxDelay = options.maxDelayMs ?? 10_000;
    let lastStatus: string | undefined;
    for (;;) {
      if (options.signal?.aborted) {
        throw new OperationCancelledError();
      }
      const message = await this.getMessage(spaceId, conversationId, messageId, options.signal);
      lastStatus = message.status ?? lastStatus;
      if (message.status) {
        options.onStatus?.(message.status);
      }
      if (isTerminalMessageStatus(message.status)) {
        return message;
      }
      if (this.now() - startedAt >= options.timeoutMs) {
        throw new PollTimeoutError(
          `Genie did not finish within ${Math.round(options.timeoutMs / 1000)} s (last status: ${lastStatus ?? 'unknown'}).`,
          lastStatus,
        );
      }
      await this.sleep(delay, options.signal);
      delay = Math.min(Math.round(delay * 1.5), maxDelay);
    }
  }

  // -------------------------------------------------------------- utilities

  listWarehouses(): Promise<ListWarehousesResponse> {
    return this.request<ListWarehousesResponse>('GET', '/api/2.0/sql/warehouses');
  }

  me(): Promise<ScimUser> {
    return this.request<ScimUser>('GET', '/api/2.0/preview/scim/v2/Me');
  }

  // -------------------------------------------------------------- benchmarks

  createEvalRun(spaceId: string, benchmarkQuestionIds?: string[]): Promise<EvalRun> {
    return this.request<EvalRun>('POST', `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/eval-runs`, {
      body: benchmarkQuestionIds?.length ? { benchmark_question_ids: benchmarkQuestionIds } : {},
    });
  }

  getEvalRun(spaceId: string, evalRunId: string, signal?: AbortSignal): Promise<EvalRun> {
    return this.request<EvalRun>(
      'GET',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/eval-runs/${encodeURIComponent(evalRunId)}`,
      { signal },
    );
  }

  listEvalRuns(spaceId: string, pageToken?: string): Promise<ListEvalRunsResponse> {
    return this.request<ListEvalRunsResponse>('GET', `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/eval-runs`, {
      query: { page_size: 100, page_token: pageToken },
    });
  }

  listEvalResults(spaceId: string, evalRunId: string, pageToken?: string): Promise<ListEvalResultsResponse> {
    return this.request<ListEvalResultsResponse>(
      'GET',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/eval-runs/${encodeURIComponent(evalRunId)}/results`,
      { query: { page_size: 100, page_token: pageToken } },
    );
  }

  async listAllEvalResults(spaceId: string, evalRunId: string): Promise<EvalResult[]> {
    const results: EvalResult[] = [];
    let token: string | undefined;
    do {
      const page = await this.listEvalResults(spaceId, evalRunId, token);
      results.push(...(page.eval_results ?? []));
      token = page.next_page_token || undefined;
    } while (token);
    return results;
  }

  getEvalResultDetails(spaceId: string, evalRunId: string, resultId: string): Promise<EvalResultDetails> {
    return this.request<EvalResultDetails>(
      'GET',
      `/api/2.0/genie/spaces/${encodeURIComponent(spaceId)}/eval-runs/${encodeURIComponent(
        evalRunId,
      )}/results/${encodeURIComponent(resultId)}`,
    );
  }

  /** Polls a benchmark run until DONE, EVALUATION_CANCELLED or EVALUATION_TIMEOUT. */
  async pollEvalRun(spaceId: string, evalRunId: string, options: PollOptions): Promise<EvalRun> {
    const startedAt = this.now();
    let delay = options.initialDelayMs ?? 1000;
    const maxDelay = options.maxDelayMs ?? 10_000;
    let lastStatus: string | undefined;
    for (;;) {
      if (options.signal?.aborted) {
        throw new OperationCancelledError();
      }
      const run = await this.getEvalRun(spaceId, evalRunId, options.signal);
      lastStatus = run.eval_run_status ?? lastStatus;
      if (run.eval_run_status) {
        options.onStatus?.(run.eval_run_status);
      }
      if (isTerminalEvalStatus(run.eval_run_status)) {
        return run;
      }
      if (this.now() - startedAt >= options.timeoutMs) {
        throw new PollTimeoutError(
          `The benchmark evaluation did not finish within ${Math.round(options.timeoutMs / 1000)} s (last status: ${
            lastStatus ?? 'unknown'
          }).`,
          lastStatus,
        );
      }
      await this.sleep(delay, options.signal);
      delay = Math.min(Math.round(delay * 1.5), maxDelay);
    }
  }

  // ------------------------------------------------------------------ HTTP

  /**
   * Sends one request. A 401 is retried once with a forced token refresh, and 429/503 are retried
   * three times with exponential backoff that honors Retry-After.
   */
  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = buildUrl(this.host, path, options.query);
    let refreshedToken = false;
    let transientRetries = 0;
    let attempt = 0;
    for (;;) {
      attempt++;
      if (options.signal?.aborted) {
        throw new OperationCancelledError();
      }
      const token = await this.options.getToken(refreshedToken);
      const startedAt = this.now();
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
            'User-Agent': this.userAgent,
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal: controller.signal,
        });
      } catch (err) {
        this.onLog?.({ method, path: url, durationMs: this.now() - startedAt, attempt, error: errorText(err) });
        if (options.signal?.aborted) {
          throw new OperationCancelledError();
        }
        if (controller.signal.aborted) {
          throw new DatabricksApiError(`The request to ${path} timed out after ${this.timeoutMs / 1000} s.`, 0, undefined, path);
        }
        throw new DatabricksApiError(redact(`The request to ${path} failed: ${errorText(err)}`), 0, undefined, path);
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      }
      this.onLog?.({
        method,
        path: url,
        status: response.status,
        durationMs: this.now() - startedAt,
        attempt,
      });

      if (response.status === 401 && !refreshedToken) {
        refreshedToken = true;
        await response.text().catch(() => '');
        continue;
      }
      if ((response.status === 429 || response.status === 503) && transientRetries < 3) {
        const retryAfter = retryAfterMs(response.headers.get('retry-after'), this.now());
        const delay = retryAfter ?? Math.min(500 * 2 ** transientRetries, 8000);
        await response.text().catch(() => '');
        await this.sleep(delay, options.signal);
        transientRetries++;
        continue;
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw this.apiError(response.status, text, path);
      }
      const text = await response.text();
      if (!text.trim()) {
        return undefined as T;
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new DatabricksApiError(
          redact(`Databricks returned a non-JSON response for ${path}: ${text.slice(0, 300)}`),
          response.status,
          'INVALID_RESPONSE',
          path,
        );
      }
    }
  }

  private apiError(status: number, text: string, path: string): DatabricksApiError {
    let message = text.slice(0, 1000);
    let errorCode: string | undefined;
    try {
      const body = JSON.parse(text) as { error_code?: string | number; message?: string; error?: string; details?: unknown };
      // The gateway answers a rejected token with {"error_code": 403 (a number), "message": ...}.
      errorCode = body.error_code === undefined || body.error_code === null ? undefined : String(body.error_code);
      message = body.message ?? body.error ?? message;
    } catch {
      // Plain-text error body.
    }
    if (!message.trim()) {
      message = `Databricks returned HTTP ${status}.`;
    }
    if (status === 403 && /invalid access token/i.test(message)) {
      // Seen on a real workspace: a wrong, expired or revoked PAT is a 403, not a 401, so the token
      // is not refreshed and the bare message gives no hint about the cause.
      message = `${message.trim()} The token in this profile is wrong, expired or revoked. Create a new one and update the profile.`;
    }
    return new DatabricksApiError(redact(message), status, errorCode, path);
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    return cause ? `${err.message} (${errorText(cause)})` : err.message;
  }
  return String(err);
}
