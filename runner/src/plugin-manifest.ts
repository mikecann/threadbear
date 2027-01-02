// What a plugin.json can say besides its name and what it adds
// (agent-plugins.org/specification, §5), and what its files can be called. Apart
// from agent-plugins.ts, which loads one from a folder, so the list of other
// people's (plugin-listing.ts, plugin-github.ts) refuses what that would.

const KEYS = new Set([
  '$schema', 'name', 'version', 'description', 'author',
  'homepage', 'repository', 'license', 'keywords', 'extensions',
]);
const AUTHOR_KEYS = new Set(['name', 'email', 'url']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Why none of the plugin can be used, if it can't. */
export function manifestProblem(manifest: Record<string, unknown>): string | undefined {
  for (const f of ['version', 'description', 'homepage', 'repository', 'license']) {
    if (manifest[f] !== undefined && typeof manifest[f] !== 'string') return `plugin.json: ${f} must be a string.`;
  }
  if (manifest.author !== undefined) {
    if (!isPlainObject(manifest.author)) return 'plugin.json: author must be an object.';
    for (const [k, v] of Object.entries(manifest.author)) {
      if (!AUTHOR_KEYS.has(k)) return `plugin.json: unknown author field "${k}".`;
      if (typeof v !== 'string') return `plugin.json: author.${k} must be a string.`;
    }
  }
  if (manifest.keywords !== undefined && !(Array.isArray(manifest.keywords) && manifest.keywords.every((k) => typeof k === 'string'))) return 'plugin.json: keywords must be an array of strings.';
  return undefined;
}

/** What's ignored in it: fields it can't have (§5.2), and extensions that aren't any (§8.1). */
export function manifestIgnored(manifest: Record<string, unknown>): string[] {
  return ignoredFields(manifest).map((k) => (k === 'extensions' ? 'plugin.json: ignored non-object extensions field' : `plugin.json: ignored unknown field "${k}"`));
}

/** The names of those. */
export const ignoredFields = (manifest: Record<string, unknown>): string[] => Object.keys(manifest).filter((k) => !KEYS.has(k) || (k === 'extensions' && !isPlainObject(manifest[k])));
