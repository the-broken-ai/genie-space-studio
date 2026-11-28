import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeMarkdownCell, renderAnswerMarkdown, renderEvalReportMarkdown } from '../src/core/markdown';
import type { EvalResult, GenieMessage, StatementResponse } from '../src/core/api/types';

function completedMessage(): GenieMessage {
  return {
    status: 'COMPLETED',
    content: 'What were sales?',
    attachments: [
      {
        attachment_id: 'a1',
        text: { content: 'Sales were 1200.', purpose: 'TEXT_ATTACHMENT_PURPOSE_ANSWER' },
      },
      {
        attachment_id: 'a2',
        query: {
          title: 'Sales by region',
          query: 'SELECT region, total FROM main.sales.orders',
          description: 'Aggregates revenue by region',
          query_result_metadata: { row_count: 250 },
        },
      },
      {
        attachment_id: 'a3',
        suggested_questions: { questions: ['Show last quarter', 'Break down by city'] },
      },
    ],
  };
}

function bigResult(): StatementResponse {
  return {
    manifest: {
      schema: {
        columns: [{ name: 'region' }, { name: 'total|revenue' }, { name: 'note' }],
      },
      total_row_count: 250,
    },
    result: {
      data_array: Array.from({ length: 250 }, (_, index) => [
        index === 0 ? 'a|b' : `r${index}`,
        '100',
        'line1\nline2',
      ]),
    },
  };
}

test('escapeMarkdownCell escapes pipes, backslashes and newlines', () => {
  assert.equal(escapeMarkdownCell('a|b'), 'a\\|b');
  assert.equal(escapeMarkdownCell('a\nb'), 'a<br>b');
  assert.equal(escapeMarkdownCell('a\\b'), 'a\\\\b');
  assert.equal(escapeMarkdownCell(null), '');
});

test('renderAnswerMarkdown renders the answer, SQL, escaped table and follow-ups', () => {
  const markdown = renderAnswerMarkdown({
    question: 'What were sales?',
    spaceTitle: 'Sales',
    message: completedMessage(),
    queryResult: bigResult(),
    maxRows: 200,
  });

  assert.match(markdown, /^# What were sales\?/);
  assert.match(markdown, /_Space: Sales_/);
  assert.match(markdown, /Sales were 1200\./);
  assert.match(markdown, /```sql\nSELECT region, total FROM main\.sales\.orders\n```/);
  assert.match(markdown, /Aggregates revenue by region/);
  assert.match(markdown, /\| total\\\|revenue \|/);
  assert.match(markdown, /\| a\\\|b \|/);
  assert.match(markdown, /line1<br>line2/);
  assert.match(markdown, /Showing the first 200 of 250 rows\./);
  assert.match(markdown, /## Suggested follow-ups/);
  assert.match(markdown, /- Show last quarter/);
  assert.match(markdown, /Status: COMPLETED/);

  const tableRows = markdown.split('\n').filter((line) => /^\| r\d/.test(line));
  assert.equal(tableRows.length, 199);
});

test('renderAnswerMarkdown reports errors and missing answers', () => {
  const markdown = renderAnswerMarkdown({
    question: 'Broken question',
    message: {
      status: 'FAILED',
      error: { error: 'The tables configured for this Genie space could not be found.', type: 'TABLES_MISSING_EXCEPTION' },
    },
  });
  assert.match(markdown, /## Error/);
  assert.match(markdown, /TABLES_MISSING_EXCEPTION/);
  assert.match(markdown, /could not be found/);
  assert.match(markdown, /Genie returned no text answer\./);
});

test('renderAnswerMarkdown notes server truncation without a row limit', () => {
  const markdown = renderAnswerMarkdown({
    question: 'Small',
    message: completedMessage(),
    queryResult: {
      manifest: { schema: { columns: [{ name: 'x' }] }, total_row_count: 5, truncated: true },
      result: { data_array: [['1'], ['2']] },
    },
  });
  assert.match(markdown, /The server truncated the result set \(5 rows returned\)\./);
});

test('renderEvalReportMarkdown includes the summary, assessments and benchmark SQL', () => {
  const results: EvalResult[] = [
    {
      result_id: 'r1',
      space_id: 's1',
      benchmark_question_id: 'q1',
      status: 'DONE',
      question: 'What was the total revenue last month?',
      benchmark_answer: 'SELECT SUM(revenue) FROM main.sales.orders',
    },
    {
      result_id: 'r2',
      space_id: 's1',
      benchmark_question_id: 'q2',
      status: 'EVALUATION_FAILED',
      question: 'How many new customers?',
      benchmark_answer: 'SELECT COUNT(*) FROM main.sales.customers',
    },
  ];
  const markdown = renderEvalReportMarkdown({
    spaceTitle: 'Sales',
    run: {
      eval_run_id: 'run-1',
      eval_run_status: 'DONE',
      num_questions: 2,
      num_correct: 1,
      num_needs_review: 0,
      num_done: 2,
    },
    results,
    details: {
      r1: {
        result_id: 'r1',
        space_id: 's1',
        benchmark_question_id: 'q1',
        eval_run_status: 'DONE',
        assessment: 'BAD',
        manual_assessment: false,
        assessment_reasons: ['LLM_JUDGE_MISSING_OR_INCORRECT_FILTER'],
        actual_response: [{ response_type: 'SQL', response: 'SELECT SUM(revenue) FROM main.sales.orders WHERE region = 1' }],
        expected_response: [{ response_type: 'SQL', response: 'SELECT SUM(revenue) FROM main.sales.orders' }],
      },
    },
    generatedAt: new Date('2026-11-28T00:00:00Z'),
  });

  assert.match(markdown, /^# Benchmark report — Sales/);
  assert.match(markdown, /Beta feature/);
  assert.match(markdown, /2026-11-28T00:00:00\.000Z/);
  assert.match(markdown, /\| Correct \(GOOD\) \| 1 \|/);
  assert.match(markdown, /\*\*Assessment:\*\* BAD/);
  assert.match(markdown, /LLM_JUDGE_MISSING_OR_INCORRECT_FILTER/);
  assert.match(markdown, /```sql\nSELECT SUM\(revenue\) FROM main\.sales\.orders\n```/);
  assert.match(markdown, /Genie SQL/);
  assert.match(markdown, /EVALUATION_FAILED/);
});
