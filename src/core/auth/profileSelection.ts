import type { DatabricksProfile } from './databrickscfg';

/**
 * The profile to use when the user has not selected one explicitly.
 *
 * Order, following the Databricks CLI and SDK defaults:
 * 1. `DATABRICKS_CONFIG_PROFILE` when it names a profile that exists.
 * 2. A profile called `DEFAULT`.
 * 3. The only profile, when exactly one exists.
 *
 * Anything else returns undefined so the extension asks which workspace to use instead of quietly
 * picking one. The result is never persisted: it is recomputed from the config on every activation.
 */
export function autoSelectProfile(
  profiles: readonly Pick<DatabricksProfile, 'name'>[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  const names = profiles.map((profile) => profile.name);
  const preferred = env.DATABRICKS_CONFIG_PROFILE?.trim();
  if (preferred && names.includes(preferred)) {
    return preferred;
  }
  if (names.includes('DEFAULT')) {
    return 'DEFAULT';
  }
  return names.length === 1 ? names[0] : undefined;
}
