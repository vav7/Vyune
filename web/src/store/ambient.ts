import { createStore } from 'solid-js/store';

export type AmbientMode = 'living';

export const [ambientStore] = createStore<{
  mode: AmbientMode;
  intensity: number;
}>({
  mode: 'living',
  intensity: 1,
});
