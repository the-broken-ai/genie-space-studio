import assert from 'node:assert/strict';
import { test } from 'node:test';
import { etagConflict } from '../src/core/api/errors';
import { DatabricksApiError } from '../src/core/api/genieClient';
import { planPushEtag } from '../src/core/space/push';

test('an unchanged etag plans a normally protected PATCH', () => {
  assert.deepEqual(planPushEtag('etag-1', 'etag-1'), { conflict: false, etag: 'etag-1' });
});

test('a sidecar etag that differs from the remote is a conflict and uses the fresh etag', () => {
  assert.deepEqual(planPushEtag('etag-1', 'etag-2'), { conflict: true, etag: 'etag-2' });
  assert.deepEqual(planPushEtag('etag-1', 'etag-1 '), { conflict: true, etag: 'etag-1 ' });
});

test('with only one etag the push proceeds the old way', () => {
  assert.deepEqual(planPushEtag(undefined, 'etag-2'), { conflict: false, etag: undefined });
  assert.deepEqual(planPushEtag('etag-1', undefined), { conflict: false, etag: 'etag-1' });
  assert.deepEqual(planPushEtag(undefined, undefined), { conflict: false, etag: undefined });
  assert.deepEqual(planPushEtag('', 'etag-2'), { conflict: false, etag: '' });
});

test('409 and 412 are etag conflicts regardless of the message', () => {
  assert.equal(etagConflict(new DatabricksApiError('Conflict', 409, 'ABORTED')), true);
  assert.equal(etagConflict(new DatabricksApiError('Precondition failed', 412)), true);
  assert.equal(etagConflict(new DatabricksApiError('Something changed', 409)), true);
});

test('a 400 that mentions the etag is treated as a conflict', () => {
  assert.equal(etagConflict(new DatabricksApiError('The etag does not match the current version.', 400)), true);
  assert.equal(etagConflict(new DatabricksApiError('Invalid request', 400, 'ETAG_MISMATCH')), true);
});

test('an API error from another module copy is still recognised by shape', () => {
  const foreign = Object.assign(new Error('The etag does not match.'), {
    name: 'DatabricksApiError',
    status: 409,
    errorCode: 'ABORTED',
  });
  assert.equal(etagConflict(foreign), true);
  assert.equal(etagConflict(Object.assign(new Error('Conflict'), { status: 409 })), false);
});

test('other 400s, other statuses and non-API errors are not conflicts', () => {
  assert.equal(etagConflict(new DatabricksApiError('Invalid serialized_space.', 400, 'INVALID_PARAMETER_VALUE')), false);
  assert.equal(etagConflict(new DatabricksApiError('No access.', 403, 'PERMISSION_DENIED')), false);
  assert.equal(etagConflict(new DatabricksApiError('Server error with an old etag field.', 500)), false);
  assert.equal(etagConflict(new Error('etag does not match')), false);
  assert.equal(etagConflict(undefined), false);
});
