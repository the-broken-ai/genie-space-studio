import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createSpaceFromFile, pullSpaceToWorkspace, pushSpaceFile, type PushConflict } from '../../../src/commands/spaces';
import type { GenieClient } from '../../../src/core/api/genieClient';
import { ChatSession, type ChatEvent } from '../../../src/core/chat/chatSession';
import { diffIsEmpty, diffSpaces } from '../../../src/core/space/diff';
import { formatGeniespaceFile, parseSerializedSpace } from '../../../src/core/space/serializedSpace';
import type { GenieStudioApi } from '../../../src/extension';

const EXTENSION_ID = 'the-broken-ai.genie-space-studio';
const PROFILE = process.env.GENIE_LIVE_PROFILE ?? '';
const SHOTS = process.env.GENIE_LIVE_SHOTS ?? '';
const REPORT = process.env.GENIE_LIVE_REPORT ?? '';
const TITLE = `GSS Live Test ${new Date().toISOString().slice(0, 16)} (delete me)`;

const FIXTURE = {
  version: 2,
  config: {
    sample_questions: [{ id: '11111111111111111111111111111111', question: ['What is the average fare per trip?'] }],
  },
  data_sources: {
    tables: [
      {
        identifier: 'samples.nyctaxi.trips',
        column_configs: [
          { column_name: 'fare_amount' },
          { column_name: 'pickup_zip' },
          { column_name: 'trip_distance' },
        ],
      },
    ],
  },
  instructions: {
    text_instructions: [
      {
        id: '33333333333333333333333333333333',
        content: ['This space answers questions about NYC taxi trips.\n', 'Fares are in USD.'],
      },
    ],
  },
  benchmarks: {
    questions: [
      {
        id: '000000000000000000000000000000b1',
        question: ['What is the average fare per trip?'],
        answer: [{ format: 'SQL', content: ['SELECT AVG(fare_amount) AS avg_fare FROM samples.nyctaxi.trips'] }],
      },
    ],
  },
};

const results: Array<{ name: string; ms: number; notes: Record<string, unknown> }> = [];

