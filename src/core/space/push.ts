/**
 * How a push should send its optimistic-concurrency etag.
 *
 * `update-space.md` does not say which HTTP status a stale etag returns, so the push compares the
 * etag from the sidecar with the etag of the space it just read (`include_serialized_space=true`
 * returns the current one) *before* sending the PATCH. When both exist and differ the push is
 * already known to be based on an old version and the user is asked what to do; overwriting then
 * uses the fresh remote etag, which both succeeds and keeps protection against a second writer.
 */
export interface PushEtagPlan {
  /** True when the sidecar etag differs from the etag that was just read from the workspace. */
  conflict: boolean;
  /** Etag to send with the PATCH. On a conflict this is the fresh remote etag. */
  etag?: string;
}

/** Compares the sidecar etag with the etag of the remote space that was just read. */
export function planPushEtag(localEtag: string | undefined, remoteEtag: string | undefined): PushEtagPlan {
  if (localEtag && remoteEtag && localEtag !== remoteEtag) {
    return { conflict: true, etag: remoteEtag };
  }
  return { conflict: false, etag: localEtag };
}
