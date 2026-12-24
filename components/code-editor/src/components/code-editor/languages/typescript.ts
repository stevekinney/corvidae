import { javascript } from '@codemirror/lang-javascript';
import type { Extension } from '@codemirror/state';

export const language = (): Extension => javascript({ typescript: true });
