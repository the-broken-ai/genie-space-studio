import { canonicalize, isPlainObject, normalizeTextArrays, SerializedSpace } from './serializedSpace';

export interface ChangeSet {
  added: string[];
  removed: string[];
  changed: string[];
}

export interface SpaceDiff {
  versionChanged: boolean;
  tables: ChangeSet;
  metricViews: ChangeSet;
  sampleQuestions: ChangeSet;
  textInstructions: ChangeSet;
  exampleSqls: ChangeSet;
  joinSpecs: ChangeSet;
  sqlFunctions: ChangeSet;
  filters: ChangeSet;
  expressions: ChangeSet;
  measures: ChangeSet;
  benchmarks: ChangeSet;
  mcpConnections: ChangeSet;
}

export function emptyChangeSet(): ChangeSet {
  return { added: [], removed: [], changed: [] };
}

function items(space: SerializedSpace, path: string): unknown[] {
  let current: unknown = space;
  for (const segment of path.split('.')) {
    if (!isPlainObject(current)) {
      return [];
    }
    current = current[segment];
  }
  return Array.isArray(current) ? current : [];
}

function joinText(value: unknown): string {
  return Array.isArray(value) ? value.filter((part): part is string => typeof part === 'string').join('') : '';
}

function shorten(value: string, max = 70): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length > max ? `${singleLine.slice(0, max - 1)}…` : singleLine;
}

function compareCollection(
  localItems: unknown[],
  remoteItems: unknown[],
  keyOf: (item: unknown) => string | undefined,
  labelOf: (item: unknown, key: string) => string,
): ChangeSet {
  const local = new Map<string, unknown>();
  const remote = new Map<string, unknown>();
  for (const item of localItems) {
    const key = keyOf(item);
    if (key) {
      local.set(key, item);
    }
  }
  for (const item of remoteItems) {
    const key = keyOf(item);
    if (key) {
      remote.set(key, item);
    }
  }
  const changes = emptyChangeSet();
  for (const [key, item] of local) {
    const other = remote.get(key);
    if (other === undefined) {
      changes.added.push(shorten(labelOf(item, key)));
    } else if (JSON.stringify(item) !== JSON.stringify(other)) {
      changes.changed.push(shorten(labelOf(item, key)));
    }
  }
  for (const [key, item] of remote) {
    if (!local.has(key)) {
      changes.removed.push(shorten(labelOf(item, key)));
    }
  }
  return changes;
}

function idKey(item: unknown): string | undefined {
  return isPlainObject(item) && typeof item.id === 'string' ? item.id : undefined;
}

function identifierKey(item: unknown): string | undefined {
  return isPlainObject(item) && typeof item.identifier === 'string' ? item.identifier : undefined;
}

function labelFromField(item: unknown, key: string, field: string): string {
  const value = isPlainObject(item) ? joinText(item[field]) : '';
  return value ? `${shorten(value)} (${key.slice(0, 8)})` : key;
}

function joinLabel(item: unknown, key: string): string {
  if (!isPlainObject(item)) {
    return key;
  }
  const left = isPlainObject(item.left) ? item.left : {};
  const right = isPlainObject(item.right) ? item.right : {};
  const leftLabel = [left.identifier, left.alias].filter((part) => typeof part === 'string').join(' as ');
  const rightLabel = [right.identifier, right.alias].filter((part) => typeof part === 'string').join(' as ');
  const label = [leftLabel, rightLabel].filter(Boolean).join(' → ');
  return label ? `${label} (${key.slice(0, 8)})` : key;
}

function snippetLabel(item: unknown, key: string): string {
  if (!isPlainObject(item)) {
    return key;
  }
  const name = typeof item.display_name === 'string' ? item.display_name : joinText(item.sql);
  return name ? `${shorten(name)} (${key.slice(0, 8)})` : key;
}

function connectionKey(item: unknown): string | undefined {
  return isPlainObject(item) && typeof item.connection_name === 'string' ? item.connection_name : undefined;
}

/**
 * Compares a local space with the one the workspace returned. Both sides are canonicalized first,
 * so formatting differences alone never show up as changes. Entries are labelled semantically.
 */
