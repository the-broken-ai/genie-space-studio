import { isPlainObject, type SerializedSpace } from '../space/serializedSpace';

/**
 * Pure mapping from a serialized space to the sidebar outline. The tree provider turns these
 * view models into TreeItems; keeping the mapping here makes it testable without vscode.
 */

export type OutlineSectionKey =
  | 'instructions'
  | 'data-sources'
  | 'sample-questions'
  | 'trusted-sql'
  | 'benchmarks';

export interface OutlineLeaf {
  /** Stable identifier within a space, used as the tree item id. */
  key: string;
  label: string;
  description?: string;
  /** Markdown shown in the tree tooltip. SQL appears in fenced code blocks. */
  tooltip: string;
  /** JSON path into the serialized space, for locating the item in the remote document. */
  jsonPath: string;
  /** Codicon id. */
  icon: string;
  kind: 'text-instruction' | 'join-spec' | 'snippet' | 'sql-function' | 'table' | 'metric-view' | 'mcp' | 'sample-question' | 'trusted-sql' | 'benchmark';
}

export interface OutlineSection {
  key: OutlineSectionKey;
  label: string;
  icon: string;
  leaves: OutlineLeaf[];
}

export const OUTLINE_SECTIONS: ReadonlyArray<{ key: OutlineSectionKey; label: string; icon: string }> = [
  { key: 'instructions', label: 'Instructions', icon: 'book' },
  { key: 'data-sources', label: 'Data sources', icon: 'database' },
  { key: 'sample-questions', label: 'Sample questions', icon: 'question' },
  { key: 'trusted-sql', label: 'Trusted SQL', icon: 'symbol-function' },
  { key: 'benchmarks', label: 'Benchmarks', icon: 'beaker' },
];

