import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoSelectProfile } from '../src/core/auth/profileSelection';

const names = (...values: string[]) => values.map((name) => ({ name }));

test('DATABRICKS_CONFIG_PROFILE wins when it names a known profile', () => {
  assert.equal(autoSelectProfile(names('dev', 'prod'), { DATABRICKS_CONFIG_PROFILE: 'prod' }), 'prod');
  assert.equal(
    autoSelectProfile(names('dev', 'DEFAULT'), { DATABRICKS_CONFIG_PROFILE: '  DEFAULT  ' }),
    'DEFAULT',
  );
});

test('an unknown DATABRICKS_CONFIG_PROFILE falls through to the other rules', () => {
  assert.equal(autoSelectProfile(names('dev'), { DATABRICKS_CONFIG_PROFILE: 'missing' }), 'dev');
  assert.equal(autoSelectProfile(names('dev', 'prod'), { DATABRICKS_CONFIG_PROFILE: 'missing' }), undefined);
});

test('DEFAULT is used next, even when other profiles exist', () => {
  assert.equal(autoSelectProfile(names('dev', 'DEFAULT', 'prod'), {}), 'DEFAULT');
  assert.equal(autoSelectProfile(names('DEFAULT'), { DATABRICKS_CONFIG_PROFILE: '' }), 'DEFAULT');
});

test('a single profile is selected without asking', () => {
  assert.equal(autoSelectProfile(names('dev'), {}), 'dev');
  assert.equal(autoSelectProfile(names('drive'), { DATABRICKS_CONFIG_PROFILE: '   ' }), 'drive');
});

test('several profiles and no hint means no automatic choice', () => {
  assert.equal(autoSelectProfile(names('dev', 'prod'), {}), undefined);
  assert.equal(autoSelectProfile([], {}), undefined);
});
