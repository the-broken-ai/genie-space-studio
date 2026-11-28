import type { ChatHistoryEntry } from './chat/chatSession';
import type {
  EvalResult,
  EvalResultDetails,
  EvalRun,
  GenieMessage,
  StatementManifest,
  StatementResponse,
} from './api/types';

export const DEFAULT_MAX_ROWS = 200;

export interface AnswerRenderInput {
  question: string;
  spaceTitle?: string;
  message: GenieMessage;
  queryResult?: StatementResponse;
  maxRows?: number;
}

/** Escapes a value for a Markdown table cell. */
export function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n|\r|\n/g, '<br>');
}

function codeBlock(language: string, content: string): string {
  return `\`\`\`${language}\n${content.replace(/\s+$/, '')}\n\`\`\``;
}

interface TableRender {
  lines: string[];
  note?: string;
}

function renderResultTable(manifest: StatementManifest | undefined, response: StatementResponse | undefined, maxRows: number): TableRender {
  const columns = (manifest?.schema?.columns ?? []).map((column, index) => column.name ?? `column_${index + 1}`);
  const data = response?.result?.data_array ?? [];
  const total = manifest?.total_row_count ?? data.length;
  if (columns.length === 0 && data.length === 0) {
    return { lines: ['_No result rows were returned._'] };
  }
  const rows = data.slice(0, maxRows);
  const header = columns.length ? columns : (rows[0] ?? []).map((_, index) => `column_${index + 1}`);
  const lines = [
    `| ${header.map(escapeMarkdownCell).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${header.map((_, index) => escapeMarkdownCell(row[index])).join(' | ')} |`),
  ];
  const notes: string[] = [];
  if (data.length > maxRows) {
    notes.push(`Showing the first ${maxRows} of ${total} rows.`);
  } else if (manifest?.truncated) {
    notes.push(`The server truncated the result set (${total} rows returned).`);
  } else if (total > rows.length) {
    notes.push(`Showing ${rows.length} of ${total} rows.`);
  }
  return { lines, note: notes.length ? notes.join(' ') : undefined };
}

