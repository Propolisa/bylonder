// The editor's film: the page's (io_scene_babylon/runtime/film.js), drawing into the view's targets where it has them.
import { createFilm as createPageFilm } from '../io_scene_babylon/runtime/film.js';
import { viewTargets } from '../draw/view-targets.js';
import { appObservers } from '../runtime/app-observers.js';

export * from '../io_scene_babylon/runtime/film.js';

export function createFilm(scene, camera) {
  const film = appObservers(scene, () => createPageFilm(scene, camera)), ownTarget = film.target;
  film.target = () => viewTargets(camera)?.renderTarget ?? ownTarget();
  return film;
}
