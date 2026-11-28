import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveCliPath } from '../src/core/auth/cliPath';

test('CLI paths are left untouched outside Windows', () => {
  assert.equal(resolveCliPath('az', 'azure', 'linux'), 'az');
  assert.equal(resolveCliPath('az', 'azure', 'darwin'), 'az');
  assert.equal(resolveCliPath('databricks', 'databricks', 'linux'), 'databricks');
  assert.equal(resolveCliPath('/usr/local/bin/az', 'azure', 'linux'), '/usr/local/bin/az');
});

test('the Azure CLI becomes az.cmd on Windows', () => {
  assert.equal(resolveCliPath('az', 'azure', 'win32'), 'az.cmd');
  assert.equal(resolveCliPath('C:\\tools\\az', 'azure', 'win32'), 'C:\\tools\\az.cmd');
  assert.equal(
    resolveCliPath('C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az', 'azure', 'win32'),
    'C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd',
  );
});

test('an Azure CLI path that already has an extension is not changed', () => {
  assert.equal(resolveCliPath('az.cmd', 'azure', 'win32'), 'az.cmd');
  assert.equal(resolveCliPath('C:\\tools\\az.exe', 'azure', 'win32'), 'C:\\tools\\az.exe');
  assert.equal(resolveCliPath('az.bat', 'azure', 'win32'), 'az.bat');
});

test('the Databricks CLI is unchanged on Windows because execFile resolves databricks.exe', () => {
  assert.equal(resolveCliPath('databricks', 'databricks', 'win32'), 'databricks');
  assert.equal(resolveCliPath('C:\\tools\\databricks.exe', 'databricks', 'win32'), 'C:\\tools\\databricks.exe');
});

test('an empty configured path is returned as-is', () => {
  assert.equal(resolveCliPath('   ', 'azure', 'win32'), '   ');
});
