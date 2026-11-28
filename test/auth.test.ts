import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { AzureCliAuth, parseAzureCliToken } from '../src/core/auth/azure';
import { createProfileAuth, parseCliToken } from '../src/core/auth/index';
import { DatabricksM2mAuth } from '../src/core/auth/databricksM2m';
import { AzureSpnAuth } from '../src/core/auth/azure';
import { redact } from '../src/core/auth/redact';
import { AuthDeps, FetchFn } from '../src/core/auth/types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

function recordingFetch(response: () => Response): { fetchFn: FetchFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchFn = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      headers: Object.fromEntries(headers.entries()),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return response();
  };
  return { fetchFn, calls };
}

function deps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    fetchFn: async () => jsonResponse({}),
    now: () => 0,
    runCli: async () => ({ stdout: '', stderr: '' }),
    databricksCliPath: 'databricks',
    azureCliPath: 'az',
    env: {},
    homeDir: '/nonexistent-home-dir',
    ...overrides,
  };
}

test('Databricks M2M requests an all-apis token with Basic auth and caches it', async () => {
  let now = 1_000_000;
  const { fetchFn, calls } = recordingFetch(() => jsonResponse({ access_token: 'm2m-token', expires_in: 3600 }));
  const auth = new DatabricksM2mAuth('https://dbc-test.cloud.databricks.com', 'client-id', 'client-secret', {
    fetchFn,
    now: () => now,
  });

  assert.equal(await auth.getToken(), 'm2m-token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://dbc-test.cloud.databricks.com/oidc/v1/token');
  assert.equal(
    calls[0].headers.authorization,
    `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
  );
  assert.equal(calls[0].headers['content-type'], 'application/x-www-form-urlencoded');
  const body = new URLSearchParams(calls[0].body);
  assert.equal(body.get('grant_type'), 'client_credentials');
  assert.equal(body.get('scope'), 'all-apis');
  assert.equal(auth.summary, 'Databricks service principal client-id (OAuth M2M)');

  // Still cached well before the refresh point (expiry minus 5 minutes).
  now += 3_000_000;
  assert.equal(await auth.getToken(), 'm2m-token');
  assert.equal(calls.length, 1);

  // Past the refresh point, a new token is fetched.
  now += 400_000;
  await auth.getToken();
  assert.equal(calls.length, 2);

  // force bypasses the cache.
  await auth.getToken({ force: true });
  assert.equal(calls.length, 3);
});

test('Databricks M2M reports a redacted OAuth error', async () => {
  const { fetchFn } = recordingFetch(() =>
    jsonResponse({ error: 'invalid_client', error_description: 'bad secret client-secret-value' }, 400),
  );
  const auth = new DatabricksM2mAuth('https://dbc-test.cloud.databricks.com', 'id', 'client-secret-value', {
    fetchFn,
    now: () => 0,
  });
  await assert.rejects(() => auth.getToken(), (err: Error) => {
    assert.match(err.message, /invalid_client/);
    assert.ok(!err.message.includes('client-secret-value'));
    return true;
  });
});

test('Azure service principal requests a Databricks-scoped token', async () => {
  const { fetchFn, calls } = recordingFetch(() => jsonResponse({ access_token: 'azure-token', expires_in: 1800 }));
  const auth = new AzureSpnAuth('https://dbc-test.cloud.databricks.com', 'tenant-1', 'app-id', 'app-secret', {
    fetchFn,
    now: () => 0,
  });
  assert.equal(await auth.getToken(), 'azure-token');
  assert.equal(calls[0].url, 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token');
  const body = new URLSearchParams(calls[0].body);
  assert.equal(body.get('grant_type'), 'client_credentials');
  assert.equal(body.get('client_id'), 'app-id');
  assert.equal(body.get('client_secret'), 'app-secret');
  assert.equal(body.get('scope'), '2ff814a6-3304-4ab8-85cb-cd0e6f879c1d/.default');
  assert.equal(auth.summary, 'Azure service principal app-id in tenant tenant-1');
});

test('parseAzureCliToken handles expires_on (epoch seconds) and expiresOn (timestamp)', () => {
  const fromEpoch = parseAzureCliToken(
    JSON.stringify({ accessToken: 'az-token', expires_on: '1700000000' }),
    0,
  );
  assert.equal(fromEpoch.token, 'az-token');
  assert.equal(fromEpoch.expiresAt, 1_700_000_000_000);

  const fromExpiresOn = parseAzureCliToken(
    JSON.stringify({ accessToken: 'az-token', expiresOn: '2026-11-28T12:00:00.0000000Z' }),
    0,
  );
  assert.equal(fromExpiresOn.expiresAt, Date.parse('2026-11-28T12:00:00.000Z'));

  assert.throws(() => parseAzureCliToken('not json', 0), /did not print JSON/);
  assert.throws(() => parseAzureCliToken(JSON.stringify({}), 0), /no accessToken/);
});

test('Azure CLI auth runs az account get-access-token with the resource and tenant', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const auth = new AzureCliAuth('https://dbc-test.cloud.databricks.com', 'tenant-9', {
    now: () => 0,
    azureCliPath: 'az',
    env: { PATH: '/bin' },
    runCli: async (file, args) => {
      calls.push({ file, args });
      return { stdout: JSON.stringify({ accessToken: 'az-cli-token', expires_on: '1700000000' }), stderr: '' };
    },
  });
  assert.equal(await auth.getToken(), 'az-cli-token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'az');
  assert.deepEqual(calls[0].args, [
    'account',
    'get-access-token',
    '--resource',
    '2ff814a6-3304-4ab8-85cb-cd0e6f879c1d',
    '--output',
    'json',
    '--tenant',
    'tenant-9',
  ]);
});

test('Azure CLI auth explains a missing az binary', async () => {
  const auth = new AzureCliAuth('https://dbc-test.cloud.databricks.com', undefined, {
    now: () => 0,
    azureCliPath: '/missing/az',
    env: {},
    runCli: async () => {
      throw Object.assign(new Error('spawn /missing/az ENOENT'), { code: 'ENOENT' });
    },
  });
  await assert.rejects(() => auth.getToken(), /The Azure CLI was not found at "\/missing\/az"/);
});

test('parseCliToken reads access_token and expiry', () => {
  const parsed = parseCliToken(
    JSON.stringify({ access_token: 'cli-token', expiry: '2026-11-28T12:00:00Z' }),
    0,
  );
  assert.equal(parsed.token, 'cli-token');
  assert.equal(parsed.expiresAt, Date.parse('2026-11-28T12:00:00Z'));

  assert.throws(() => parseCliToken('{"nope":1}', 0), /no access_token/);
});

test('a CLI profile uses databricks auth token with the config file that defined it', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-cli-'));
  try {
    const cfgText = '[dev]\nhost = https://dbc-dev.cloud.databricks.com/\n';
    await fs.writeFile(path.join(home, '.databrickscfg'), cfgText);
    const calls: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    const provider = await createProfileAuth(
      'dev',
      deps({
        homeDir: home,
        databricksCliPath: '/opt/databricks',
        runCli: async (file, args, env) => {
          calls.push({ file, args, env });
          return {
            stdout: JSON.stringify({ access_token: 'cli-access', expiry: '2026-11-28T12:00:00Z' }),
            stderr: '',
          };
        },
      }),
    );
    assert.equal(provider.host, 'https://dbc-dev.cloud.databricks.com');
    assert.equal(await provider.getToken(), 'cli-access');
    assert.equal(calls[0].file, '/opt/databricks');
    assert.deepEqual(calls[0].args, ['auth', 'token', '-p', 'dev']);
    assert.equal(calls[0].env.DATABRICKS_CONFIG_FILE, path.join(home, '.databrickscfg'));
    assert.match(provider.summary, /profile "dev"/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('a missing Databricks CLI produces an actionable error', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-cli-missing-'));
  try {
    await fs.writeFile(path.join(home, '.databrickscfg'), '[dev]\nhost = https://dbc-dev.cloud.databricks.com\n');
    const provider = await createProfileAuth(
      'dev',
      deps({
        homeDir: home,
        databricksCliPath: '/missing/databricks',
        runCli: async () => {
          throw Object.assign(new Error('spawn /missing/databricks ENOENT'), { code: 'ENOENT' });
        },
      }),
    );
    await assert.rejects(() => provider.getToken(), (err: Error) => {
      assert.match(err.message, /was not found at "\/missing\/databricks"/);
      assert.match(err.message, /genieStudio\.databricksCliPath/);
      return true;
    });
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('unknown profiles and missing hosts are clear errors', async () => {
  await assert.rejects(
    () => createProfileAuth('ghost', deps()),
    /Profile "ghost" was not found/,
  );
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-nohost-'));
  try {
    await fs.writeFile(path.join(home, '.databrickscfg'), '[nohost]\naccount_id = abc\n');
    await assert.rejects(() => createProfileAuth('nohost', deps({ homeDir: home })), /has no host/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('CLI failures are redacted', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-redact-'));
  try {
    await fs.writeFile(path.join(home, '.databrickscfg'), '[dev]\nhost = https://dbc-dev.cloud.databricks.com\n');
    // Fake token, assembled at runtime so secret scanners don't flag the fixture.
    const token = ['dapi', '0123456789abcdef'.repeat(2)].join('');
    const provider = await createProfileAuth(
      'dev',
      deps({
        homeDir: home,
        runCli: async () => {
          throw Object.assign(new Error('failed'), { stderr: `bad token ${token}` });
        },
      }),
    );
    await assert.rejects(() => provider.getToken(), (err: Error) => {
      assert.ok(!err.message.includes(token), `message leaked the token: ${err.message}`);
      assert.match(err.message, /failed/);
      return true;
    });
    assert.ok(!redact(`Authorization: Bearer ${token}`).includes(token));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('a PAT profile returns the configured token without calling the CLI', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gss-pat-'));
  try {
    await fs.writeFile(
      path.join(home, '.databrickscfg'),
      '[pat]\nhost = https://dbc-pat.cloud.databricks.com\ntoken = dapi-abc\n',
    );
    let cliCalls = 0;
    const provider = await createProfileAuth(
      'pat',
      deps({
        homeDir: home,
        runCli: async () => {
          cliCalls++;
          return { stdout: '{}', stderr: '' };
        },
      }),
    );
    assert.equal(await provider.getToken(), 'dapi-abc');
    assert.equal(cliCalls, 0);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
