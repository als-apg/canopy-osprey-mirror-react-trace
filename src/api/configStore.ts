// Whether this build's deployment has Magpie's config store, from
// VITE_CANOPY_CONFIG_STORE: `off` says it has none, anything else (unset
// included) that it has one. Without one, Trace asks for no site settings
// document (src/site reads only config.json), hides the Config store action
// and ignores a `?config=` link. Read at each call, as the base path is.
export function configStoreEnabled(
  raw: string | undefined = import.meta.env.VITE_CANOPY_CONFIG_STORE as string | undefined
): boolean {
  return (raw ?? '').trim().toLowerCase() !== 'off';
}
