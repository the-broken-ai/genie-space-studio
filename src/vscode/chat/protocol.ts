import type { AssistantTurn, FeedbackRating, QueryResultView } from '../../core/chat/chatSession';

/**
 * The webview <-> extension protocol. `media/chat.js` is plain JavaScript; these are the shapes it
 * must send and the only shapes it can receive.
 *
 * Webview -> extension:
 *   { type: 'ready' }                                             the script is loaded; send init
 *   { type: 'ask', text }                                         send a question or follow-up
 *   { type: 'cancel' }                                            abort the current answer
 *   { type: 'newConversation' }                                   drop the conversation id
 *   { type: 'feedback', messageId, rating, comment? }             👍/👎 a message
 *   { type: 'openSql', sql }                                      open the SQL in an untitled editor
 *   { type: 'copySql', sql }                                      copy the SQL
 *   { type: 'addTrustedSql', question, sql }                      append to the linked local file
 *   { type: 'rerunQuery', queryIndex }                            re-run one expired query result
 *   { type: 'export' }                                            export the transcript as Markdown
 *
 * Extension -> webview:
 *   { type: 'init', spaceTitle, profile, host, localFile? }       header text, sent after ready
 *   { type: 'user', text }                                        echo of a sent question
 *   { type: 'status', status, label }                             progress line while polling
 *   { type: 'busy', busy }                                        composer send/cancel toggle
 *   { type: 'assistant', turn }                                   a completed answer
 *   { type: 'queryResult', messageId, queryIndex, result }        replacement table after a re-run
 *   { type: 'error', message, errorType? }                        request failure
 *   { type: 'reset' }                                             transcript cleared
 *
 * `turn.queries` holds one entry per `query` attachment of the message, in attachment order;
 * `queryIndex` refers to that array.
 */

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'ask'; text: string }
  | { type: 'cancel' }
  | { type: 'newConversation' }
  | { type: 'feedback'; messageId: string; rating: FeedbackRating; comment?: string }
  | { type: 'openSql'; sql: string }
  | { type: 'copySql'; sql: string }
  | { type: 'addTrustedSql'; question: string; sql: string }
  | { type: 'rerunQuery'; queryIndex: number }
  | { type: 'export' };

export interface InitMessage {
  type: 'init';
  spaceTitle: string;
  profile: string;
  host: string;
  localFile?: string;
}

export type ExtensionMessage =
  | InitMessage
  | { type: 'user'; text: string }
  | { type: 'status'; status: string; label: string }
  | { type: 'busy'; busy: boolean }
  | { type: 'assistant'; turn: AssistantTurn }
  | { type: 'queryResult'; messageId: string; queryIndex: number; result: QueryResultView }
  | { type: 'error'; message: string; errorType?: string }
  | { type: 'reset' };

const RATINGS: FeedbackRating[] = ['POSITIVE', 'NEGATIVE', 'NONE'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function optionalString(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? value : null;
}

function queryIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Validates a message from the webview. Anything malformed, oversized or with an unknown type is
 * rejected (returns undefined) rather than passed into a command or the Genie client.
 */
export function parseWebviewMessage(raw: unknown): WebviewMessage | undefined {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return undefined;
  }
  switch (raw.type) {
    case 'ready':
    case 'cancel':
    case 'newConversation':
    case 'export':
      return { type: raw.type };
    case 'ask': {
      const text = nonEmptyString(raw.text);
      return text ? { type: 'ask', text } : undefined;
    }
    case 'feedback': {
      const messageId = nonEmptyString(raw.messageId);
      const rating = raw.rating;
      if (!messageId || typeof rating !== 'string' || !(RATINGS as string[]).includes(rating)) {
        return undefined;
      }
      const comment = optionalString(raw.comment);
      if (comment === null) {
        return undefined;
      }
      return comment
        ? { type: 'feedback', messageId, rating: rating as FeedbackRating, comment }
        : { type: 'feedback', messageId, rating: rating as FeedbackRating };
    }
    case 'openSql':
    case 'copySql': {
      const sql = nonEmptyString(raw.sql);
      return sql ? { type: raw.type, sql } : undefined;
    }
    case 'addTrustedSql': {
      const question = nonEmptyString(raw.question);
      const sql = nonEmptyString(raw.sql);
      return question && sql ? { type: 'addTrustedSql', question, sql } : undefined;
    }
    case 'rerunQuery': {
      const index = queryIndex(raw.queryIndex);
      return index === undefined ? undefined : { type: 'rerunQuery', queryIndex: index };
    }
    default:
      return undefined;
  }
}
