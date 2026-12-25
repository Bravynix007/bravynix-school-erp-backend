/**
 * What BravyNix writes for itself on a school's billing records: the note on a price, the note on a student count and
 * the reason a due was cancelled. Only the Super Admin reads them (API design 10.22), so whatever shows a school its
 * records asks this one list. The keys are table names; `columns` are the names both in the table and in the values of
 * its audit entries.
 */
export const PLATFORM_ONLY_FIELDS = {
  institution_price_rates: { entityType: 'institution_price_rate', columns: ['note'] },
  platform_dues: { entityType: 'platform_due', columns: ['student_count_note', 'cancel_reason'] },
} as const;

/**
 * Records of the platform's own that carry a school's ID: a school is shown none of their audit entries. An
 * `export_run` is the Super Admin's full export of an Institution, with the reason given for a legal one; a
 * `platform_due_proof` is BravyNix's proof that a due was paid.
 */
export const PLATFORM_ONLY_ENTITY_TYPES = ['export_run', 'platform_due_proof'] as const;

const HIDDEN_BY_ENTITY = new Map<string, readonly string[]>(
  Object.values(PLATFORM_ONLY_FIELDS).map(({ entityType, columns }) => [entityType, columns]),
);

/** The `oldValues` or `newValues` of an audit entry of [entityType] as a school reads them: without the fields above. */
export function withoutPlatformOnly(entityType: string | null, values: unknown): unknown {
  const hidden = HIDDEN_BY_ENTITY.get(entityType ?? '');
  if (!hidden || typeof values !== 'object' || values === null) return values;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !hidden.includes(key)));
}

/**
 * The audit entries about a Society that outlive its data (design 5): BravyNix's own on onboarding, deactivation,
 * billing, export and deletion, when a Super Admin or the system wrote them. Everything else of the school's activity
 * log goes with it.
 */
export const PURGE_KEPT_ENTITY_TYPES: readonly string[] = [
  'society',
  'institution',
  'institution_price_rate',
  'platform_due',
  ...PLATFORM_ONLY_ENTITY_TYPES,
];
