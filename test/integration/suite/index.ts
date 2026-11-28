import * as path from 'node:path';
import Mocha from 'mocha';

/** Mocha entry point used by @vscode/test-electron. Runs with the TDD interface. */
export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: true, timeout: 120_000 });
  mocha.addFile(path.resolve(__dirname, 'extension.test.js'));
  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} extension-host test${failures === 1 ? '' : 's'} failed.`));
      } else {
        resolve();
      }
    });
  });
}
