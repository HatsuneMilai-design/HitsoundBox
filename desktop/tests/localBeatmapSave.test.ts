import { invoke } from '@tauri-apps/api/core';
import { expect, it, vi } from 'vitest';
import { saveLocalBeatmapFolder } from '@/desktop/tauriApi';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn().mockResolvedValue({ rootPath: 'Songs' }),
}));

it('requests a new folder without forwarding stale bindings or source overwrite authority', async () => {
  const zip = new Uint8Array([80, 75]);
  await saveLocalBeatmapFolder(zip, 'Live Copy', 'Songs/Map', 'Source', ['a.osu'], { forceNewFolder: true, sourceGeneration: 7 });
  expect(invoke).toHaveBeenLastCalledWith('save_local_beatmap_folder_cmd', zip, {
    headers: { 'x-hsb-suggested-folder': 'Live%20Copy', 'x-hsb-force-new-folder': 'true' },
  });
});

it('forwards the source generation together with the bound files', async () => {
  const zip = new Uint8Array([80, 75]);
  await saveLocalBeatmapFolder(zip, 'Map', null, 'My Map', ['a.osu'], { sourceGeneration: 7 });
  expect(invoke).toHaveBeenLastCalledWith('save_local_beatmap_folder_cmd', zip, {
    headers: {
      'x-hsb-suggested-folder': 'Map',
      'x-hsb-force-new-folder': 'false',
      'x-hsb-source-generation': '7',
      'x-hsb-target-source-folder': 'My%20Map',
      'x-hsb-source-osu-names': encodeURIComponent('["a.osu"]'),
    },
  });
});