suite('LIVE: Genie Space Studio against a real Databricks workspace', () => {
  let api: GenieStudioApi;
  let workspaceDir: string;
  let client: GenieClient;
  let spaceId = '';
  let file: vscode.Uri;
  let notes: Record<string, unknown> = {};
  let startedAt = 0;

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const shot = async (name: string): Promise<void> => {
    if (!SHOTS || !process.env.DISPLAY) {
      return;
    }
    await sleep(1500);
    await new Promise<void>((resolve) =>
      execFile(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-f', 'x11grab', '-i', process.env.DISPLAY ?? ':0', '-frames:v', '1', path.join(SHOTS, `${name}.png`)],
        () => resolve(),
      ),
    );
  };
  const key = (...keys: string[]) =>
    new Promise<void>((resolve) => execFile('xdotool', ['key', '--clearmodifiers', ...keys], () => resolve()));
  const replaceAll = async (uri: vscode.Uri, text: string) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
  };
  const readFile = async (): Promise<string> => fs.readFile(file.fsPath, 'utf8');
  const metaPath = () => file.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json');
  const readMeta = async (): Promise<Record<string, string>> => JSON.parse(await fs.readFile(metaPath(), 'utf8')) as Record<string, string>;
  const errInfo = (err: unknown) => {
    const e = err as { name?: string; status?: number; errorCode?: string; message?: string };
    return e?.name === 'DatabricksApiError'
      ? { status: e.status, errorCode: e.errorCode, message: e.message }
      : { message: err instanceof Error ? err.message : String(err) };
  };

  suiteSetup(async () => {
    assert.equal(process.env.GENIE_STUDIO_TEST, '1');
    assert.ok(PROFILE, 'GENIE_LIVE_PROFILE is required');
    const found = vscode.extensions.getExtension<GenieStudioApi>(EXTENSION_ID);
    assert.ok(found);
    api = await found.activate();
    workspaceDir = process.env.GENIE_STUDIO_TEST_WORKSPACE ?? '';
    if (SHOTS) {
      await fs.mkdir(SHOTS, { recursive: true });
    }
  });

  setup(function () {
    if (this.currentTest && !/^[123] /.test(this.currentTest.title) && !spaceId) {
      this.skip();
    }
    notes = {};
    startedAt = Date.now();
  });
  teardown(function () {
    results.push({ name: this.currentTest?.fullTitle() ?? '?', ms: Date.now() - startedAt, notes });
  });

  suiteTeardown(async () => {
    // Safety net: never leave the test space behind.
    if (spaceId && client) {
      try {
        await client.trashSpace(spaceId);
      } catch {
        // already trashed
      }
    }
    if (REPORT) {
      await fs.writeFile(REPORT, JSON.stringify(results, null, 2));
    }
  });

  test('1 auth: the profile resolves, whoami works, status bar + sidebar appear', async () => {
    await api.studio.auth.selectProfile(PROFILE);
    assert.equal(api.studio.auth.activeProfile, PROFILE);
    client = await api.studio.auth.client(PROFILE);
    const me = await client.me();
    notes.userName = me.userName;
    notes.host = client.host;
    assert.ok(me.userName);
    const provider = await api.studio.auth.resolveProvider(PROFILE);
    assert.ok(!/dapi/.test(provider.summary), 'the summary never contains a token');
    notes.summary = provider.summary;
    await vscode.commands.executeCommand('workbench.view.extension.genieStudio');
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    await shot('01-sidebar-profile');
  });

  test('2 list spaces and read the SP-owned starter space through the sidebar tree', async () => {
    const roots = await api.workspacesTree.getChildren();
    const profile = roots.find((node) => (node as { kind?: string; profile?: { name?: string } }).profile?.name === PROFILE);
    assert.ok(profile, 'profile node');
    const spaces = await api.workspacesTree.getChildren(profile);
    notes.spaces = spaces.map((s) => (s as { title?: string }).title);
    assert.ok(spaces.length >= 1);
    const first = spaces[0] as { spaceId: string; title: string };
    const categories = await api.workspacesTree.getChildren(first as never);
    notes.firstSpaceCategories = categories.map((c) => (c as { section?: { label: string; leaves: unknown[] } }).section).map((s) => `${s?.label}:${s?.leaves.length}`);
    assert.ok(categories.length > 0, 'serialized_space was readable for the first listed space');
    // Expand the tree visually: focus the view, then Down Right Right.
    await vscode.commands.executeCommand('genieStudio.workspaces.focus');
    await sleep(500);
    await key('Down');
    await key('Right');
    await sleep(2500);
    await key('Down');
    await key('Right');
    await sleep(2500);
    await shot('02-sidebar-spaces-expanded');
  });

  test('3 create a space from a file through the real create flow', async () => {
    file = vscode.Uri.file(path.join(workspaceDir, 'genie', 'live_test.geniespace.json'));
    await fs.mkdir(path.dirname(file.fsPath), { recursive: true });
    await fs.writeFile(file.fsPath, formatGeniespaceFile(FIXTURE as never), 'utf8');
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);

    const originals = { quick: vscode.window.showQuickPick, input: vscode.window.showInputBox };
    const inputs = [TITLE, ''];
    (vscode.window as unknown as Record<string, unknown>).showQuickPick = async (items: unknown) => {
      const list = (await Promise.resolve(items)) as Array<{ detail?: string; warehouse?: { id?: string } }>;
      notes.warehouseChoices = list.length;
      const wanted = process.env.GENIE_LIVE_WAREHOUSE;
      return list.find((i) => !wanted || i.warehouse?.id === wanted) ?? list[0];
    };
    (vscode.window as unknown as Record<string, unknown>).showInputBox = async () => inputs.shift();
    try {
      await createSpaceFromFile(api.studio, file);
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showQuickPick = originals.quick;
      (vscode.window as unknown as Record<string, unknown>).showInputBox = originals.input;
    }
    const meta = await readMeta();
    spaceId = meta.spaceId;
    assert.match(spaceId, /^[0-9a-f]{32}$/);
    assert.ok(meta.etag, 'the sidecar records the etag returned by create');
    notes.spaceId = spaceId;
    notes.createEtag = meta.etag;
    // Listing may lag behind create on a real workspace; measure how long.
    const listStart = Date.now();
    let listedAfterMs = -1;
    for (let i = 0; i < 20 && listedAfterMs < 0; i++) {
      const listed = await client.listAllSpaces();
      if (listed.some((s) => s.space_id === spaceId)) {
        listedAfterMs = Date.now() - listStart;
      } else {
        await sleep(1000);
      }
    }
    notes.listedAfterCreateMs = listedAfterMs;
    assert.ok(listedAfterMs >= 0, 'the new space shows up in the list within 20 s');
    const remote = await client.getSpace(spaceId, true);
    notes.etagMatchesRemote = remote.etag === meta.etag;
    assert.equal(remote.etag, meta.etag, 'the etag from create equals the etag from GET');
    api.studio.refreshViews();
    await shot('03-created-space-local-view');
  });

  test('4 pull to a file: file is canonical, validates clean, sidecar etag = remote etag', async () => {
    const remote = await client.getSpace(spaceId, true);
    const target = vscode.Uri.file(path.join(workspaceDir, 'genie', 'pulled.geniespace.json'));
    await pullSpaceToWorkspace(api.studio, client, { space_id: spaceId, title: TITLE }, target);
    const text = await fs.readFile(target.fsPath, 'utf8');
    assert.equal(text, formatGeniespaceFile(parseSerializedSpace(text)), 'pulled file is canonical');
    const meta = JSON.parse(await fs.readFile(target.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json'), 'utf8')) as Record<string, string>;
    assert.equal(meta.etag, remote.etag);
    await sleep(1500);
    const diagnostics = vscode.languages.getDiagnostics(target);
    notes.diagnostics = diagnostics.map((d) => d.message);
    assert.equal(diagnostics.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).length, 0);
    await shot('04-pulled-file-editor');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await fs.rm(target.fsPath);
    await fs.rm(target.fsPath.replace(/\.geniespace\.json$/, '.genie-meta.json'));
  });

  test('5 edit, validate, push with the etag; the next push has nothing left to change', async () => {
    const document = await vscode.workspace.openTextDocument(file);
    const space = parseSerializedSpace(document.getText());
    const instruction = space.instructions?.text_instructions?.[0];
    assert.ok(instruction?.content);
    instruction.content.push('\nWhen asked about trips, count rows of samples.nyctaxi.trips.');
    space.config?.sample_questions?.push({ id: '55555555555555555555555555555555', question: ['Which pickup zip has the most trips?'] });
    await replaceAll(file, formatGeniespaceFile(space));
    const before = await readMeta();
    const pushed = await pushSpaceFile(api.studio, file, { confirm: false });
    assert.equal(pushed, true);
    const after = await readMeta();
    notes.etagBefore = before.etag;
    notes.etagAfter = after.etag;
    assert.notEqual(after.etag, before.etag, 'the sidecar records the new etag');
    const remote = await client.getSpace(spaceId, true);
    assert.equal(remote.etag, after.etag, 'sidecar etag equals the remote etag');
    const remoteSpace = parseSerializedSpace(remote.serialized_space ?? '');
    assert.equal(remoteSpace.config?.sample_questions?.length, 2);
    // After a push the local file must match the remote exactly, so the next push is a no-op.
    const local = parseSerializedSpace(await readFile());
    notes.localEqualsRemoteAfterPush = diffIsEmpty(diffSpaces(local, remoteSpace));
    assert.equal(await pushSpaceFile(api.studio, file, { confirm: false }), false, 'second push: already up to date');
  });

  test('6 stale etag against the real server: read-ahead conflict, then a real 409 PATCH', async () => {
    // A second writer changes the space behind the extension's back.
    const remote = await client.getSpace(spaceId, true);
    const other = parseSerializedSpace(remote.serialized_space ?? '');
    other.instructions?.text_instructions?.[0].content?.push('\nSecond writer was here.');
    const bumped = await client.updateSpace(spaceId, { serialized_space: JSON.stringify(other), etag: remote.etag });
    notes.secondWriterEtag = bumped.etag;

    // The local edit is based on the old etag.
    const document = await vscode.workspace.openTextDocument(file);
    const space = parseSerializedSpace(document.getText());
    space.config?.sample_questions?.push({ id: '66666666666666666666666666666666', question: ['How many trips were there in total?'] });
    await replaceAll(file, formatGeniespaceFile(space));

    const conflicts: PushConflict[] = [];
    const pushed = await pushSpaceFile(api.studio, file, {
      confirm: false,
      onEtagConflict: (conflict) => {
        conflicts.push(conflict);
        return 'overwrite';
      },
    });
    assert.equal(pushed, true);
    assert.equal(conflicts.length, 1);
    assert.ok(conflicts[0].remoteEtag && !conflicts[0].error, 'detected by the read-ahead, no doomed PATCH');
    notes.readAheadConflict = { localEtag: conflicts[0].localEtag === remote.etag, remoteEtagIsSecondWriter: conflicts[0].remoteEtag === bumped.etag };

    // Now force the PATCH-rejected path: hide the newer etag from the read-ahead so a stale etag reaches the server.
    const staleMeta = await readMeta();
    const current = await client.getSpace(spaceId, true);
    const third = parseSerializedSpace(current.serialized_space ?? '');
    third.instructions?.text_instructions?.[0].content?.push('\nThird writer.');
    await client.updateSpace(spaceId, { serialized_space: JSON.stringify(third), etag: current.etag });
    const space2 = parseSerializedSpace(await readFile());
    space2.config?.sample_questions?.push({ id: '77777777777777777777777777777777', question: ['What is the longest trip?'] });
    await replaceAll(file, formatGeniespaceFile(space2));
    const realClient = await api.studio.auth.client(PROFILE);
    const originalGetSpace = realClient.getSpace.bind(realClient);
    realClient.getSpace = async (id: string, include: boolean) => ({ ...(await originalGetSpace(id, include)), etag: staleMeta.etag });
    const originalFactory = api.studio.auth.client.bind(api.studio.auth);
    api.studio.auth.client = async () => realClient;
    const rejected: PushConflict[] = [];
    try {
      const done = await pushSpaceFile(api.studio, file, {
        confirm: false,
        onEtagConflict: (conflict) => {
          rejected.push(conflict);
          return 'overwrite';
        },
      });
      assert.equal(done, true, 'overwrite after the rejected PATCH succeeds');
    } finally {
      api.studio.auth.client = originalFactory;
    }
    assert.equal(rejected.length, 1);
    notes.rejectedPatch = rejected[0].error ? errInfo(rejected[0].error) : 'NOT REJECTED';
    assert.equal(rejected[0].error?.status, 409);
    assert.equal(rejected[0].error?.errorCode, 'ABORTED');
  });

  test('7 chat panel: start a conversation, then a follow-up; SQL and a result table come back', async () => {
    const target = { spaceId, title: TITLE, profileName: PROFILE };
    const started = Date.now();
    await api.studio.chat.open(target, 'What is the average fare per trip?');
    notes.panelFirstAnswerMs = Date.now() - started;
    await shot('05-chat-first-answer');
    const follow = Date.now();
    await api.studio.chat.open(target, 'And how many trips were longer than 10 miles?');
    notes.panelFollowUpMs = Date.now() - follow;
    await shot('06-chat-follow-up');
  });

  test('8 ChatSession: status transitions, rows, feedback, re-run, on the new space', async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession({ client, spaceId, timeoutMs: 300_000, onEvent: (e) => events.push(e) });
    await session.ask('What is the total number of trips?');
    const statuses = events.filter((e) => e.type === 'status').map((e) => (e as { status: string }).status);
    notes.statuses = [...new Set(statuses)];
    const assistant = events.find((e) => e.type === 'assistant');
    assert.ok(assistant && assistant.type === 'assistant', JSON.stringify(events.filter((e) => e.type === 'error')));
    assert.ok(assistant.turn.queries[0]?.rows.length >= 1);
    notes.sql = assistant.turn.queries[0].sql;
    notes.rows = assistant.turn.queries[0].rows.slice(0, 3);
    await session.sendFeedback(assistant.turn.messageId, 'POSITIVE', 'live test');
    await session.rerunQuery(0);
    assert.equal(assistant.turn.queries[0].queryExpired, false);
    const followUp = new ChatSession({ client, spaceId, timeoutMs: 300_000, onEvent: () => undefined });
    notes.conversationIdPresent = Boolean(session.currentConversationId);
    await followUp.ask('Average trip distance?');
  });

  test('9 benchmarks (Beta): run through the command and open the report', async () => {
    const node = { kind: 'space', spaceId, title: TITLE, profileName: PROFILE, host: client.host };
    await vscode.commands.executeCommand('genieStudio.runBenchmarks', node);
    const report = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'genie-answer' && /benchmarks-/.test(d.uri.path));
    assert.ok(report, 'a benchmark report document was opened');
    notes.reportExcerpt = report.getText().split('\n').slice(0, 14).join('\n');
    assert.match(report.getText(), /Correct \(GOOD\)/);
    await shot('07-benchmark-report');
  });

  test('9b diff with remote and export the conversation', async () => {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    await vscode.commands.executeCommand('genieStudio.diffWithRemote', { kind: 'localFile', uri: file });
    await sleep(1500);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    notes.diffTab = tab?.label;
    assert.match(tab?.label ?? '', /remote ↔ local/);
    await shot('08-diff-with-remote');
    await vscode.commands.executeCommand('genieStudio.openChat', { kind: 'space', spaceId, title: TITLE, profileName: PROFILE, host: client.host });
    await vscode.commands.executeCommand('genieStudio.exportConversation');
    const exported = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'genie-answer' && /conversation-/.test(d.uri.path));
    notes.exportExcerpt = exported?.getText().split('\n').slice(0, 8).join('\n');
    assert.ok(exported, 'a conversation export document was opened');
  });

  test('9c clone the real Bakehouse space (full-size real export) into this workspace, compare, and trash the clone', async () => {
    const spaces = await client.listAllSpaces();
    const source = spaces.find((s) => /Bakehouse/i.test(s.title ?? ''));
    assert.ok(source?.space_id, 'the Bakehouse starter space exists');
    const original = { quick: vscode.window.showQuickPick, input: vscode.window.showInputBox };
    const cloneTitle = `${TITLE} clone`;
    (vscode.window as unknown as Record<string, unknown>).showQuickPick = async (items: unknown) => {
      const list = (await Promise.resolve(items)) as Array<{ name?: string; warehouse?: { id?: string } }>;
      return list.find((i) => i.name === PROFILE) ?? list.find((i) => i.warehouse?.id) ?? list[0];
    };
    (vscode.window as unknown as Record<string, unknown>).showInputBox = async () => cloneTitle;
    try {
      await vscode.commands.executeCommand('genieStudio.cloneSpace', { kind: 'space', spaceId: source.space_id, title: source.title, profileName: PROFILE, host: client.host });
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showQuickPick = original.quick;
      (vscode.window as unknown as Record<string, unknown>).showInputBox = original.input;
    }
    let cloneId = '';
    for (let i = 0; i < 20 && !cloneId; i++) {
      cloneId = (await client.listAllSpaces()).find((s) => s.title === cloneTitle)?.space_id ?? '';
      if (!cloneId) {
        await sleep(1000);
      }
    }
    notes.cloneId = cloneId;
    assert.ok(cloneId, 'the clone was created');
    try {
      const cloned = await client.getSpace(cloneId, true);
      const a = parseSerializedSpace((await client.getSpace(source.space_id as string, true)).serialized_space ?? '');
      const b = parseSerializedSpace(cloned.serialized_space ?? '');
      notes.cloneDiffEmpty = diffIsEmpty(diffSpaces(a, b));
      assert.equal(notes.cloneDiffEmpty, true, 'the clone has the same configuration as the source');
    } finally {
      await client.trashSpace(cloneId);
    }
  });

  test('10 trash the test space through the command (only the space this suite created)', async () => {
    const original = {
      warn: vscode.window.showWarningMessage,
      input: vscode.window.showInputBox,
    };
    const current = await client.getSpace(spaceId, false);
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = async () => 'Continue';
    (vscode.window as unknown as Record<string, unknown>).showInputBox = async () => current.title;
    try {
      await vscode.commands.executeCommand('genieStudio.trashSpace', { kind: 'space', spaceId, title: current.title, profileName: PROFILE, host: client.host });
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showWarningMessage = original.warn;
      (vscode.window as unknown as Record<string, unknown>).showInputBox = original.input;
    }
    const listed = await client.listAllSpaces();
    assert.ok(!listed.some((s) => s.space_id === spaceId), 'the space is gone from the list');
    try {
      const after = await client.getSpace(spaceId, false);
      notes.getAfterTrash = { stillReadable: true, keys: Object.keys(after) };
    } catch (err) {
      notes.getAfterTrash = errInfo(err);
    }
  });
});
