// MapLibre GL ships the styles for its canvas, controls, popups and attribution
// as a stylesheet. Importing this module once from any map component pulls the
// bundled CSS into the build (Vite handles the asset URL rewriting).
import { setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 does not find its worker file in a bundled app, so the app names it. On the dev
// server Vite's `?worker&url` serves the file as it is. The production build answers this exact
// import in vite-plugins/mapWorker.ts instead: the worker becomes a file that imports the code it
// shares with the map library, in place of a self-contained file with a second copy of that code.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);