function record(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Joins the string arrays the format uses for prose (question, content, sql, …). */
function text(value: unknown): string {
  return Array.isArray(value) ? value.map((part) => (typeof part === 'string' ? part : '')).join('') : '';
}

function firstLine(value: string): string {
  const line = value.split(/\r?\n/).find((part) => part.trim().length > 0) ?? value;
  return line.trim();
}

function shorten(value: string, max = 80): string {
  const single = value.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

function codeFence(sql: string): string {
  return `\`\`\`sql\n${sql.replace(/\s+$/, '')}\n\`\`\``;
}

function tooltip(lines: Array<string | undefined>): string {
  return lines.filter((line): line is string => Boolean(line && line.trim())).join('\n\n');
}

export function itemCountLabel(count: number): string {
  return `${count} item${count === 1 ? '' : 's'}`;
}

/** `--rt=FROM_RELATIONSHIP_TYPE_MANY_TO_ONE--` → `many to one`. */
export function relationshipFromJoinSql(sql: string | undefined): string | undefined {
  if (!sql) {
    return undefined;
  }
  const match = /FROM_RELATIONSHIP_TYPE_([A-Z_]+)/.exec(sql);
  return match ? match[1].toLowerCase().replace(/_/g, ' ') : undefined;
}

function sideLabel(side: unknown): string {
  const value = record(side);
  return str(value.alias) ?? str(value.identifier) ?? 'table';
}

/** Builds the five fixed categories, in sidebar order, with their leaves. */
export function spaceOutline(space: SerializedSpace): OutlineSection[] {
  const instructions = record(space.instructions);
  const dataSources = record(space.data_sources);
  const snippets = record(instructions.sql_snippets);

  const instructionLeaves: OutlineLeaf[] = [];

  list(instructions.text_instructions).forEach((raw, index) => {
    const item = record(raw);
    const content = text(item.content);
    instructionLeaves.push({
      key: `text-${index}`,
      label: shorten(firstLine(content) || 'Text instruction'),
      description: 'text',
      tooltip: tooltip([content || 'Text instruction', `\`instructions.text_instructions[${index}]\``]),
      jsonPath: `instructions.text_instructions[${index}]`,
      icon: 'book',
      kind: 'text-instruction',
    });
  });

  list(instructions.join_specs).forEach((raw, index) => {
    const item = record(raw);
    const sql = list(item.sql).filter((part): part is string => typeof part === 'string');
    const relationship = relationshipFromJoinSql(sql[1]);
    const label = `${sideLabel(item.left)} ⋈ ${sideLabel(item.right)}`;
    instructionLeaves.push({
      key: `join-${index}`,
      label,
      description: relationship,
      tooltip: tooltip([
        `**${label}**${relationship ? ` — ${relationship}` : ''}`,
        sql[0] ? codeFence(sql[0]) : undefined,
        text(item.comment) || undefined,
        text(item.instruction) || undefined,
      ]),
      jsonPath: `instructions.join_specs[${index}]`,
      icon: 'link',
      kind: 'join-spec',
    });
  });

  for (const kind of ['filters', 'expressions', 'measures'] as const) {
    list(snippets[kind]).forEach((raw, index) => {
      const item = record(raw);
      const sql = text(item.sql);
      const name = str(item.display_name) ?? str(item.alias) ?? shorten(firstLine(sql)) ?? '(unnamed)';
      instructionLeaves.push({
        key: `${kind}-${index}`,
        label: name,
        description: kind.slice(0, -1),
        tooltip: tooltip([`**${name}** — ${kind.slice(0, -1)}`, sql ? codeFence(sql) : undefined, text(item.instruction) || undefined]),
        jsonPath: `instructions.sql_snippets.${kind}[${index}]`,
        icon: kind === 'filters' ? 'filter' : 'symbol-variable',
        kind: 'snippet',
      });
    });
  }

  list(instructions.sql_functions).forEach((raw, index) => {
    const item = record(raw);
    const identifier = str(item.identifier) ?? '(unnamed function)';
    instructionLeaves.push({
      key: `function-${index}`,
      label: identifier,
      description: 'SQL function',
      tooltip: tooltip([`**${identifier}**`, 'SQL function']),
      jsonPath: `instructions.sql_functions[${index}]`,
      icon: 'symbol-function',
      kind: 'sql-function',
    });
  });

  const dataLeaves: OutlineLeaf[] = [];
  const tableCollections: Array<{ kind: 'table' | 'metric-view'; icon: string }> = [
    { kind: 'table', icon: 'table' },
    { kind: 'metric-view', icon: 'database' },
  ];
  for (const { kind, icon } of tableCollections) {
    const collection = kind === 'table' ? dataSources.tables : dataSources.metric_views;
    list(collection).forEach((raw, index) => {
      const item = record(raw);
      const identifier = str(item.identifier) ?? '(missing identifier)';
      const columns = list(item.column_configs);
      const description = text(item.description) || undefined;
      dataLeaves.push({
        key: `${kind}-${index}`,
        label: identifier,
        description: `${columns.length} column config${columns.length === 1 ? '' : 's'}`,
        tooltip: tooltip([
          `**${identifier}**`,
          description,
          columns.length
            ? `Columns: ${columns
                .map((column) => str(record(column).column_name))
                .filter(Boolean)
                .join(', ')}`
            : undefined,
        ]),
        jsonPath: `data_sources.${kind === 'table' ? 'tables' : 'metric_views'}[${index}]`,
        icon,
        kind,
      });
    });
  }
  list(dataSources.mcp_connections).forEach((raw, index) => {
    const item = record(raw);
    const name = str(item.connection_name) ?? '(unnamed connection)';
    const guidance = str(item.guidance);
    const disabled = list(item.disabled_tools).filter((tool): tool is string => typeof tool === 'string');
    dataLeaves.push({
      key: `mcp-${index}`,
      label: name,
      description: 'MCP connection',
      tooltip: tooltip([
        `**${name}**`,
        guidance,
        disabled.length ? `Disabled tools: ${disabled.join(', ')}` : undefined,
      ]),
      jsonPath: `data_sources.mcp_connections[${index}]`,
      icon: 'plug',
      kind: 'mcp',
    });
  });

  const sampleLeaves: OutlineLeaf[] = list(record(space.config).sample_questions).map((raw, index) => {
    const item = record(raw);
    const question = text(item.question);
    return {
      key: `sample-${index}`,
      label: shorten(firstLine(question) || 'Sample question'),
      tooltip: tooltip([question || 'Sample question', `\`config.sample_questions[${index}]\``]),
      jsonPath: `config.sample_questions[${index}]`,
      icon: 'question',
      kind: 'sample-question',
    };
  });

  const trustedLeaves: OutlineLeaf[] = list(instructions.example_question_sqls).map((raw, index) => {
    const item = record(raw);
    const question = text(item.question);
    const sql = text(item.sql);
    const parameters = list(item.parameters);
    const usage = text(item.usage_guidance);
    return {
      key: `trusted-${index}`,
      label: shorten(firstLine(question) || 'Example SQL'),
      description: `${parameters.length} parameter${parameters.length === 1 ? '' : 's'}`,
      tooltip: tooltip([`**${shorten(firstLine(question) || 'Example SQL')}**`, sql ? codeFence(sql) : undefined, usage || undefined]),
      jsonPath: `instructions.example_question_sqls[${index}]`,
      icon: 'symbol-function',
      kind: 'trusted-sql',
    };
  });

  const benchmarkLeaves: OutlineLeaf[] = list(record(space.benchmarks).questions).map((raw, index) => {
    const item = record(raw);
    const question = text(item.question);
    const answer = list(item.answer)[0];
    const sql = text(record(answer).content);
    return {
      key: `benchmark-${index}`,
      label: shorten(firstLine(question) || 'Benchmark question'),
      description: 'SQL answer',
      tooltip: tooltip([`**${shorten(firstLine(question) || 'Benchmark question')}**`, sql ? codeFence(sql) : undefined]),
      jsonPath: `benchmarks.questions[${index}]`,
      icon: 'beaker',
      kind: 'benchmark',
    };
  });

  const leaves: Record<OutlineSectionKey, OutlineLeaf[]> = {
    instructions: instructionLeaves,
    'data-sources': dataLeaves,
    'sample-questions': sampleLeaves,
    'trusted-sql': trustedLeaves,
    benchmarks: benchmarkLeaves,
  };

  return OUTLINE_SECTIONS.map((section) => ({
    key: section.key,
    label: section.label,
    icon: section.icon,
    leaves: leaves[section.key],
  }));
}
