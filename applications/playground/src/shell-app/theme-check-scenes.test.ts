import { expect, it } from 'bun:test';

import { referencedSceneIds } from './theme-check-scenes.ts';
import { themePreviewSceneById } from './theme-preview-scenes.ts';

// `sceneSitesFor` drops a site whose scene the manifest does not know, so a renamed or mistyped
// scene id would silently remove contrast check sites rather than fail.
it('names only scenes the preview manifest defines', () => {
  for (const sceneId of referencedSceneIds()) {
    expect(themePreviewSceneById(sceneId), sceneId).toBeDefined();
  }
});
