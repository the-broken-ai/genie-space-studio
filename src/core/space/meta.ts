import { createHash } from 'node:crypto';
import * as path from 'node:path';

export const SPACE_FILE_SUFFIX = '.geniespace.json';
export const META_FILE_SUFFIX = '.genie-meta.json';

/** The `*.genie-meta.json` sidecar that links a local file to its remote space. Never holds secrets. */
export interface GenieSpaceMeta {
  spaceId: string;
  title: string;
  description?: string;
  warehouseId: string;
  profile: string;
  host: string;
  etag?: string;
  pulledAt: string;
  /** SHA-256 of the canonical file text at the last pull/push, used for sync-state checks. */
  contentHash?: string;
}

/** SHA-256 hex digest of the file text, for comparing a local file with its last synced state. */
export function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** lowercase, every run of non-alphanumerics becomes one underscore, no leading/trailing underscores. */
export function slugFromTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'space';
}

export function spaceFileNameFor(title: string): string {
  return `${slugFromTitle(title)}${SPACE_FILE_SUFFIX}`;
}

/** Replaces the .geniespace.json suffix with .genie-meta.json. */
export function metaPathFor(spaceFilePath: string): string {
  if (!spaceFilePath.endsWith(SPACE_FILE_SUFFIX)) {
    throw new Error(`"${spaceFilePath}" is not a ${SPACE_FILE_SUFFIX} file.`);
  }
  const base = spaceFilePath.slice(0, -SPACE_FILE_SUFFIX.length);
  return path.join(path.dirname(spaceFilePath), `${path.basename(base)}${META_FILE_SUFFIX}`);
}

/** Sorted keys, 2-space indent, trailing newline, like the space file. */
export function formatSpaceMeta(meta: GenieSpaceMeta): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(meta).sort()) {
    const value = (meta as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      sorted[key] = value;
    }
  }
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export function parseSpaceMeta(text: string): GenieSpaceMeta {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`The sidecar file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The sidecar file must contain a JSON object.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.spaceId !== 'string' || !record.spaceId) {
    throw new Error('The sidecar file has no spaceId. Pull the space again.');
  }
  const meta: GenieSpaceMeta = {
    spaceId: record.spaceId,
    title: typeof record.title === 'string' ? record.title : '',
    warehouseId: typeof record.warehouseId === 'string' ? record.warehouseId : '',
    profile: typeof record.profile === 'string' ? record.profile : '',
    host: typeof record.host === 'string' ? record.host : '',
    pulledAt: typeof record.pulledAt === 'string' ? record.pulledAt : '',
  };
  if (typeof record.description === 'string') {
    meta.description = record.description;
  }
  if (typeof record.etag === 'string') {
    meta.etag = record.etag;
  }
  if (typeof record.contentHash === 'string') {
    meta.contentHash = record.contentHash;
  }
  return meta;
}
