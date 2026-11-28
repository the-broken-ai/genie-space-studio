import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { parseSerializedSpace } from '../src/core/space/serializedSpace';
import { itemCountLabel, relationshipFromJoinSql, spaceOutline } from '../src/core/tree/spaceOutline';

const FIXTURES = path.join(__dirname, '..', '..', 'test', 'fixtures');

async function outlineFor(name: string) {
  const text = await fs.readFile(path.join(FIXTURES, name), 'utf8');
  const sections = spaceOutline(parseSerializedSpace(text));
  return { sections, byKey: new Map(sections.map((section) => [section.key, section])) };
}

test('the outline always has the five categories in sidebar order', async () => {
  const { sections } = await outlineFor('example.geniespace.json');
  assert.deepEqual(
    sections.map((section) => section.label),
    ['Instructions', 'Data sources', 'Sample questions', 'Trusted SQL', 'Benchmarks'],
  );
  assert.deepEqual(
    sections.map((section) => section.icon),
    ['book', 'database', 'question', 'symbol-function', 'beaker'],
  );
});

test('the example fixture maps text instructions, one table, questions and trusted SQL', async () => {
  const { byKey } = await outlineFor('example.geniespace.json');
  assert.equal(byKey.get('instructions')?.leaves.length, 1);
  assert.equal(byKey.get('data-sources')?.leaves.length, 1);
  assert.equal(byKey.get('sample-questions')?.leaves.length, 2);
  assert.equal(byKey.get('trusted-sql')?.leaves.length, 1);
  assert.equal(byKey.get('benchmarks')?.leaves.length, 0);
  assert.equal(byKey.get('data-sources')?.leaves[0].label, 'samples.nyctaxi.trips');
  assert.equal(byKey.get('data-sources')?.leaves[0].description, '6 column configs');
});

test('the rich fixture maps joins, snippets, functions, metric views, MCP and benchmarks', async () => {
  const { byKey } = await outlineFor('rich.geniespace.json');
  const instructions = byKey.get('instructions');
  const dataSources = byKey.get('data-sources');
  assert.ok(instructions && dataSources);
  assert.equal(instructions.leaves.length, 6);
  assert.equal(dataSources.leaves.length, 5);
  assert.equal(byKey.get('sample-questions')?.leaves.length, 2);
  assert.equal(byKey.get('trusted-sql')?.leaves.length, 3);
  assert.equal(byKey.get('benchmarks')?.leaves.length, 1);

  const join = instructions.leaves.find((leaf) => leaf.kind === 'join-spec');
  assert.ok(join);
  assert.equal(join.label, 'orders ⋈ customers');
  assert.equal(join.description, 'many to one');
  assert.equal(join.jsonPath, 'instructions.join_specs[0]');
  assert.match(join.tooltip, /```sql/);
  assert.match(join.tooltip, /customer_id/);

  const snippets = instructions.leaves.filter((leaf) => leaf.kind === 'snippet');
  assert.deepEqual(snippets.map((leaf) => leaf.label), ['high value orders', 'year', 'total revenue']);
  assert.deepEqual(snippets.map((leaf) => leaf.description), ['filter', 'expression', 'measure']);
  assert.equal(snippets[0].jsonPath, 'instructions.sql_snippets.filters[0]');
  assert.match(snippets[2].tooltip, /SUM\(orders\.order_amount\)/);

  const fn = instructions.leaves.find((leaf) => leaf.kind === 'sql-function');
  assert.equal(fn?.label, 'sales.analytics.fiscal_quarter');
  assert.equal(fn?.jsonPath, 'instructions.sql_functions[0]');

  const metric = dataSources.leaves.find((leaf) => leaf.kind === 'metric-view');
  assert.equal(metric?.label, 'sales.analytics.revenue_metrics');
  assert.equal(metric?.description, '1 column config');
  assert.equal(metric?.jsonPath, 'data_sources.metric_views[0]');
  const tables = dataSources.leaves.filter((leaf) => leaf.kind === 'table');
  assert.deepEqual(
    tables.map((leaf) => leaf.label),
    ['sales.analytics.customers', 'sales.analytics.orders', 'sales.analytics.products'],
  );
  assert.equal(tables[1].description, '3 column configs');
  assert.equal(tables[2].description, '0 column configs');
  const mcp = dataSources.leaves.find((leaf) => leaf.kind === 'mcp');
  assert.equal(mcp?.label, 'system.ai.slack');
  assert.match(mcp?.tooltip ?? '', /slack_send_message/);

  const trusted = byKey.get('trusted-sql')?.leaves ?? [];
  assert.deepEqual(trusted.map((leaf) => leaf.description), ['0 parameters', '0 parameters', '1 parameter']);
  assert.match(trusted[2].tooltip, /:region_name/);

  const benchmark = byKey.get('benchmarks')?.leaves[0];
  assert.equal(benchmark?.label, 'What is the average order value?');
  assert.match(benchmark?.tooltip ?? '', /AVG\(order_amount\)/);
  assert.equal(benchmark?.jsonPath, 'benchmarks.questions[0]');
});

test('the rich fixture still passes validation so the sidebar and push agree', async () => {
  const text = await fs.readFile(path.join(FIXTURES, 'rich.geniespace.json'), 'utf8');
  const { validateSpace } = await import('../src/core/space/validate');
  assert.deepEqual(validateSpace(parseSerializedSpace(text)), []);
});

test('relationship labels and count text are human readable', () => {
  assert.equal(relationshipFromJoinSql('--rt=FROM_RELATIONSHIP_TYPE_MANY_TO_ONE--'), 'many to one');
  assert.equal(relationshipFromJoinSql('--rt=FROM_RELATIONSHIP_TYPE_ONE_TO_MANY--'), 'one to many');
  assert.equal(relationshipFromJoinSql(undefined), undefined);
  assert.equal(itemCountLabel(0), '0 items');
  assert.equal(itemCountLabel(1), '1 item');
  assert.equal(itemCountLabel(3), '3 items');
});
