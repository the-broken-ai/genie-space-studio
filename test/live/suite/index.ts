import * as path from 'node:path';
import Mocha from 'mocha';

/** Mocha entry point for the live suite. Sequential: later tests use the space the first ones create. */
export function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: false, timeout: 300_000, bail: false });
  mocha.addFile(path.resolve(__dirname, 'live.test.js'));
  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} live test${failures === 1 ? '' : 's'} failed.`));
      } else {
        resolve();
      }
    });
  });
}
