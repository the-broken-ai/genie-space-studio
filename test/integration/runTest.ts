import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';
import { startFakeDatabricks } from './fakeDatabricks';

/**
 * Downloads (and caches in .vscode-test/) a VS Code build, starts the fake Databricks server, writes
 * a temporary ~/.databrickscfg and workspace, and runs the mocha suite inside the extension host.
 */
async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, '../../..');
  const extensionTestsPath = path.resolve(__dirname, './suite/index');
  const fixture = path.join(extensionDevelopmentPath, 'test', 'fixtures', 'rich.geniespace.json');

  const server = await startFakeDatabricks({ token: 'test-token', spaceFixture: fixture });
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'genie-studio-smoke-'));
  const workspaceDir = path.join(tempRoot, 'workspace');
  await fs.mkdir(workspaceDir, { recursive: true });
  const configFile = path.join(tempRoot, 'databrickscfg');
  await fs.writeFile(configFile, `[smoke]\nhost = ${server.url}\ntoken = test-token\n`, 'utf8');

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [workspaceDir, '--disable-extensions', '--no-sandbox', '--disable-gpu'],
      extensionTestsEnv: {
        DATABRICKS_CONFIG_FILE: configFile,
        GENIE_STUDIO_TEST: '1',
        GENIE_STUDIO_TEST_HOST: server.url,
        GENIE_STUDIO_TEST_WORKSPACE: workspaceDir,
      },
    });
  } finally {
    await server.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Extension-host test run failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
