// The browse placement and comparison copy follow the Cinder component catalog proposal.
import catalog from './component-catalog.json' with { type: 'json' };
import { componentLabel } from './humanize.ts';
import { buildComponentHref } from './routing.ts';

type CatalogComponent = {
  id: string;
  description: string;
  parent?: string;
  inline?: boolean;
  reference?: string;
  importFrom?: string;
  tasks?: string[];
};

type CatalogCategory = {
  title: string;
  group: string;
  families: { title: string; components: CatalogComponent[] }[];
};

function slug(title: string): string {
  return title.toLowerCase().replaceAll(' ', '-');
}

export const COMPONENT_CATALOG_PATH = '/catalog';

export const catalogSections = (catalog as CatalogCategory[]).map(({ title, group, families }) => ({
  title,
  group,
  id: slug(title),
  families: families.map(({ title: familyTitle, components }) => ({
    title: familyTitle,
    id: slug(familyTitle),
    options: components.filter((component) => component.parent === undefined),
    components,
  })),
}));

export const catalogGroups = Object.entries(
  Object.groupBy(catalogSections, ({ group }) => group),
).map(([title, categories]) => ({ title, categories: categories ?? [] }));

type CatalogFamily = (typeof catalogSections)[number]['families'][number];

const catalogEntries = catalogSections.flatMap((section) =>
  section.families.flatMap((family) =>
    family.components.map((component) => ({ component, family, category: section.title })),
  ),
);

const byId = new Map(catalogEntries.map((entry) => [entry.component.id, entry]));

export function catalogEntry(id: string) {
  return byId.get(id);
}

export function catalogComponentLabel(component: CatalogComponent): string {
  return component.reference?.includes('.') === true
    ? component.reference
    : componentLabel(component.id);
}

export function catalogFamilyHref(family: CatalogFamily): string {
  return `${COMPONENT_CATALOG_PATH}#${family.id}`;
}

export function catalogComponentHref(id: string): string {
  let component = catalogEntry(id)?.component;
  while (component?.inline === true && component.parent !== undefined) {
    component = catalogEntry(component.parent)?.component;
  }
  if (component === undefined || component.id === id) return buildComponentHref(id);
  return `${buildComponentHref(component.id)}#part-${id}`;
}

export function catalogParts(parent: string): CatalogComponent[] {
  return catalogEntries
    .map(({ component }) => component)
    .filter((component) => component.parent === parent);
}

export function catalogNavigation(inventory: readonly string[]) {
  const available = new Set(inventory);
  const searchable = new Set(catalogSearchNames(inventory));
  return catalogSections
    .map(({ title, id, families }) => ({
      title,
      id,
      families: families
        .map((family) => ({
          ...family,
          options: family.options.filter((component) => available.has(component.id)),
        }))
        .filter((family) => family.components.some((component) => searchable.has(component.id))),
    }))
    .filter((section) => section.families.length > 0);
}

export function catalogSearchNames(inventory: readonly string[]): string[] {
  const available = new Set(inventory);
  for (const { component } of catalogEntries) {
    let current: CatalogComponent | undefined = component;
    while (current !== undefined) {
      if (available.has(current.id)) {
        available.add(component.id);
        break;
      }
      current = current.parent === undefined ? undefined : catalogEntry(current.parent)?.component;
    }
  }
  return [...available];
}
