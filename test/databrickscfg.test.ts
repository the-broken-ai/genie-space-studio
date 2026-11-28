import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  databricksCfgFiles,
  parseDatabricksCfg,
  profileAuthKind,
  readProfiles,
} from '../src/core/auth/databrickscfg';

test('parseDatabricksCfg reads sections, comments and values', () => {
  const text = [
    '# a comment',
    '; another comment',
    '',
    '[DEFAULT]',
    'host = https://dbc-default.cloud.databricks.com',
    'token = dapi-default',
    '',
    '  [ dev ]  ',
    'host=https://dbc-dev.cloud.databricks.com/',
    'Client_ID = abc',
    'client_secret = shh',
    '',
    'malformed line without equals',
  ].join('\n');

  const profiles = parseDatabricksCfg(text, '/home/u/.databrickscfg');
  assert.equal(profiles.length, 2);
  assert.equal(profiles[0].name, 'DEFAULT');
  assert.equal(profiles[0].values.host, 'https://dbc-default.cloud.databricks.com');
  assert.equal(profiles[1].name, 'dev');
  assert.equal(profiles[1].values.host, 'https://dbc-dev.cloud.databricks.com/');
  assert.equal(profiles[1].values.client_id, 'abc');
  assert.equal(profiles[1].values.client_secret, 'shh');
  assert.equal(profiles[1].file, '/home/u/.databrickscfg');
});

test('databricksCfgFiles puts DATABRICKS_CONFIG_FILE first and supports ~', () => {
  assert.deepEqual(databricksCfgFiles({}, '/home/u'), ['/home/u/.databrickscfg']);
  assert.deepEqual(databricksCfgFiles({ DATABRICKS_CONFIG_FILE: '~/team.cfg' }, '/home/u'), [
    '/home/u/team.cfg',
    '/home/u/.databrickscfg',
  ]);
  assert.deepEqual(databricksCfgFiles({ DATABRICKS_CONFIG_FILE: '/home/u/.databrickscfg' }, '/home/u'), [
    '/home/u/.databrickscfg',
  ]);
});

test('readProfiles lets the DATABRICKS_CONFIG_FILE profile win on name clashes', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-cfg-'));
  try {
    await fs.writeFile(
      path.join(home, '.databrickscfg'),
      '[shared]\nhost = https://home.example.com\n\n[homeonly]\nhost = https://homeonly.example.com\n',
    );
    const envFile = path.join(home, 'team.cfg');
    await fs.writeFile(envFile, '[shared]\nhost = https://env.example.com\n');

    const profiles = await readProfiles({ DATABRICKS_CONFIG_FILE: envFile }, home);
    const shared = profiles.find((profile) => profile.name === 'shared');
    assert.ok(shared);
    assert.equal(shared.values.host, 'https://env.example.com');
    assert.equal(shared.file, envFile);
    assert.ok(profiles.some((profile) => profile.name === 'homeonly'));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('readProfiles returns an empty list when no config file exists', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-empty-'));
  try {
    assert.deepEqual(await readProfiles({}, home), []);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('profileAuthKind maps the supported credential shapes', () => {
  assert.equal(profileAuthKind({ host: 'x' }), 'cli');
  assert.equal(profileAuthKind({ host: 'x', token: 'dapi' }), 'pat');
  assert.equal(profileAuthKind({ host: 'x', client_id: 'a', client_secret: 'b' }), 'oauth-m2m');
  assert.equal(
    profileAuthKind({ host: 'x', azure_client_id: 'a', azure_client_secret: 'b', azure_tenant_id: 'c' }),
    'azure-client-secret',
  );
  assert.equal(profileAuthKind({ host: 'x', auth_type: 'azure-cli' }), 'azure-cli');
  // An explicit auth_type wins over other fields.
  assert.equal(profileAuthKind({ host: 'x', auth_type: 'pat', token: 't', client_id: 'a', client_secret: 'b' }), 'pat');
  // Incomplete Azure triples fall back to the next applicable kind.
  assert.equal(profileAuthKind({ host: 'x', azure_client_id: 'a', azure_client_secret: 'b' }), 'cli');
  assert.equal(profileAuthKind({ host: 'x', azure_client_id: 'a', token: 't' }), 'pat');
});