/** Renders a Genie answer as the read-only Markdown preview document. */
export function renderAnswerMarkdown(input: AnswerRenderInput): string {
  const attachments = input.message.attachments ?? [];
  const textAttachments = attachments.filter((attachment) => attachment.text?.content);
  const answerText =
    textAttachments.find((attachment) => attachment.text?.purpose === 'TEXT_ATTACHMENT_PURPOSE_ANSWER')?.text?.content ??
    textAttachments[0]?.text?.content;
  const query = attachments.find((attachment) => attachment.query)?.query;
  const suggested = attachments.find((attachment) => attachment.suggested_questions)?.suggested_questions?.questions ?? [];
  const maxRows = input.maxRows ?? DEFAULT_MAX_ROWS;

  const lines: string[] = [`# ${input.question}`, ''];
  if (input.spaceTitle) {
    lines.push(`_Space: ${input.spaceTitle}_`, '');
  }

  lines.push('## Answer', '');
  lines.push(answerText ? answerText : '_Genie returned no text answer._', '');

  if (input.message.error?.error || input.message.error?.type) {
    lines.push('## Error', '');
    const type = input.message.error.type ? `**${input.message.error.type}** ` : '';
    lines.push(`${type}${input.message.error.error ?? 'Genie reported an error.'}`, '');
  }

  if (query?.query) {
    lines.push('## Generated SQL', '');
    if (query.title) {
      lines.push(`**${query.title}**`, '');
    }
    lines.push(codeBlock('sql', query.query), '');
    if (query.description) {
      lines.push(`_${query.description}_`, '');
    }
    if (query.query_result_metadata?.row_count !== undefined) {
      lines.push(`Rows: ${query.query_result_metadata.row_count}`, '');
    }
    lines.push('## Results', '');
    const table = renderResultTable(input.queryResult?.manifest, input.queryResult, maxRows);
    lines.push(...table.lines, '');
    if (table.note) {
      lines.push(`_${table.note}_`, '');
    }
  }

  if (suggested.length) {
    lines.push('## Suggested follow-ups', '');
    for (const question of suggested) {
      lines.push(`- ${question}`);
    }
    lines.push('');
  }

  if (input.message.status) {
    lines.push('---', '', `Status: ${input.message.status}`);
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export interface ConversationRenderInput {
  spaceTitle: string;
  profile?: string;
  host?: string;
  history: ChatHistoryEntry[];
  generatedAt?: Date;
}

/** Renders a chat transcript as Markdown for the "Export Conversation" command. */
export function renderConversationMarkdown(input: ConversationRenderInput): string {
  const lines: string[] = [`# Genie conversation — ${input.spaceTitle}`, ''];
  const context = [input.profile, input.host].filter(Boolean).join(' · ');
  if (context) {
    lines.push(`_${context}_`, '');
  }
  lines.push(`_Exported ${(input.generatedAt ?? new Date()).toISOString()}._`, '');

  for (const entry of input.history) {
    if (entry.kind === 'user') {
      lines.push('## You', '', entry.text, '');
      continue;
    }
    const turn = entry.turn;
    lines.push('## Genie', '');
    if (turn.error) {
      lines.push(`**Error${turn.error.type ? ` (${turn.error.type})` : ''}:** ${turn.error.message ?? 'Genie reported an error.'}`, '');
    }
    for (const answer of turn.texts) {
      lines.push(answer, '');
    }
    for (const question of turn.followUpQuestions) {
      lines.push(`> ${question}`, '');
    }
    for (const [index, query] of turn.queries.entries()) {
      if (turn.queries.length > 1) {
        lines.push(`### Query ${index + 1}${query.sqlTitle ? ` — ${query.sqlTitle}` : ''}`, '');
      } else if (query.sqlTitle) {
        lines.push(`**${query.sqlTitle}**`, '');
      }
      if (query.sql) {
        lines.push(codeBlock('sql', query.sql), '');
      }
      if (query.description) {
        lines.push(`_${query.description}_`, '');
      }
      if (query.columns.length > 0) {
        lines.push(
          `| ${query.columns.map((column) => escapeMarkdownCell(column.name)).join(' | ')} |`,
          `| ${query.columns.map(() => '---').join(' | ')} |`,
          ...query.rows.map(
            (row) => `| ${query.columns.map((_, columnIndex) => escapeMarkdownCell(row[columnIndex])).join(' | ')} |`,
          ),
          '',
        );
        if (query.truncated) {
          lines.push(`_Showing the first ${query.rows.length} of ${query.totalRows ?? query.rows.length} rows._`, '');
        }
      }
      if (query.queryExpired) {
        lines.push('_The query result expired; re-run the query to see the rows._', '');
      }
      if (query.queryError) {
        lines.push(`_Could not load the result table: ${query.queryError}_`, '');
      }
    }
    if (turn.suggestedQuestions.length > 0) {
      lines.push('**Suggested follow-ups**', '');
      for (const question of turn.suggestedQuestions) {
        lines.push(`- ${question}`);
      }
      lines.push('');
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export interface EvalReportInput {
  spaceTitle: string;
  run: EvalRun;
  results: EvalResult[];
  details?: Record<string, EvalResultDetails | undefined>;
  generatedAt?: Date;
}

/** Renders the benchmark evaluation report. */
export function renderEvalReportMarkdown(input: EvalReportInput): string {
  const generatedAt = (input.generatedAt ?? new Date()).toISOString();
  const lines: string[] = [`# Benchmark report — ${input.spaceTitle}`, ''];
  lines.push(`_Beta feature. Generated ${generatedAt}._`, '');
  lines.push('## Summary', '');
  lines.push('| Metric | Value |', '| --- | --- |');
  lines.push(`| Run | ${escapeMarkdownCell(input.run.eval_run_id ?? 'unknown')} |`);
  lines.push(`| Status | ${escapeMarkdownCell(input.run.eval_run_status ?? 'unknown')} |`);
  lines.push(`| Questions | ${escapeMarkdownCell(input.run.num_questions ?? input.results.length)} |`);
  lines.push(`| Finished | ${escapeMarkdownCell(input.run.num_done ?? 'unknown')} |`);
  lines.push(`| Correct (GOOD) | ${escapeMarkdownCell(input.run.num_correct ?? 'unknown')} |`);
  lines.push(`| Needs review | ${escapeMarkdownCell(input.run.num_needs_review ?? 'unknown')} |`);
  lines.push('');

  lines.push('## Questions', '');
  lines.push('| # | Question | Status | Assessment | Reasons |', '| --- | --- | --- | --- | --- |');
  input.results.forEach((result, index) => {
    const details = input.details?.[result.result_id];
    lines.push(
      `| ${index + 1} | ${escapeMarkdownCell(result.question ?? result.benchmark_question_id)} | ${escapeMarkdownCell(
        result.status ?? 'unknown',
      )} | ${escapeMarkdownCell(details?.assessment ?? '')} | ${escapeMarkdownCell((details?.assessment_reasons ?? []).join(', '))} |`,
    );
  });
  lines.push('');

  input.results.forEach((result, index) => {
    const details = input.details?.[result.result_id];
    lines.push(`## ${index + 1}. ${result.question ?? result.benchmark_question_id}`, '');
    lines.push(`- **Status:** ${result.status ?? 'unknown'}`);
    if (details?.assessment) {
      lines.push(`- **Assessment:** ${details.assessment}${details.manual_assessment ? ' (manual)' : ''}`);
    }
    if (details?.assessment_reasons?.length) {
      lines.push(`- **Reasons:** ${details.assessment_reasons.join(', ')}`);
    }
    lines.push('');
    if (result.benchmark_answer) {
      lines.push('**Benchmark SQL**', '', codeBlock('sql', result.benchmark_answer), '');
    }
    const actualSql = details?.actual_response?.filter((entry) => entry.response_type === 'SQL' && entry.response);
    for (const entry of actualSql ?? []) {
      lines.push('**Genie SQL**', '', codeBlock('sql', entry.response ?? ''), '');
    }
    const actualText = details?.actual_response?.filter((entry) => entry.response_type === 'TEXT' && entry.response);
    for (const entry of actualText ?? []) {
      lines.push('**Genie answer**', '', entry.response ?? '', '');
    }
    const expectedSql = details?.expected_response?.find((entry) => entry.response_type === 'SQL')?.response;
    if (expectedSql && expectedSql === result.benchmark_answer) {
      lines.push('_The expected response is the benchmark SQL shown above._', '');
    }
  });
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
