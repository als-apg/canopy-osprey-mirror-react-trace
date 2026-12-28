// Status-line hint text: the armed tool's hint, kept apart from
// StatusLine.tsx so that module exports only its component
// (react-refresh/only-export-components).
import type { Catalog, HintContext } from './catalog/types';
import type { Tool } from './tools';

/**
 * The armed tool's status-line hint, from its definition's `hint` in
 * `catalog`; `null` for the cursor (nothing armed) or a kind the catalog
 * does not offer.
 */
export function toolHintIn(
  catalog: Catalog,
  tool: Tool | undefined,
  ctx: HintContext
): string | null {
  if (!tool || tool === 'cursor') return null;
  return catalog.byKind(tool)?.hint(ctx) ?? null;
}