export function diffSpaces(local: SerializedSpace, remote: SerializedSpace): SpaceDiff {
  // The workspace re-splits text into lines when it stores a space, so compare normalized text.
  const left = canonicalize(normalizeTextArrays(local));
  const right = canonicalize(normalizeTextArrays(remote));
  return {
    versionChanged: left.version !== right.version,
    tables: compareCollection(
      items(left, 'data_sources.tables'),
      items(right, 'data_sources.tables'),
      identifierKey,
      (item) => identifierKey(item) ?? '',
    ),
    metricViews: compareCollection(
      items(left, 'data_sources.metric_views'),
      items(right, 'data_sources.metric_views'),
      identifierKey,
      (item) => identifierKey(item) ?? '',
    ),
    sampleQuestions: compareCollection(
      items(left, 'config.sample_questions'),
      items(right, 'config.sample_questions'),
      idKey,
      (item, key) => labelFromField(item, key, 'question'),
    ),
    textInstructions: compareCollection(
      items(left, 'instructions.text_instructions'),
      items(right, 'instructions.text_instructions'),
      idKey,
      (item, key) => labelFromField(item, key, 'content'),
    ),
    exampleSqls: compareCollection(
      items(left, 'instructions.example_question_sqls'),
      items(right, 'instructions.example_question_sqls'),
      idKey,
      (item, key) => labelFromField(item, key, 'question'),
    ),
    joinSpecs: compareCollection(
      items(left, 'instructions.join_specs'),
      items(right, 'instructions.join_specs'),
      idKey,
      joinLabel,
    ),
    sqlFunctions: compareCollection(
      items(left, 'instructions.sql_functions'),
      items(right, 'instructions.sql_functions'),
      idKey,
      (item, key) => identifierKey(item) ?? key,
    ),
    filters: compareCollection(
      items(left, 'instructions.sql_snippets.filters'),
      items(right, 'instructions.sql_snippets.filters'),
      idKey,
      snippetLabel,
    ),
    expressions: compareCollection(
      items(left, 'instructions.sql_snippets.expressions'),
      items(right, 'instructions.sql_snippets.expressions'),
      idKey,
      snippetLabel,
    ),
    measures: compareCollection(
      items(left, 'instructions.sql_snippets.measures'),
      items(right, 'instructions.sql_snippets.measures'),
      idKey,
      snippetLabel,
    ),
    benchmarks: compareCollection(
      items(left, 'benchmarks.questions'),
      items(right, 'benchmarks.questions'),
      idKey,
      (item, key) => labelFromField(item, key, 'question'),
    ),
    mcpConnections: compareCollection(
      items(left, 'data_sources.mcp_connections'),
      items(right, 'data_sources.mcp_connections'),
      connectionKey,
      (item) => connectionKey(item) ?? '',
    ),
  };
}

const SECTIONS: Array<[string, keyof Omit<SpaceDiff, 'versionChanged'>]> = [
  ['Tables', 'tables'],
  ['Metric views', 'metricViews'],
  ['MCP connections', 'mcpConnections'],
  ['Sample questions', 'sampleQuestions'],
  ['Text instructions', 'textInstructions'],
  ['Example SQLs', 'exampleSqls'],
  ['Join specs', 'joinSpecs'],
  ['SQL functions', 'sqlFunctions'],
  ['Filters', 'filters'],
  ['Expressions', 'expressions'],
  ['Measures', 'measures'],
  ['Benchmarks', 'benchmarks'],
];

export function changeCount(changes: ChangeSet): number {
  return changes.added.length + changes.removed.length + changes.changed.length;
}

export function diffIsEmpty(diff: SpaceDiff): boolean {
  return !diff.versionChanged && SECTIONS.every(([, key]) => changeCount(diff[key]) === 0);
}

/** Human-readable summary lines, one per non-empty section. */
export function summarizeDiff(diff: SpaceDiff): string[] {
  const lines: string[] = [];
  if (diff.versionChanged) {
    lines.push('Schema version differs');
  }
  for (const [label, key] of SECTIONS) {
    const changes = diff[key];
    if (changeCount(changes) === 0) {
      continue;
    }
    lines.push(
      `${label}: +${changes.added.length} added, -${changes.removed.length} removed, ~${changes.changed.length} changed`,
    );
  }
  return lines;
}

/** One line for a modal dialog, naming the changed sections and the total change count. */
export function describeDiff(diff: SpaceDiff): string {
  if (diffIsEmpty(diff)) {
    return 'no changes';
  }
  const sections = summarizeDiff(diff)
    .filter((line) => !line.startsWith('Schema version'))
    .map((line) => line.split(':')[0]);
  const total = SECTIONS.reduce((sum, [, key]) => sum + changeCount(diff[key]), 0);
  const names = sections.slice(0, 3).join(', ');
  return `${total} change${total === 1 ? '' : 's'} across ${sections.length} section${
    sections.length === 1 ? '' : 's'
  }${names ? ` (${names}${sections.length > 3 ? ', …' : ''})` : ''}`;
}
