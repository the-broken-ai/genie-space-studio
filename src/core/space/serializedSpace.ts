// The serialized_space format: https://docs.databricks.com/aws/en/genie-agents/conversation-api

export interface ColumnConfig {
  column_name?: string;
  description?: string[];
  synonyms?: string[];
  enable_format_assistance?: boolean;
  enable_entity_matching?: boolean;
  exclude?: boolean;
  [key: string]: unknown;
}

export interface TableConfig {
  identifier?: string;
  description?: string[];
  column_configs?: ColumnConfig[];
  [key: string]: unknown;
}

export interface McpConnection {
  connection_name?: string;
  guidance?: string;
  disabled_tools?: string[];
  [key: string]: unknown;
}

export interface SampleQuestion {
  id?: string;
  question?: string[];
  [key: string]: unknown;
}

export interface TextInstruction {
  id?: string;
  content?: string[];
  [key: string]: unknown;
}

export interface ExampleParameterDefaultValue {
  values?: string[];
  [key: string]: unknown;
}

export interface ExampleParameter {
  name?: string;
  type_hint?: string;
  description?: string[];
  default_value?: ExampleParameterDefaultValue;
  [key: string]: unknown;
}

export interface ExampleQuestionSql {
  id?: string;
  question?: string[];
  sql?: string[];
  parameters?: ExampleParameter[];
  usage_guidance?: string[];
  [key: string]: unknown;
}

export interface SqlFunction {
  id?: string;
  identifier?: string;
  [key: string]: unknown;
}

export interface JoinSide {
  identifier?: string;
  alias?: string;
  [key: string]: unknown;
}

export interface JoinSpec {
  id?: string;
  left?: JoinSide;
  right?: JoinSide;
  sql?: string[];
  comment?: string[];
  instruction?: string[];
  [key: string]: unknown;
}

export interface SqlSnippet {
  id?: string;
  alias?: string;
  sql?: string[];
  display_name?: string;
  synonyms?: string[];
  instruction?: string[];
  [key: string]: unknown;
}

export interface SqlSnippets {
  filters?: SqlSnippet[];
  expressions?: SqlSnippet[];
  measures?: SqlSnippet[];
  [key: string]: unknown;
}

export interface Instructions {
  text_instructions?: TextInstruction[];
  example_question_sqls?: ExampleQuestionSql[];
  sql_functions?: SqlFunction[];
  join_specs?: JoinSpec[];
  sql_snippets?: SqlSnippets;
  [key: string]: unknown;
}

export interface SpaceConfig {
  sample_questions?: SampleQuestion[];
  [key: string]: unknown;
}

export interface DataSources {
  tables?: TableConfig[];
  metric_views?: TableConfig[];
  mcp_connections?: McpConnection[];
  [key: string]: unknown;
}

export interface BenchmarkAnswer {
  format?: string;
  content?: string[];
  [key: string]: unknown;
}

export interface BenchmarkQuestion {
  id?: string;
  question?: string[];
  answer?: BenchmarkAnswer[];
  [key: string]: unknown;
}

export interface Benchmarks {
  questions?: BenchmarkQuestion[];
  [key: string]: unknown;
}

export interface SerializedSpace {
  version?: number;
  config?: SpaceConfig;
  data_sources?: DataSources;
  instructions?: Instructions;
  benchmarks?: Benchmarks;
  [key: string]: unknown;
}

export class SpaceParseError extends Error {
  constructor(
    message: string,
    readonly offset?: number,
  ) {
    super(message);
    this.name = 'SpaceParseError';
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isPlainObject(value) ? value : undefined;
}

/** Parses a `*.geniespace.json` document, keeping every unknown field. */
export function parseSerializedSpace(text: string): SerializedSpace {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const position = /position\s+(\d+)/i.exec(detail);
    throw new SpaceParseError(
      `The file is not valid JSON: ${detail}`,
      position ? Number(position[1]) : undefined,
    );
  }
  if (!isPlainObject(value)) {
    throw new SpaceParseError('A Genie space file must contain a JSON object at the top level.');
  }
  return value as SerializedSpace;
}

// --------------------------------------------------------------- sorting

const SORT_BY_ID = new Set([
  'config.sample_questions',
  'instructions.text_instructions',
  'instructions.example_question_sqls',
  'instructions.join_specs',
  'instructions.sql_snippets.filters',
  'instructions.sql_snippets.expressions',
  'instructions.sql_snippets.measures',
  'benchmarks.questions',
]);

const SORT_BY_IDENTIFIER = new Set(['data_sources.tables', 'data_sources.metric_views']);

/**
 * Returns the sort-key tuple for an item in a collection the guide requires to be sorted, or
 * undefined when the collection has no ordering requirement.
 */
export function collectionSortKeys(path: string, item: unknown): string[] | undefined {
  const value = record(item) ?? {};
  const text = (key: string): string => (typeof value[key] === 'string' ? (value[key] as string) : '');
  if (path === 'instructions.sql_functions') {
    return [text('id'), text('identifier')];
  }
  if (SORT_BY_ID.has(path)) {
    return [text('id')];
  }
  if (SORT_BY_IDENTIFIER.has(path)) {
    return [text('identifier')];
  }
  if (path.split('.').pop() === 'column_configs') {
    return [text('column_name')];
  }
  return undefined;
}

export function compareKeyTuples(a: string[], b: string[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const left = a[i] ?? '';
    const right = b[i] ?? '';
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
  }
  return 0;
}

