// The query keys that configure a tool page rather than its content: the
// colour theme, `embedded=true`, the host-bar flag `hostbar=1` and the
// collapsed-panel flag `side=0` (`workbench/embedding.ts`). The opening query is read without them, and a
// state write keeps them in front of the new query.

export const PAGE_KEYS: readonly string[] = ['theme', 'embedded', 'hostbar', 'side'];
