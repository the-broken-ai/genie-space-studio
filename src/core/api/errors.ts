import { DatabricksApiError } from './genieClient';

/**
 * Recognises a Databricks API error by shape as well as by class. The extension-host tests load a
 * second copy of this module, so an error thrown by the bundled client is not `instanceof` the
 * test copy's class; `name` and `status` are stable across both.
 */
function isApiError(err: unknown): err is DatabricksApiError {
  if (err instanceof DatabricksApiError) {
    return true;
  }
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as { name?: unknown; status?: unknown };
  return candidate.name === 'DatabricksApiError' && typeof candidate.status === 'number';
}

/**
 * True when an update was rejected because the remote space changed since it was read.
 *
 * Databricks reports a stale etag as 409 ABORTED or, on some workspaces, as a 400 whose message
 * mentions the etag. Anything else — including other 400s — is a real error and must be shown.
 */
export function etagConflict(err: unknown): boolean {
  if (!isApiError(err)) {
    return false;
  }
  if (err.status === 409 || err.status === 412) {
    return true;
  }
  return err.status === 400 && /etag/i.test(`${err.errorCode ?? ''} ${err.message}`);
}
