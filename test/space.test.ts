import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  addExampleSql,
  canonicalize,
  formatGeniespaceFile,
  newId,
  normalizeTextArrays,
  normalizeTextLines,
  parseSerializedSpace,
  SerializedSpace,
  sqlToLines,
} from '../src/core/space/serializedSpace';
import { validateSpace } from '../src/core/space/validate';
import { locateDiagnosticRange, locateJsonPath } from '../src/core/space/jsonPath';
import { describeDiff, diffIsEmpty, diffSpaces, summarizeDiff } from '../src/core/space/diff';
import {
  formatSpaceMeta,
  metaPathFor,
  parseSpaceMeta,
  slugFromTitle,
  spaceFileNameFor,
} from '../src/core/space/meta';

function id(value: number): string {
  return String(value).repeat(32).slice(0, 32);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const FIXTURE = path.join(__dirname, '..', '..', 'test', 'fixtures', 'example.geniespace.json');

function validSpace(): SerializedSpace {
  return {
    version: 2,
    config: {
      sample_questions: [{ id: id(1), question: ['What were total sales?'] }],
    },
    data_sources: {
      tables: [
        {
          identifier: 'main.sales.orders',
          description: ['Order transactions'],
          column_configs: [{ column_name: 'amount' }, { column_name: 'region' }],
        },
      ],
    },
    instructions: {
      text_instructions: [{ id: id(2), content: ['Round money to 2 decimals.'] }],
      example_question_sqls: [
        { id: id(3), question: ['Total sales'], sql: ['SELECT SUM(amount) FROM main.sales.orders'] },
      ],
      sql_functions: [{ id: id(4), identifier: 'main.sales.fiscal_quarter' }],
      join_specs: [
        {
          id: id(5),
          left: { identifier: 'main.sales.orders', alias: 'orders' },
          right: { identifier: 'main.sales.customers', alias: 'customers' },
          sql: ['`orders`.`customer_id` = `customers`.`customer_id`', '--rt=FROM_RELATIONSHIP_TYPE_MANY_TO_ONE--'],
        },
      ],
      sql_snippets: {
        filters: [{ id: id(6), sql: ['amount > 1000'], display_name: 'high value' }],
      },
    },
    benchmarks: {
      questions: [
        {
          id: id(7),
          question: ['What is the average order value?'],
          answer: [{ format: 'SQL', content: ['SELECT AVG(amount) FROM main.sales.orders'] }],
        },
      ],
    },
  };
}

function hasCode(space: SerializedSpace, code: string): boolean {
  return validateSpace(space).some((diagnostic) => diagnostic.code === code);
}

test('canonicalize sorts collections, keys and is idempotent', () => {
  const space: SerializedSpace = {
    version: 2,
    zeta: 'last',
    alpha: 'first',
    config: {
      sample_questions: [
        { id: id(2), question: ['b'] },
        { id: id(1), question: ['a'] },
      ],
    },
    data_sources: {
      tables: [
        {
          identifier: 'main.sales.zeta',
          column_configs: [{ column_name: 'z_col' }, { column_name: 'a_col' }],
        },
        { identifier: 'main.sales.alpha' },
      ],
    },
    instructions: {
      sql_functions: [
        { id: id(2), identifier: 'b' },
        { id: id(1), identifier: 'z' },
        { id: id(1), identifier: 'a' },
      ],
    },
  };
  const once = canonicalize(space);
  assert.deepEqual(Object.keys(once), ['alpha', 'config', 'data_sources', 'instructions', 'version', 'zeta']);
  assert.deepEqual(
    once.config?.sample_questions?.map((question) => question.id),
    [id(1), id(2)],
  );
  assert.deepEqual(
    once.data_sources?.tables?.map((table) => table.identifier),
    ['main.sales.alpha', 'main.sales.zeta'],
  );
  assert.deepEqual(
    once.data_sources?.tables?.[1].column_configs?.map((column) => column.column_name),
    ['a_col', 'z_col'],
  );
  assert.deepEqual(
    once.instructions?.sql_functions?.map((fn) => [fn.id, fn.identifier]),
    [
      [id(1), 'a'],
      [id(1), 'z'],
      [id(2), 'b'],
    ],
  );
  assert.deepEqual(canonicalize(once), once);
  // Unknown fields are preserved.
  assert.equal(once.zeta, 'last');
});

test('formatGeniespaceFile is byte-identical to the Databricks CLI example', async () => {
  const text = await fs.readFile(FIXTURE, 'utf8');
  const formatted = formatGeniespaceFile(parseSerializedSpace(text));
  assert.equal(formatted, text);
  assert.ok(formatted.endsWith('}\n'));
  // Round-tripping twice is stable.
  assert.equal(formatGeniespaceFile(parseSerializedSpace(formatted)), formatted);
});

test('parseSerializedSpace reports useful errors', () => {
  assert.throws(() => parseSerializedSpace('{ nope }'), /not valid JSON/);
  assert.throws(() => parseSerializedSpace('[]'), /JSON object/);
  const space = parseSerializedSpace('{"version":2,"future_field":{"x":1}}');
  assert.equal(space.version, 2);
  assert.deepEqual(space.future_field, { x: 1 });
});

test('the example space and a well-formed space produce no diagnostics', async () => {
  const text = await fs.readFile(FIXTURE, 'utf8');
  assert.deepEqual(validateSpace(parseSerializedSpace(text)), []);
  assert.deepEqual(validateSpace(validSpace()), []);
});

test('the validator reports every documented rule', () => {
  // Version
  assert.ok(hasCode({ ...validSpace(), version: 1 }, 'version'));
  const noVersion = validSpace();
  delete noVersion.version;
  assert.ok(hasCode(noVersion, 'version'));

  // IDs
  const invalidId = validSpace();
  invalidId.config!.sample_questions![0].id = 'not-a-valid-id';
  assert.ok(hasCode(invalidId, 'invalid-id'));
  const missingId = validSpace();
  delete missingId.config!.sample_questions![0].id;
  assert.ok(hasCode(missingId, 'missing-id'));

  // Sorting
  const unsorted = validSpace();
  unsorted.config = {
    sample_questions: [
      { id: id(2), question: ['b'] },
      { id: id(1), question: ['a'] },
    ],
  };
  assert.ok(hasCode(unsorted, 'unsorted'));

  // Uniqueness
  const duplicateQuestion = validSpace();
  duplicateQuestion.benchmarks!.questions![0].id = id(1);
  assert.ok(hasCode(duplicateQuestion, 'duplicate-id'));
  const duplicateInstruction = validSpace();
  duplicateInstruction.instructions!.text_instructions![0].id = id(3);
  assert.ok(hasCode(duplicateInstruction, 'duplicate-id'));
  const duplicateColumn = validSpace();
  duplicateColumn.data_sources!.tables![0].column_configs!.push({ column_name: 'amount' });
  assert.ok(hasCode(duplicateColumn, 'duplicate-column'));

  // Data sources and text instructions
  assert.ok(hasCode({ ...validSpace(), data_sources: { tables: [] } }, 'no-data-source'));
  const twoInstructions = validSpace();
  twoInstructions.instructions!.text_instructions!.push({ id: id(8), content: ['more'] });
  assert.ok(hasCode(twoInstructions, 'too-many-text-instructions'));

  // Limits
  assert.ok(hasCode({ ...validSpace(), extra: 'x'.repeat(25_001) }, 'string-too-long'));
  assert.ok(hasCode({ ...validSpace(), extra: new Array(10_001).fill(0) }, 'array-too-large'));

  // Table identifiers
  const badIdentifier = validSpace();
  badIdentifier.data_sources!.tables![0].identifier = 'orders';
  assert.ok(hasCode(badIdentifier, 'table-identifier'));

  // Join specs
  const shortJoin = validSpace();
  shortJoin.instructions!.join_specs![0].sql = ['`a`.`b` = `c`.`d`'];
  assert.ok(hasCode(shortJoin, 'join-spec-sql'));
  const badRelationship = validSpace();
  badRelationship.instructions!.join_specs![0].sql = ['`a`.`b` = `c`.`d`', '--rt=NOT_A_TYPE--'];
  assert.ok(hasCode(badRelationship, 'join-spec-relationship'));

  // Benchmarks
  const noAnswer = validSpace();
  noAnswer.benchmarks!.questions![0].answer = [];
  assert.ok(hasCode(noAnswer, 'benchmark-answer'));
  const badFormat = validSpace();
  badFormat.benchmarks!.questions![0].answer = [{ format: 'TEXT', content: ['x'] }];
  assert.ok(hasCode(badFormat, 'benchmark-answer'));

  // SQL snippets
  const emptySnippet = validSpace();
  emptySnippet.instructions!.sql_snippets!.filters![0].sql = [];
  assert.ok(hasCode(emptySnippet, 'sql-snippet-empty'));

  // Diagnostics carry JSON paths.
  const diagnostics = validateSpace(badRelationship);
  const joinDiagnostic = diagnostics.find((diagnostic) => diagnostic.code === 'join-spec-relationship');
  assert.equal(joinDiagnostic?.path, 'instructions.join_specs[0].sql[1]');
});

test('newId produces time-ordered 32-hex ids', () => {
  const first = newId(() => 1_700_000_000_000, () => 0);
  assert.match(first, /^[0-9a-f]{32}$/);
  const sequence = [0, 1, 2, 3].map((step) => newId(() => 1_700_000_000_000 + step, () => 0));
  const sorted = [...sequence].sort();
  assert.deepEqual(sequence, sorted);
  // Even with a frozen clock, ids keep increasing.
  const frozen = [newId(() => 1_700_000_000_000, () => 0), newId(() => 1_700_000_000_000, () => 0)];
  assert.ok(frozen[0] < frozen[1]);
});

test('diffSpaces summarizes semantic changes per section', () => {
  const remote = validSpace();
  const local = clone(validSpace());
  // Change orders' description, add a table, remove the benchmark.
  local.data_sources!.tables![0].description = ['Changed description'];
  local.data_sources!.tables!.push({ identifier: 'main.sales.products' });
  delete local.benchmarks;
  local.config!.sample_questions!.push({ id: id(9), question: ['New question?'] });

  const diff = diffSpaces(local, remote);
  assert.deepEqual(diff.tables.added, ['main.sales.products']);
  assert.deepEqual(diff.tables.removed, []);
  assert.equal(diff.tables.changed.length, 1);
  assert.match(diff.tables.changed[0], /main\.sales\.orders/);
  assert.equal(diff.benchmarks.removed.length, 1);
  assert.equal(diff.sampleQuestions.added.length, 1);
  assert.equal(diffIsEmpty(diff), false);
  const summary = summarizeDiff(diff);
  assert.ok(summary.some((line) => line.startsWith('Tables:')));
  assert.match(describeDiff(diff), /changes across/);

  // Identical spaces, even with different key order, produce no changes.
  const reordered: SerializedSpace = { benchmarks: remote.benchmarks, instructions: remote.instructions, data_sources: remote.data_sources, config: remote.config, version: remote.version };
  assert.equal(diffIsEmpty(diffSpaces(remote, reordered)), true);
  assert.equal(diffIsEmpty(diffSpaces(remote, remote)), true);
});

test('locateJsonPath finds values and locateDiagnosticRange falls back to the parent', () => {
  const text = JSON.stringify({ a: { b: [10, { c: 'x' }] }, s: 'a"b' }, null, 2);
  const range = locateJsonPath(text, 'a.b[1].c');
  assert.ok(range);
  assert.equal(text.slice(range.start, range.end), '"x"');
  const numberRange = locateJsonPath(text, 'a.b[0]');
  assert.ok(numberRange);
  assert.equal(text.slice(numberRange.start, numberRange.end), '10');
  assert.equal(locateJsonPath(text, 'a.missing'), undefined);

  const objectRange = locateDiagnosticRange(text, 'a.missing.id');
  assert.ok(objectRange);
  assert.equal(text[objectRange.start], '{');
});

test('locateJsonPath works on the example space', async () => {
  const text = await fs.readFile(FIXTURE, 'utf8');
  const range = locateJsonPath(text, 'instructions.text_instructions[0].content[0]');
  assert.ok(range);
  assert.match(text.slice(range.start, range.end), /^"This Genie space answers/);
});

test('sidecar metadata helpers round-trip with sorted keys', () => {
  assert.equal(slugFromTitle('Sales Analytics (EMEA)!'), 'sales_analytics_emea');
  assert.equal(slugFromTitle('   '), 'space');
  assert.equal(spaceFileNameFor('Sales Analytics'), 'sales_analytics.geniespace.json');
  assert.equal(
    metaPathFor('/work/genie/sales_analytics.geniespace.json'),
    path.join('/work/genie', 'sales_analytics.genie-meta.json'),
  );
  const meta = {
    spaceId: 'e1ef34712a29169db030324fd0e1df5f',
    title: 'Sales Analytics',
    description: 'Ask questions',
    warehouseId: 'a7066a8ef796be84',
    profile: 'dev',
    host: 'https://dbc-test.cloud.databricks.com',
    etag: 'abc',
    pulledAt: '2026-11-28T00:00:00.000Z',
  };
  const text = formatSpaceMeta(meta);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(Object.keys(JSON.parse(text)), Object.keys(meta).sort());
  assert.deepEqual(parseSpaceMeta(text), meta);
  assert.throws(() => parseSpaceMeta('{}'), /no spaceId/);
});

test('addExampleSql appends canonically and splits SQL into lines', () => {
  const space = validSpace();
  const next = addExampleSql(space, { id: id(8), question: 'New question', sql: 'SELECT 1\nFROM t\n' });
  const examples = next.instructions?.example_question_sqls ?? [];
  assert.equal(examples.length, 2);
  assert.deepEqual(examples.map((example) => example.id), [id(3), id(8)]);
  assert.deepEqual(examples[1].sql, ['SELECT 1\n', 'FROM t']);
  assert.deepEqual(next, canonicalize(next));
  // The original space is not mutated.
  assert.equal(space.instructions?.example_question_sqls?.length, 1);
  assert.deepEqual(sqlToLines('a\r\nb\n\n'), ['a\n', 'b']);
});

// Expected values below were observed on a live Databricks Free Edition workspace on 2026-11-28:
// PATCH a space with the left-hand array and read the right-hand array back.
test('normalizeTextLines re-splits text the way a real workspace stores it', () => {
  const observed: Array<[string[], string[]]> = [
    [['x', 'y'], ['xy']],
    [['x\ny'], ['x\n', 'y']],
    [['x\n\n', 'y'], ['x\n', '\n', 'y']],
    [['x\n'], ['x\n']],
    [['', 'x'], ['x']],
    [['a\nb\n', 'c\n'], ['a\n', 'b\n', 'c\n']],
    [['\nlead'], ['\n', 'lead']],
    [['x\r\ny'], ['x\r\n', 'y']],
    [['one\n', 'two\n', 'three'], ['one\n', 'two\n', 'three']],
  ];
  for (const [sent, stored] of observed) {
    assert.deepEqual(normalizeTextLines(sent), stored, JSON.stringify(sent));
  }
  assert.deepEqual(normalizeTextLines([]), []);
});

test('normalizeTextArrays only touches text line arrays and keeps other lists as they are', () => {
  const space: SerializedSpace = {
    version: 2,
    instructions: { text_instructions: [{ id: id(1), content: ['a', '\nb'] }] },
    config: { sample_questions: [{ id: id(2), question: ['q1', ' q2'] }] },
    data_sources: { tables: [{ identifier: 'c.s.t', column_configs: [{ column_name: 'x', synonyms: ['a', 'b'] }] }] },
  };
  const normalized = normalizeTextArrays(space);
  assert.deepEqual(normalized.instructions?.text_instructions?.[0].content, ['a\n', 'b']);
  assert.deepEqual(normalized.config?.sample_questions?.[0].question, ['q1 q2']);
  assert.deepEqual((normalized.data_sources?.tables?.[0].column_configs?.[0] as { synonyms: string[] }).synonyms, ['a', 'b']);
  assert.deepEqual(space.instructions?.text_instructions?.[0].content, ['a', '\nb'], 'the input is not modified');
});

test('normalizeTextArrays leaves a join spec sql pair alone but normalizes its comment and instruction', () => {
  const joinSql = ['`a`.`k` = `b`.`k`', '--rt=FROM_RELATIONSHIP_TYPE_MANY_TO_ONE--'];
  const space: SerializedSpace = {
    version: 2,
    instructions: {
      join_specs: [{ id: id(3), left: { identifier: 'c.s.a', alias: 'a' }, right: { identifier: 'c.s.b', alias: 'b' }, sql: [...joinSql], comment: ['join', '\nthem'], instruction: ['use', '\nit'] }],
      sql_snippets: { filters: [{ id: id(4), sql: ['x', '> 1'] }] },
    },
  };
  const normalized = normalizeTextArrays(space);
  const join = normalized.instructions?.join_specs?.[0];
  assert.deepEqual(join?.sql, joinSql);
  assert.deepEqual(join?.comment, ['join\n', 'them']);
  assert.deepEqual(join?.instruction, ['use\n', 'it']);
  assert.deepEqual(normalized.instructions?.sql_snippets?.filters?.[0].sql, ['x> 1'], 'snippet sql is line text');
});

test('diffSpaces ignores differences in where text lines are split', () => {
  const local: SerializedSpace = {
    version: 2,
    instructions: { text_instructions: [{ id: id(1), content: ['Use cents.', '\nRound fares.'] }] },
  };
  const remote: SerializedSpace = {
    version: 2,
    instructions: { text_instructions: [{ id: id(1), content: ['Use cents.\n', 'Round fares.'] }] },
  };
  assert.equal(diffIsEmpty(diffSpaces(local, remote)), true);
  remote.instructions!.text_instructions![0].content = ['Use cents.\n', 'Round fares to 2 places.'];
  assert.deepEqual(diffSpaces(local, remote).textInstructions.changed.length, 1);
});