function sortArray(items: unknown[], path: string): unknown[] {
  const keys = items.map((item) => collectionSortKeys(path, item));
  if (keys.every((key) => key === undefined)) {
    return items;
  }
  const indexed = items.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    const comparison = compareKeyTuples(keys[a.index] ?? [], keys[b.index] ?? []);
    return comparison !== 0 ? comparison : a.index - b.index;
  });
  return indexed.map((entry) => entry.item);
}

function canonicalValue(value: unknown, path: string[]): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalValue(item, path));
    return sortArray(items, path.join('.'));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalValue(value[key], [...path, key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Sorts every collection the guide requires to be sorted and every object key alphabetically.
 * Idempotent; unknown fields and their values are preserved.
 */
export function canonicalize(space: SerializedSpace): SerializedSpace {
  return canonicalValue(space, []) as SerializedSpace;
}

/** The canonical on-disk representation: sorted keys, 2-space indent, trailing newline. */
export function formatGeniespaceFile(space: SerializedSpace): string {
  return `${JSON.stringify(canonicalize(space), null, 2)}\n`;
}

// ------------------------------------------------------- text line arrays

/**
 * Fields the workspace stores as "text split into lines". Verified against a live workspace for
 * text instructions, sample/example/benchmark questions, example and snippet SQL, benchmark answers,
 * usage guidance, instructions, comments and table/column descriptions: when a space is saved it
 * joins the strings of such an array and splits the text again after every newline, so ["a", "b"]
 * comes back as ["ab"] and ["a", "\nb"] as ["a\n", "b"]. Not touched: `synonyms` (a real list) and
 * a join spec's `sql` (two elements: the condition and the relationship type).
 */
const TEXT_LINE_KEYS = new Set(['content', 'question', 'sql', 'instruction', 'comment', 'description', 'usage_guidance']);

/** Re-splits text the way the workspace does: join, then one entry per line, each keeping its "\n". */
export function normalizeTextLines(parts: string[]): string[] {
  return parts.join('').match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function normalizeTextValue(value: unknown, key?: string, inJoinSpec = false): unknown {
  if (Array.isArray(value)) {
    // A join spec's `sql` is [condition, relationship type], two separate strings, not lines of text.
    const isJoinSql = inJoinSpec && key === 'sql';
    if (key && !isJoinSql && TEXT_LINE_KEYS.has(key) && value.every((part): part is string => typeof part === 'string')) {
      return normalizeTextLines(value);
    }
    return value.map((item) => normalizeTextValue(item, undefined, inJoinSpec));
  }
  if (isPlainObject(value)) {
    const next: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(value)) {
      next[name] = normalizeTextValue(child, name, inJoinSpec || name === 'join_specs');
    }
    return next;
  }
  return value;
}

/**
 * A copy of the space with every line-array field normalized like the workspace does it. Use it to
 * compare a local file with a remote space without reporting differences in where lines were split.
 */
export function normalizeTextArrays(space: SerializedSpace): SerializedSpace {
  return normalizeTextValue(space) as SerializedSpace;
}

// ------------------------------------------------------------------ IDs

/** 1582-10-15, the start of the Gregorian calendar and the UUID epoch. */
const UUID_EPOCH_MS = Date.UTC(1582, 9, 15);
let lastTicks = 0n;

/**
 * A time-ordered 32-character lowercase hex id, following the guide's python snippet:
 * the 100-ns Gregorian timestamp in the high 64 bits, 62 random bits plus a set version bit
 * in the low 64 bits. Sequential calls are monotonic even within the same millisecond.
 */
export function newId(now: () => number = Date.now, random: () => number = Math.random): string {
  // The low four bits of the tick count are dropped when the high half is built, so advancing by
  // one tick would not change the id. Step a whole 16 ticks (1.6 µs) to keep ids strictly increasing.
  const minimumStep = 0x10n;
  let ticks = BigInt(Math.round((now() - UUID_EPOCH_MS) * 10_000));
  if (ticks < lastTicks + minimumStep) {
    ticks = lastTicks + minimumStep;
  }
  lastTicks = ticks;
  const high = (ticks & 0xffffffffffff0000n) | 0x1000n | ((ticks & 0xffffn) >> 4n);
  const first = BigInt(Math.floor(random() * 0x100000000));
  const second = BigInt(Math.floor(random() * 0x100000000));
  const low = (((first << 32n) | second) & 0x3fffffffffffffffn) | 0x8000000000000000n;
  return `${high.toString(16).padStart(16, '0')}${low.toString(16).padStart(16, '0')}`;
}

// --------------------------------------------------------- local edits

/** Splits SQL into the line array the format uses, keeping a newline on every line but the last. */
export function sqlToLines(sql: string): string[] {
  const normalized = sql.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const lines = normalized.split('\n');
  return lines.map((line, index) => (index < lines.length - 1 ? `${line}\n` : line));
}

/**
 * Adds an example question + SQL to a space, creating the `instructions` containers when needed.
 * The result is canonical, so collections stay sorted and a subsequent file write is stable.
 */
export function addExampleSql(
  space: SerializedSpace,
  example: { id: string; question: string; sql: string },
): SerializedSpace {
  const next = JSON.parse(JSON.stringify(space)) as SerializedSpace;
  if (!isPlainObject(next.instructions)) {
    next.instructions = {};
  }
  const instructions = next.instructions as Instructions;
  if (!Array.isArray(instructions.example_question_sqls)) {
    instructions.example_question_sqls = [];
  }
  instructions.example_question_sqls.push({
    id: example.id,
    question: [example.question],
    sql: sqlToLines(example.sql),
  });
  return canonicalize(next);
}
