import type { JsonSchemaValue } from './json-schema-editor-types.ts';

export type LocalDefinition = { label: string; value: string };

/** List both local definition keywords without resolving or fetching references. */
export function localDefinitions(schema: JsonSchemaValue | null): LocalDefinition[] {
  if (typeof schema !== 'object' || schema === null) return [];
  return (['$defs', 'definitions'] as const).flatMap((keyword) => {
    const entries = schema[keyword];
    if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return [];
    return Object.keys(entries).map((name) => ({
      label: name,
      value: `#/${keyword}/${encodeURIComponent(name.replaceAll('~', '~0').replaceAll('/', '~1'))}`,
    }));
  });
}

export function matchesLocalDefinition(option: LocalDefinition, query: string): boolean {
  return `${option.label} ${option.value}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
}
