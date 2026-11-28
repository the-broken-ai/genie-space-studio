import { collectionSortKeys, compareKeyTuples, isPlainObject, SerializedSpace } from './serializedSpace';

export type DiagnosticSeverity = 'error' | 'warning';

export type DiagnosticCode =
  | 'version'
  | 'invalid-id'
  | 'missing-id'
  | 'duplicate-id'
  | 'duplicate-column'
  | 'unsorted'
  | 'no-data-source'
  | 'too-many-text-instructions'
  | 'string-too-long'
  | 'array-too-large'
  | 'table-identifier'
  | 'join-spec-sql'
  | 'join-spec-relationship'
  | 'benchmark-answer'
  | 'sql-snippet-empty';

export interface SpaceDiagnostic {
  /** JSON path such as `instructions.join_specs[0].sql`. */
  path: string;
  message: string;
  severity: DiagnosticSeverity;
  code: DiagnosticCode;
}

export const ID_PATTERN = /^[0-9a-f]{32}$/;
export const JOIN_RELATIONSHIP_PATTERN =
  /^--rt=FROM_RELATIONSHIP_TYPE_(MANY_TO_ONE|ONE_TO_MANY|ONE_TO_ONE|MANY_TO_MANY)--$/;
export const MAX_STRING_LENGTH = 25_000;
export const MAX_ARRAY_LENGTH = 10_000;

const IDENTIFIER_PART = '(?:`[^`]+`|[A-Za-z0-9_$-]+)';
export const TABLE_IDENTIFIER_PATTERN = new RegExp(`^${IDENTIFIER_PART}\\.${IDENTIFIER_PART}\\.${IDENTIFIER_PART}$`);

const REQUIRED_ID_COLLECTIONS = [
  'config.sample_questions',
  'instructions.text_instructions',
  'instructions.example_question_sqls',
  'instructions.join_specs',
  'instructions.sql_snippets.filters',
  'instructions.sql_snippets.expressions',
  'instructions.sql_snippets.measures',
  'benchmarks.questions',
];

const ALL_ID_COLLECTIONS = [...REQUIRED_ID_COLLECTIONS, 'instructions.sql_functions'];

