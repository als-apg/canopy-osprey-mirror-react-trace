// The query keys that configure a tool page rather than its content: the
// colour theme, `embedded=true`, the host-bar flag `hostbar=1`, the
// collapsed-panel flag `side=0` (`workbench/embedding.ts`) and `fromrecord=1`,
// a page the host opens with a recorded view (`record/messages.ts`). The
// opening query is read without them, no reported query contains them, and a
// state write keeps them in front of the new query.

export const PAGE_KEYS: readonly string[] = ['theme', 'embedded', 'hostbar', 'side', 'fromrecord'];
