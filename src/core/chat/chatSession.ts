import {
  DatabricksApiError,
  resolveConversationId,
  type PollOptions,
} from '../api/genieClient';
import type {
  AttachmentQueryResultResponse,
  GenieMessage,
  MessageAttachment,
  MessageFeedback,
  StartConversationResponse,
  StatementResponse,
} from '../api/types';

/** The slice of GenieClient a chat needs. Kept small so tests can pass a fake. */
export interface ChatClient {
  startConversation(spaceId: string, content: string): Promise<StartConversationResponse>;
  createMessage(spaceId: string, conversationId: string, content: string): Promise<GenieMessage>;
  pollMessage(spaceId: string, conversationId: string, messageId: string, options: PollOptions): Promise<GenieMessage>;
  getAttachmentQueryResult(
    spaceId: string,
    conversationId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse>;
  executeAttachmentQuery(
    spaceId: string,
    conversationId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<AttachmentQueryResultResponse>;
  sendMessageFeedback(
    spaceId: string,
    conversationId: string,
    messageId: string,
    feedback: MessageFeedback,
  ): Promise<void>;
}

export type FeedbackRating = 'POSITIVE' | 'NEGATIVE' | 'NONE';

/** A result table column. Numeric columns are right-aligned by the webview. */
export interface ChatColumn {
  name: string;
  typeName?: string;
  numeric: boolean;
}

export interface QueryResultView {
  columns: ChatColumn[];
  rows: Array<Array<string | null>>;
  totalRows?: number;
  truncated: boolean;
}

/**
 * One `query` attachment of a message: its SQL and its own result table. A message can carry
 * several of them (agent-style answers), so the UI renders them in attachment order and each one
 * has its own expiry / re-run state.
 */
export interface ChatQueryView extends QueryResultView {
  /** `attachment_id` used to fetch or re-run this result. Empty when the server omitted it. */
  attachmentId: string;
  sql?: string;
  sqlTitle?: string;
  description?: string;
  /** Set when the result expired and can be fetched again with execute-query. */
  queryExpired: boolean;
  /** A non-expiry failure while loading this result table. */
  queryError?: string;
}

export interface AssistantTurn {
  messageId: string;
  /** Answer text attachments, in the order the workspace returned them. */
  texts: string[];
  /** `FOLLOW_UP_QUESTION` attachments (clarifying questions). */
  followUpQuestions: string[];
  /** Every query attachment of the message, in attachment order. */
  queries: ChatQueryView[];
  suggestedQuestions: string[];
  error?: { message?: string; type?: string };
  feedback?: FeedbackRating;
}

export type ChatEvent =
  | { type: 'user'; text: string }
  | { type: 'status'; status: string; label: string }
  | { type: 'assistant'; turn: AssistantTurn }
  | { type: 'queryResult'; messageId: string; queryIndex: number; result: QueryResultView }
  | { type: 'error'; message: string; errorType?: string }
  | { type: 'reset' };

export type ChatHistoryEntry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; turn: AssistantTurn };

export interface ChatSessionOptions {
  client: ChatClient;
  spaceId: string;
  timeoutMs: number;
  onEvent: (event: ChatEvent) => void;
  maxRows?: number;
  /** Poll backoff start. Defaults to 1000 ms; tests pass a small value. */
  initialDelayMs?: number;
}

export const DEFAULT_CHAT_ROWS = 200;

const NUMERIC_TYPES = new Set(['BYTE', 'SHORT', 'INT', 'LONG', 'FLOAT', 'DOUBLE', 'DECIMAL']);

/** Friendly labels for every message status, shared by the panel and the progress UI. */
export function describeStatus(status: string): string {
  switch (status) {
    case 'FETCHING_METADATA':
      return 'Reading metadata…';
    case 'FILTERING_CONTEXT':
      return 'Filtering context…';
    case 'ASKING_AI':
      return 'Asking the model…';
    case 'PENDING_WAREHOUSE':
      return 'Waiting for the SQL warehouse…';
    case 'EXECUTING_QUERY':
      return 'Executing the query…';
    case 'SUBMITTED':
      return 'Submitted…';
    case 'COMPLETED':
      return 'Completed.';
    case 'FAILED':
      return 'Failed.';
    case 'CANCELLED':
      return 'Cancelled.';
    case 'QUERY_RESULT_EXPIRED':
      return 'The query result expired.';
    default:
      return status;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function isExpiredResult(err: unknown): boolean {
  if (!(err instanceof DatabricksApiError)) {
    return false;
  }
  return err.status === 404 || err.status === 410 || /expired/i.test(err.message);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Attachments that describe a query; a bare `query: {}` carries nothing to show. */
function hasQuery(attachment: MessageAttachment): boolean {
  return Boolean(attachment.query?.query || attachment.query?.title || attachment.query?.description);
}

/**
 * State and behaviour for one chat panel: starts or continues a conversation, polls the message,
 * loads the result table of every query attachment and keeps a transcript for export. It has no DOM
 * and no vscode import; the extension posts its events to the webview and the tests consume them.
 */
export class ChatSession {
  private readonly client: ChatClient;
  private readonly spaceId: string;
  private readonly timeoutMs: number;
  private readonly onEvent: (event: ChatEvent) => void;
  private readonly maxRows: number;
  private readonly initialDelayMs: number;
  private conversationId: string | undefined;
  private active: AbortController | undefined;
  private lastMessage:
    | { messageId: string; conversationId: string; attachmentIds: string[]; turn: AssistantTurn }
    | undefined;
  readonly history: ChatHistoryEntry[] = [];

  constructor(options: ChatSessionOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.timeoutMs = options.timeoutMs;
    this.onEvent = options.onEvent;
    this.maxRows = options.maxRows ?? DEFAULT_CHAT_ROWS;
    this.initialDelayMs = options.initialDelayMs ?? 1000;
  }

  get busy(): boolean {
    return this.active !== undefined;
  }

  get currentConversationId(): string | undefined {
    return this.conversationId;
  }

  /** Sends a question; follow-ups reuse the conversation. Errors are reported as events. */
  async ask(question: string): Promise<void> {
    const text = question.trim();
    if (!text) {
      return;
    }
    if (this.active) {
      throw new Error('Genie is still answering the previous question. Wait for it or cancel it first.');
    }
    const controller = new AbortController();
    this.active = controller;
    this.onEvent({ type: 'user', text });
    this.history.push({ kind: 'user', text });
    try {
      let messageId: string;
      let conversationId: string;
      if (this.conversationId) {
        conversationId = this.conversationId;
        const created = await this.client.createMessage(this.spaceId, conversationId, text);
        messageId = created.message_id ?? created.id ?? '';
        if (!messageId) {
          throw new Error('Databricks did not return a message_id.');
        }
      } else {
        const started = await this.client.startConversation(this.spaceId, text);
        conversationId = resolveConversationId(started);
        this.conversationId = conversationId;
        messageId = started.message_id;
      }
      const message = await this.client.pollMessage(this.spaceId, conversationId, messageId, {
        timeoutMs: this.timeoutMs,
        initialDelayMs: this.initialDelayMs,
        signal: controller.signal,
        onStatus: (status) => this.onEvent({ type: 'status', status, label: describeStatus(status) }),
      });
      if (controller.signal.aborted) {
        return;
      }
      const turn = await this.buildTurn(message, messageId, conversationId);
      if (controller.signal.aborted) {
        return;
      }
      this.history.push({ kind: 'assistant', turn });
      this.onEvent({ type: 'assistant', turn });
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      const errorType = err instanceof DatabricksApiError ? err.errorCode : undefined;
      this.onEvent({ type: 'error', message: errorMessage(err), errorType });
    } finally {
      if (this.active === controller) {
        this.active = undefined;
      }
    }
  }

  /** Aborts the in-flight request and polling. */
  cancel(): void {
    this.active?.abort();
  }

  /** Drops the conversation id so the next question starts a new conversation. */
  newConversation(): void {
    this.cancel();
    this.conversationId = undefined;
    this.lastMessage = undefined;
    this.history.length = 0;
    this.onEvent({ type: 'reset' });
  }

  /** Re-runs one expired query attachment of the last answer. */
  async rerunQuery(queryIndex: number): Promise<void> {
    const last = this.lastMessage;
    const attachmentId = last?.attachmentIds[queryIndex];
    const query = last?.turn.queries[queryIndex];
    if (!last || !query || !attachmentId) {
      return;
    }
    this.onEvent({ type: 'status', status: 'EXECUTING_QUERY', label: describeStatus('EXECUTING_QUERY') });
    try {
      const response = await this.client.executeAttachmentQuery(
        this.spaceId,
        last.conversationId,
        last.messageId,
        attachmentId,
      );
      const view = this.queryResultView(response.statement_response);
      Object.assign(query, view, { queryExpired: false, queryError: undefined });
      this.onEvent({ type: 'queryResult', messageId: last.messageId, queryIndex, result: view });
    } catch (err) {
      this.onEvent({ type: 'error', message: errorMessage(err) });
    }
  }

  /** Sends 👍/👎 (and an optional comment) for a message. */
  async sendFeedback(messageId: string, rating: FeedbackRating, comment?: string): Promise<void> {
    if (!this.conversationId) {
      throw new Error('There is no conversation to rate yet.');
    }
    const feedback: MessageFeedback = { rating };
    if (comment) {
      feedback.comment = comment;
    }
    await this.client.sendMessageFeedback(this.spaceId, this.conversationId, messageId, feedback);
  }

  private async buildTurn(message: GenieMessage, messageId: string, conversationId: string): Promise<AssistantTurn> {
    const attachments = message.attachments ?? [];
    const texts: string[] = [];
    const followUpQuestions: string[] = [];
    for (const attachment of attachments) {
      const content = attachment.text?.content?.trim();
      if (!content) {
        continue;
      }
      if (attachment.text?.purpose === 'FOLLOW_UP_QUESTION') {
        followUpQuestions.push(content);
      } else {
        texts.push(content);
      }
    }
    const suggestedQuestions = (attachments.find((attachment) => attachment.suggested_questions)?.suggested_questions
      ?.questions ?? []).filter((question): question is string => typeof question === 'string' && question.trim().length > 0);

    const turn: AssistantTurn = {
      messageId,
      texts,
      followUpQuestions,
      queries: [],
      suggestedQuestions,
    };
    if (message.error?.error || message.error?.type) {
      turn.error = { message: message.error.error, type: message.error.type };
    }

    // Every query attachment gets its own view model and result table, in attachment order.
    for (const attachment of attachments.filter(hasQuery)) {
      turn.queries.push(await this.buildQueryView(attachment, messageId, conversationId, message.status));
    }

    this.lastMessage = {
      messageId,
      conversationId,
      attachmentIds: turn.queries.map((query) => query.attachmentId),
      turn,
    };
    return turn;
  }

  private async buildQueryView(
    attachment: MessageAttachment,
    messageId: string,
    conversationId: string,
    status: string | undefined,
  ): Promise<ChatQueryView> {
    const query = attachment.query;
    const view: ChatQueryView = {
      attachmentId: attachment.attachment_id ?? '',
      columns: [],
      rows: [],
      totalRows: query?.query_result_metadata?.row_count,
      truncated: false,
      queryExpired: false,
    };
    if (query?.query) {
      view.sql = query.query;
    }
    if (query?.title) {
      view.sqlTitle = query.title;
    }
    if (query?.description) {
      view.description = query.description;
    }
    if (status === 'QUERY_RESULT_EXPIRED') {
      view.queryExpired = true;
      return view;
    }
    if (!attachment.attachment_id) {
      return view;
    }
    try {
      const response = await this.client.getAttachmentQueryResult(
        this.spaceId,
        conversationId,
        messageId,
        attachment.attachment_id,
      );
      Object.assign(view, this.queryResultView(response.statement_response));
    } catch (err) {
      if (isExpiredResult(err)) {
        view.queryExpired = true;
      } else {
        view.queryError = errorMessage(err);
      }
    }
    return view;
  }

  private queryResultView(statement: StatementResponse | undefined): QueryResultView {
    const data = statement?.result?.data_array ?? [];
    const manifestColumns = statement?.manifest?.schema?.columns ?? [];
    const names = manifestColumns.length
      ? manifestColumns.map((column, index) => column.name || `column_${index + 1}`)
      : (data[0] ?? []).map((_, index) => `column_${index + 1}`);
    const columns: ChatColumn[] = names.map((name, index) => {
      const typeName = manifestColumns[index]?.type_name;
      return { name, typeName, numeric: typeName !== undefined && NUMERIC_TYPES.has(typeName) };
    });
    const rows = data.slice(0, this.maxRows);
    const totalRows = statement?.manifest?.total_row_count ?? data.length;
    return {
      columns,
      rows,
      totalRows,
      truncated: Boolean(statement?.manifest?.truncated) || data.length > this.maxRows,
    };
  }
}
