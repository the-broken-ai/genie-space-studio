import * as assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { pullSpaceToWorkspace, pushSpaceFile, type PushConflict } from '../../../src/commands/spaces';
import { ChatSession, type ChatEvent } from '../../../src/core/chat/chatSession';
import { contentHash } from '../../../src/core/space/meta';
import { formatGeniespaceFile, normalizeTextArrays, parseSerializedSpace } from '../../../src/core/space/serializedSpace';
import type { GenieStudioApi } from '../../../src/extension';

interface AnyNode {
  kind: string;
  profile?: { name?: string; host?: string };
  space?: { space_id?: string; title?: string; description?: string };
  spaceId?: string;
  title?: string;
  section?: { key: string; label: string; leaves: Array<{ label: string; jsonPath: string }> };
  leaf?: { jsonPath?: string; label?: string };
}

interface RecordedRequest {
  method: string;
  path: string;
  body?: { etag?: string; serialized_space?: string; content?: string };
}

const EXTENSION_ID = 'the-broken-ai.genie-space-studio';

suite('Iteration 3 extension-host smoke test', () => {
  let extension: vscode.Extension<GenieStudioApi>;
  let api: GenieStudioApi;
  let workspaceDir: string;
  let host: string;

  const asNode = (value: unknown): AnyNode => value as unknown as AnyNode;
  const childrenOf = async (node?: unknown): Promise<AnyNode[]> =>
    (await api.workspacesTree.getChildren(node as never)).map(asNode);

  const recordedRequests = async (): Promise<RecordedRequest[]> => {
    const response = await fetch(`${host}/__test__/requests`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { requests: RecordedRequest[] };
    return body.requests;
  };

  suiteSetup(async () => {
    assert.equal(process.env.GENIE_STUDIO_TEST, '1', 'the runner must set GENIE_STUDIO_TEST');
    host = process.env.GENIE_STUDIO_TEST_HOST ?? '';
    assert.ok(host, 'GENIE_STUDIO_TEST_HOST must point at the fake server');

    const found = vscode.extensions.getExtension<GenieStudioApi>(EXTENSION_ID);
    assert.ok(found, `expected ${EXTENSION_ID} to be loaded in the extension host`);
    extension = found;
    api = await found.activate();
    assert.ok(api.workspacesTree && api.localSpacesTree && api.studio, 'activate() returns the test API');

    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'the smoke test needs a workspace folder');
    workspaceDir = folder.uri.fsPath;
    await api.studio.auth.selectProfile('smoke');
  });

  test('an unselected profile is resolved automatically without being persisted', async () => {
    const previous = process.env.DATABRICKS_CONFIG_PROFILE;
    process.env.DATABRICKS_CONFIG_PROFILE = 'smoke';
    try {
      await api.studio.auth.selectProfile(undefined);
      await api.studio.auth.refreshAutoProfile();
      assert.equal(api.studio.auth.selectedProfile, undefined, 'auto-selection is not written to workspace state');
      assert.equal(api.studio.auth.activeProfile, 'smoke');
      assert.equal((await api.studio.auth.client()).host, host, 'the auto-selected profile is usable');
    } finally {
      if (previous === undefined) {
        delete process.env.DATABRICKS_CONFIG_PROFILE;
      } else {
        process.env.DATABRICKS_CONFIG_PROFILE = previous;
      }
      await api.studio.auth.selectProfile('smoke');
    }
  });

  test('the extension activates and every contributed command is registered', async () => {
    assert.equal(extension.isActive, true);
    const packagePath = path.join(extension.extensionPath, 'package.json');
    const manifest = JSON.parse(await fs.readFile(packagePath, 'utf8')) as {
      contributes: { commands: Array<{ command: string }> };
    };
    const declared = manifest.contributes.commands.map((command) => command.command);
    const registered = await vscode.commands.getCommands(true);
    for (const command of declared) {
      assert.ok(registered.includes(command), `command ${command} is contributed but not registered`);
    }
    assert.equal(new Set(declared).size, declared.length, 'no duplicate command ids');
  });

  test('the workspaces tree lists profiles, 3 spaces over 2 pages, the 5 categories and leaves', async () => {
    const roots = await childrenOf();
    const smoke = roots.find((node) => node.kind === 'profile' && node.profile?.name === 'smoke');
    assert.ok(smoke, 'the smoke profile appears in the tree');
    assert.equal(smoke.profile?.host, host);

    const spaces = await childrenOf(smoke);
    assert.equal(spaces.length, 3, 'two pages of spaces are merged');
    assert.deepEqual(
      spaces.map((node) => node.space?.title),
      ['Sales Analytics', 'Marketing Analytics', 'Support Analytics'],
    );
    const sales = spaces.find((node) => node.space?.title === 'Sales Analytics');
    assert.ok(sales);

    const categories = await childrenOf(sales);
    assert.deepEqual(
      categories.map((node) => node.section?.label),
      ['Instructions', 'Data sources', 'Sample questions', 'Trusted SQL', 'Benchmarks'],
    );
    assert.deepEqual(
      categories.map((node) => node.section?.leaves.length),
      [6, 5, 2, 3, 1],
    );

    const instructionLeaves = await childrenOf(categories[0]);
    assert.equal(instructionLeaves.length, 6);
    assert.ok(instructionLeaves.some((node) => node.leaf?.jsonPath === 'instructions.join_specs[0]'));
    assert.ok(instructionLeaves.some((node) => node.leaf?.jsonPath === 'instructions.sql_functions[0]'));
  });

  test('pulling writes the canonical file and a linked sidecar', async () => {
    const client = await api.studio.auth.client('smoke');
    const pulled = await pullSpaceToWorkspace(api.studio, client, {
      space_id: 'space-sales',
      title: 'Sales Analytics',
    });
    assert.ok(pulled, 'pull returns the written file');
    assert.ok(pulled.fsPath.startsWith(workspaceDir), 'the file is inside the workspace');
    assert.equal(path.basename(pulled.fsPath), 'sales_analytics.geniespace.json');

    const fixture = await fs.readFile(
      path.join(extension.extensionPath, 'test', 'fixtures', 'rich.geniespace.json'),
      'utf8',
    );
    const expected = formatGeniespaceFile(parseSerializedSpace(fixture));
    const text = await fs.readFile(pulled.fsPath, 'utf8');
    assert.equal(text, expected, 'pulled content is canonical');

    const metaPath = pulled.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json');
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    assert.equal(meta.spaceId, 'space-sales');
    assert.equal(meta.profile, 'smoke');
    assert.equal(meta.etag, 'etag-1');
    assert.equal(meta.contentHash, contentHash(text));

    // The Local Spaces view finds the same file after a refresh.
    api.localSpacesTree.refresh();
    const localFiles = (await api.localSpacesTree.getChildren()).map(asNode);
    assert.ok(localFiles.some((node) => node.kind === 'localFile'));
  });

  test('pushing an edited file PATCHes with the sidecar etag and canonicalizes the file', async () => {
    const file = vscode.Uri.file(path.join(workspaceDir, 'genie', 'sales_analytics.geniespace.json'));
    const document = await vscode.workspace.openTextDocument(file);
    const space = parseSerializedSpace(document.getText());
    const instruction = space.instructions?.text_instructions?.[0];
    assert.ok(instruction?.content?.[0]);
    instruction.content[0] = 'Round all monetary values to cents. ';

    // Save deliberately non-canonical JSON so the post-push canonicalization is observable.
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      file,
      new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
      JSON.stringify(space, null, 4),
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
    assert.notEqual(await fs.readFile(file.fsPath, 'utf8'), formatGeniespaceFile(space));

    assert.equal(await pushSpaceFile(api.studio, file, { confirm: false }), true);

    const requests = await recordedRequests();
    const patches = requests.filter((request) => request.method === 'PATCH');
    assert.equal(patches.length, 1, 'exactly one PATCH is sent');
    assert.match(patches[0].path, /\/api\/2\.0\/genie\/spaces\/space-sales$/);
    assert.equal(patches[0].body?.etag, 'etag-1', 'the sidecar etag is sent for optimistic concurrency');
    const pushed = parseSerializedSpace(patches[0].body?.serialized_space ?? '');
    assert.match(
      pushed.instructions?.text_instructions?.[0]?.content?.join('') ?? '',
      /Round all monetary values to cents\./,
    );

    // The workspace re-splits text into lines on save; the local file must match what it stored.
    const canonical = formatGeniespaceFile(normalizeTextArrays(pushed));
    assert.equal(await fs.readFile(file.fsPath, 'utf8'), canonical, 'the local file matches the stored space after push');
    assert.equal(await pushSpaceFile(api.studio, file, { confirm: false }), false, 'a second push has nothing to send');
    const metaPath = file.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json');
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    assert.equal(meta.etag, 'etag-2', 'the sidecar records the new etag');
    assert.equal(meta.contentHash, contentHash(canonical));
  });

  test('a sidecar etag that differs from the remote is a conflict before any PATCH, overwrite uses the fresh etag', async () => {
    const file = vscode.Uri.file(path.join(workspaceDir, 'genie', 'sales_analytics.geniespace.json'));
    const document = await vscode.workspace.openTextDocument(file);
    const space = parseSerializedSpace(document.getText());
    const instruction = space.instructions?.text_instructions?.[0];
    assert.ok(instruction?.content?.[0]);
    instruction.content[0] = 'Use ISO dates everywhere. ';
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      file,
      new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
      formatGeniespaceFile(space),
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());

    // Make the sidecar stale. The previous push left the fake server at etag-2.
    const metaPath = file.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json');
    const stale = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    stale.etag = 'etag-stale';
    await fs.writeFile(metaPath, `${JSON.stringify(stale, null, 2)}\n`, 'utf8');
    await fetch(`${host}/__test__/reset`);

    const conflicts: PushConflict[] = [];
    const pushed = await pushSpaceFile(api.studio, file, {
      confirm: false,
      onEtagConflict: (conflict) => {
        conflicts.push(conflict);
        return 'overwrite';
      },
    });
    assert.equal(pushed, true, 'overwrite completes the push');
    assert.equal(conflicts.length, 1, 'the conflict path ran instead of the normal push');
    assert.equal(conflicts[0].localEtag, 'etag-stale');
    assert.equal(conflicts[0].remoteEtag, 'etag-2', 'the conflict was detected from the GET, before the PATCH');
    assert.equal(conflicts[0].error, undefined);

    const patches = (await recordedRequests()).filter((request) => request.method === 'PATCH');
    assert.equal(patches.length, 1, 'the read-ahead conflict avoids sending a doomed PATCH');
    assert.equal(patches[0].body?.etag, 'etag-2', 'overwrite sends the etag that was just read');
    assert.match(patches[0].body?.serialized_space ?? '', /Use ISO dates everywhere\./);

    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    assert.equal(meta.etag, 'etag-3', 'the sidecar records the etag of the overwritten space');
    assert.equal(meta.contentHash, contentHash(await fs.readFile(file.fsPath, 'utf8')));
  });

  test('a PATCH rejected by the server still falls back to the conflict path and overwrite sends no etag', async () => {
    const file = vscode.Uri.file(path.join(workspaceDir, 'genie', 'sales_analytics.geniespace.json'));
    const document = await vscode.workspace.openTextDocument(file);
    const space = parseSerializedSpace(document.getText());
    const instruction = space.instructions?.text_instructions?.[0];
    assert.ok(instruction?.content?.[0]);
    instruction.content[0] = 'Report all times in UTC. ';
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      file,
      new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
      formatGeniespaceFile(space),
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());

    // The sidecar matches the remote at read time, so only the PATCH can expose the conflict.
    await fetch(`${host}/__test__/reset`);
    assert.equal((await fetch(`${host}/__test__/reject-next-patch`, { method: 'POST' })).status, 200);

    const conflicts: PushConflict[] = [];
    const pushed = await pushSpaceFile(api.studio, file, {
      confirm: false,
      onEtagConflict: (conflict) => {
        conflicts.push(conflict);
        return 'overwrite';
      },
    });
    assert.equal(pushed, true, 'overwrite completes the push');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].error?.status, 409, 'the conflict came from the rejected PATCH');
    assert.equal(conflicts[0].remoteEtag, undefined);

    const patches = (await recordedRequests()).filter((request) => request.method === 'PATCH');
    assert.equal(patches.length, 2);
    assert.equal(patches[0].body?.etag, 'etag-3', 'the first PATCH was still etag-protected');
    assert.equal(patches[1].body?.etag, undefined, 'overwrite after a rejection sends no etag');
    assert.match(patches[1].body?.serialized_space ?? '', /Report all times in UTC\./);

    const metaPath = file.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json');
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    assert.equal(meta.etag, 'etag-4');
  });

  test('a ChatSession round trip returns SQL, columns and rows from the fake server', async () => {
    const client = await api.studio.auth.client('smoke');
    const events: ChatEvent[] = [];
    const session = new ChatSession({
      client,
      spaceId: 'space-sales',
      timeoutMs: 30_000,
      initialDelayMs: 1,
      onEvent: (event) => events.push(event),
    });
    await session.ask('Top sales last month');

    assert.ok(events.some((event) => event.type === 'user'));
    assert.ok(
      events.some((event) => event.type === 'status' && event.status === 'EXECUTING_QUERY'),
      'polling reports EXECUTING_QUERY',
    );
    const assistant = events.find((event) => event.type === 'assistant');
    assert.ok(assistant && assistant.type === 'assistant');
    assert.equal(assistant.turn.queries.length, 1);
    const query = assistant.turn.queries[0];
    assert.match(query.sql ?? '', /SELECT region_name/);
    assert.deepEqual(
      query.columns.map((column) => column.name),
      ['region_name', 'total_revenue', 'deal_count'],
    );
    assert.deepEqual(
      query.columns.map((column) => column.numeric),
      [false, true, true],
    );
    assert.equal(query.rows.length, 2);
    assert.deepEqual(query.rows[0], ['West', '1200000.00', '340']);
    assert.match(assistant.turn.texts.join(' '), /West region/);
    assert.ok(assistant.turn.suggestedQuestions.length > 0);

    await session.sendFeedback(assistant.turn.messageId, 'POSITIVE');
    const feedback = (await recordedRequests()).filter((request) => request.path.endsWith('/feedback'));
    assert.equal(feedback.length, 1);
    assert.deepEqual(feedback[0].body, { rating: 'POSITIVE' });
  });
});
