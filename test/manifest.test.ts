import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

interface Manifest {
  contributes: {
    commands: Array<{ command: string; title: string; category?: string }>;
    menus: Record<string, MenuEntry[]>;
    configuration: { properties: Record<string, unknown> };
  };
}

const root = path.join(__dirname, '..', '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as Manifest;
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');

/** Commands that only make sense for a local *.geniespace.json file. */
const LOCAL_FILE_COMMANDS = [
  'genieStudio.pushSpace',
  'genieStudio.createSpaceFromFile',
  'genieStudio.diffWithRemote',
  'genieStudio.validateFile',
  'genieStudio.formatFile',
  'genieStudio.insertId',
];

test('local-file commands are gated to the file scheme in every menu they appear in', () => {
  let checked = 0;
  for (const section of ['commandPalette', 'editor/title', 'editor/context']) {
    for (const entry of manifest.contributes.menus[section] ?? []) {
      if (!LOCAL_FILE_COMMANDS.includes(entry.command)) {
        continue;
      }
      checked += 1;
      assert.ok(entry.when, `${section}: ${entry.command} needs a when clause`);
      assert.match(
        entry.when,
        /resourceScheme == file/,
        `${section}: ${entry.command} must not show for genie-remote: documents`,
      );
    }
  }
  assert.ok(checked >= 9, `expected the palette and editor title entries, found ${checked}`);
});

test('Open Chat is the first space context action and is present for linked local files', () => {
  const entries = manifest.contributes.menus['view/item/context'] ?? [];
  const spaceChat = entries.find(
    (entry) =>
      entry.command === 'genieStudio.openChat' &&
      entry.group?.startsWith('navigation') &&
      (entry.when ?? '').includes('viewItem =~ /^space/'),
  );
  assert.ok(spaceChat, 'the space context menu has an Open Chat entry');
  assert.equal(spaceChat.group, 'navigation@0');
  assert.ok(
    entries.some(
      (entry) => entry.command === 'genieStudio.openChat' && /localFile\.linked/.test(entry.when ?? ''),
    ),
    'linked local files can open the chat from the context menu',
  );
});

test('README documents every command that is not hidden from the palette', () => {
  const hidden = new Set(
    (manifest.contributes.menus.commandPalette ?? [])
      .filter((entry) => entry.when === 'false')
      .map((entry) => entry.command),
  );
  for (const command of manifest.contributes.commands) {
    if (hidden.has(command.command)) {
      continue;
    }
    const label = command.category ? `${command.category}: ${command.title}` : command.title;
    assert.ok(readme.includes(label), `README is missing the command "${label}"`);
  }
});

test('README documents every setting and points at the repository', () => {
  for (const key of Object.keys(manifest.contributes.configuration.properties)) {
    assert.ok(readme.includes(key), `README is missing the setting ${key}`);
  }
  assert.ok(readme.includes('https://github.com/the-broken-ai/genie-space-studio'));
});