function get(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const segment of splitPath(path)) {
    if (isPlainObject(current) && typeof segment === 'string') {
      current = current[segment];
    } else if (Array.isArray(current) && typeof segment === 'number') {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function splitPath(path: string): Array<string | number> {
  const segments: Array<string | number> = [];
  for (const part of path.split('.')) {
    const match = /^([^[]*)((?:\[\d+\])*)$/.exec(part);
    if (!match) {
      segments.push(part);
      continue;
    }
    if (match[1]) {
      segments.push(match[1]);
    }
    for (const index of match[2].matchAll(/\[(\d+)\]/g)) {
      segments.push(Number(index[1]));
    }
  }
  return segments;
}

function itemsAt(space: SerializedSpace, path: string): unknown[] {
  const value = get(space, path);
  return Array.isArray(value) ? value : [];
}

function stringAt(value: unknown, key: string): string | undefined {
  return isPlainObject(value) && typeof value[key] === 'string' ? (value[key] as string) : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Validates a space against the guide's rules. Warnings are fixable style problems. */
export function validateSpace(space: SerializedSpace): SpaceDiagnostic[] {
  const diagnostics: SpaceDiagnostic[] = [];
  const error = (path: string, code: DiagnosticCode, message: string): void => {
    diagnostics.push({ path, code, message, severity: 'error' });
  };
  const warning = (path: string, code: DiagnosticCode, message: string): void => {
    diagnostics.push({ path, code, message, severity: 'warning' });
  };

  // Version
  if (space.version === undefined) {
    error('version', 'version', 'The `version` field is required. Use 2 for new spaces.');
  } else if (space.version !== 2) {
    error('version', 'version', `Only serialized_space version 2 is supported; found ${String(space.version)}.`);
  }

  // Size and length limits, over the whole document.
  walkLimits(space, '', diagnostics);

  // ID format and presence.
  for (const collection of ALL_ID_COLLECTIONS) {
    const required = REQUIRED_ID_COLLECTIONS.includes(collection);
    itemsAt(space, collection).forEach((item, index) => {
      const id = stringAt(item, 'id');
      const path = `${collection}[${index}].id`;
      if (id === undefined) {
        if (required) {
          error(path, 'missing-id', 'This id is required. Use "Insert ID" or the quick fix to generate one.');
        }
        return;
      }
      if (!ID_PATTERN.test(id)) {
        error(path, 'invalid-id', `"${id}" is not a 32-character lowercase hex id.`);
      }
    });
  }

  // Sorting requirements.
  const sortedCollections = [
    ...ALL_ID_COLLECTIONS,
    'data_sources.tables',
    'data_sources.metric_views',
  ];
  for (const collection of sortedCollections) {
    const items = itemsAt(space, collection);
    if (items.length < 2) {
      continue;
    }
    const keys = items.map((item) => collectionSortKeys(collection, item) ?? []);
    const sorted = [...keys].sort(compareKeyTuples);
    const unsorted = keys.some((key, index) => compareKeyTuples(key, sorted[index]) !== 0);
    if (unsorted) {
      warning(
        collection,
        'unsorted',
        'This collection must be sorted. Run "Sort collections (canonical order)" to fix it.',
      );
    }
  }
  for (const collection of ['data_sources.tables', 'data_sources.metric_views']) {
    itemsAt(space, collection).forEach((table, index) => {
      const columns = isPlainObject(table) && Array.isArray(table.column_configs) ? table.column_configs : [];
      if (columns.length < 2) {
        return;
      }
      const keys = columns.map((column) => stringAt(column, 'column_name') ?? '');
      const sorted = [...keys].sort();
      if (keys.some((key, at) => key !== sorted[at])) {
        warning(
          `${collection}[${index}].column_configs`,
          'unsorted',
          'Column configs must be sorted by column_name. Run "Sort collections (canonical order)" to fix it.',
        );
      }
    });
  }

  // Uniqueness: question ids across sample questions and benchmarks.
  const questionIds = new Map<string, string>();
  for (const collection of ['config.sample_questions', 'benchmarks.questions']) {
    itemsAt(space, collection).forEach((item, index) => {
      const id = stringAt(item, 'id');
      if (!id) {
        return;
      }
      const path = `${collection}[${index}].id`;
      const first = questionIds.get(id);
      if (first) {
        error(path, 'duplicate-id', `Question id "${id}" is already used at ${first}.`);
      } else {
        questionIds.set(id, path);
      }
    });
  }

  // Uniqueness: instruction ids across every instruction collection.
  const instructionIds = new Map<string, string>();
  for (const collection of [
    'instructions.text_instructions',
    'instructions.example_question_sqls',
    'instructions.sql_functions',
    'instructions.join_specs',
    'instructions.sql_snippets.filters',
    'instructions.sql_snippets.expressions',
    'instructions.sql_snippets.measures',
  ]) {
    itemsAt(space, collection).forEach((item, index) => {
      const id = stringAt(item, 'id');
      if (!id) {
        return;
      }
      const path = `${collection}[${index}].id`;
      const first = instructionIds.get(id);
      if (first) {
        error(path, 'duplicate-id', `Instruction id "${id}" is already used at ${first}.`);
      } else {
        instructionIds.set(id, path);
      }
    });
  }

  // Uniqueness: (table identifier, column_name) pairs.
  const columns = new Set<string>();
  for (const collection of ['data_sources.tables', 'data_sources.metric_views']) {
    itemsAt(space, collection).forEach((table, tableIndex) => {
      const identifier = stringAt(table, 'identifier') ?? '';
      const configs = isPlainObject(table) && Array.isArray(table.column_configs) ? table.column_configs : [];
      configs.forEach((config, columnIndex) => {
        const columnName = stringAt(config, 'column_name');
        if (!columnName) {
          return;
        }
        const key = `${identifier}\u0000${columnName}`;
        const path = `${collection}[${tableIndex}].column_configs[${columnIndex}].column_name`;
        if (columns.has(key)) {
          error(path, 'duplicate-column', `Column "${columnName}" is configured more than once for ${identifier || 'this data source'}.`);
        } else {
          columns.add(key);
        }
      });
    });
  }

  // At least one data source of any supported kind.
  const dataSources = isPlainObject(space.data_sources) ? space.data_sources : undefined;
  const hasDataSource = dataSources
    ? Object.values(dataSources).some((value) => Array.isArray(value) && value.length > 0)
    : false;
  if (!hasDataSource) {
    error(
      'data_sources',
      'no-data-source',
      'A space needs at least one data source: a table, metric view, volume, MCP connection or sub-agent.',
    );
  }

  // Text instructions
  const textInstructions = itemsAt(space, 'instructions.text_instructions');
  if (textInstructions.length > 1) {
    error(
      'instructions.text_instructions',
      'too-many-text-instructions',
      `At most one text instruction is allowed; found ${textInstructions.length}.`,
    );
  }

  // Table identifiers must be three-level.
  for (const collection of ['data_sources.tables', 'data_sources.metric_views']) {
    itemsAt(space, collection).forEach((table, index) => {
      const identifier = stringAt(table, 'identifier');
      if (identifier === undefined) {
        error(`${collection}[${index}].identifier`, 'table-identifier', 'A data source needs an identifier.');
        return;
      }
      if (!TABLE_IDENTIFIER_PATTERN.test(identifier)) {
        error(
          `${collection}[${index}].identifier`,
          'table-identifier',
          `"${identifier}" is not a three-level catalog.schema.table identifier.`,
        );
      }
    });
  }

  // Join specs: exactly two SQL elements, the second a relationship annotation.
  itemsAt(space, 'instructions.join_specs').forEach((spec, index) => {
    const sql = isPlainObject(spec) && Array.isArray(spec.sql) ? spec.sql : undefined;
    const path = `instructions.join_specs[${index}].sql`;
    if (!sql || sql.length !== 2) {
      error(path, 'join-spec-sql', 'A join spec needs exactly two SQL elements: the join condition and the relationship type.');
      return;
    }
    const relationship = typeof sql[1] === 'string' ? sql[1] : '';
    if (!JOIN_RELATIONSHIP_PATTERN.test(relationship)) {
      error(
        `${path}[1]`,
        'join-spec-relationship',
        `"${relationship}" is not a relationship annotation such as --rt=FROM_RELATIONSHIP_TYPE_MANY_TO_ONE--.`,
      );
    }
  });

  // Benchmarks: exactly one answer, format SQL.
  itemsAt(space, 'benchmarks.questions').forEach((question, index) => {
    const answers = isPlainObject(question) && Array.isArray(question.answer) ? question.answer : [];
    const path = `benchmarks.questions[${index}].answer`;
    if (answers.length !== 1) {
      error(path, 'benchmark-answer', `A benchmark question needs exactly one answer; found ${answers.length}.`);
      return;
    }
    const format = stringAt(answers[0], 'format');
    if (format !== 'SQL') {
      error(`${path}[0].format`, 'benchmark-answer', `The benchmark answer format must be "SQL"; found "${format ?? 'none'}".`);
    }
  });

  // SQL snippets must have SQL.
  for (const kind of ['filters', 'expressions', 'measures']) {
    itemsAt(space, `instructions.sql_snippets.${kind}`).forEach((snippet, index) => {
      const sql = isPlainObject(snippet) && Array.isArray(snippet.sql) ? snippet.sql : [];
      const meaningful = sql.some((line) => typeof line === 'string' && line.trim().length > 0);
      if (!meaningful) {
        error(`instructions.sql_snippets.${kind}[${index}].sql`, 'sql-snippet-empty', `A SQL snippet needs a non-empty sql array.`);
      }
    });
  }

  return diagnostics;
}

function walkLimits(value: unknown, path: string, diagnostics: SpaceDiagnostic[]): void {
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_LENGTH) {
      diagnostics.push({
        path,
        code: 'string-too-long',
        severity: 'error',
        message: `String is ${value.length} characters; the limit is ${MAX_STRING_LENGTH}.`,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH) {
      diagnostics.push({
        path,
        code: 'array-too-large',
        severity: 'error',
        message: `Array has ${value.length} items; the limit is ${MAX_ARRAY_LENGTH}.`,
      });
    }
    value.forEach((item, index) => walkLimits(item, `${path}[${index}]`, diagnostics));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      walkLimits(child, path ? `${path}.${key}` : key, diagnostics);
    }
  }
}

/** Convenience for callers that only care whether a push is allowed. */
export function hasErrors(diagnostics: SpaceDiagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === 'error');
}

/** Joins the string arrays a space uses for prose (question, content, sql, ...). */
export function joinText(value: unknown): string {
  return Array.isArray(value) ? value.map(text).join('') : '';
}
