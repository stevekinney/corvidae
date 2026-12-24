import { yaml } from '@codemirror/lang-yaml';
import type { Extension } from '@codemirror/state';

export const language = (): Extension => yaml();
