import { buildRasterStyle, type LatLng } from '@parkio/geo';
import {
  MAPLIBRE_RUNTIME_CSS,
  MAPLIBRE_RUNTIME_JS,
  MAPLIBRE_RUNTIME_VERSION,
} from './vendor/maplibreRuntime.generated';
import { safeJsonForHtmlScript } from './safeJsonForHtmlScript';

/**
 * Self-contained HTML document hosting MapLibre GL JS inside a WebView — the
 * isolated map renderer. RN talks to it only through the bridge:
 * `window.__parkio_dispatch(json)` inbound, `ReactNativeWebView.postMessage`
 * outbound.
 *
 * Marker semantics (product language):
 * - Municipal = GREEN P (category color; occupancy is secondary opacity)
 * - Community = BLUE P (authenticated only; freshness ring is secondary chrome)
 * - Destination / user location remain visually distinct
 *
 * Design notes (pen `mob/map`): desaturated OSM raster; DOM markers sized for
 * mobile hit targets; selection uses scale/outline/halo without recoloring
 * category. Result counts stay level-capped (≤50).
 *
 * MapLibre JS/CSS are packaged from npm maplibre-gl (no runtime CDN fetch).
 */

/** Packaged MapLibre GL JS version (see vendor/maplibre-runtime.manifest.json). */
export const MAPLIBRE_VERSION = MAPLIBRE_RUNTIME_VERSION;

export interface MapHtmlColors {
  /** Freshness ramp (secondary chrome on community markers). */
  fresh: string;
  aging: string;
  expiring: string;
  /** Ring track + chrome. */
  track: string;
  pillBg: string;
  pillText: string;
  muted: string;
  /** Selected pulse + user dot + community category (BLUE P). */
  primary: string;
  userDot: string;
  userHalo: string;
  /** Municipal category fill (GREEN P) — theme secondary. */
  municipal: string;
  /** Glyph on municipal fill (white in light, dark ink in dark). */
  municipalGlyph: string;
  /** Glyph on community blue fill. */
  communityGlyph: string;
}

export interface MapHtmlOptions {
  center: LatLng;
  zoom: number;
  mode: 'light' | 'dark';
  colors: MapHtmlColors;
  /** Show interactive spot markers (main map). Pickers pass false. */
  interactiveSpots?: boolean;
  /** False: a still picture that takes no drag, pinch or tap. */
  interactive?: boolean;
  /**
   * Test-only: fail before MapLibre Map construction (injected init failure).
   * Used for acceptance of the native error UI — not actual GPU capability.
   */
  forceInitFailure?: boolean;
  /**
   * Post the map centre on every move frame. Off unless a caller listens: each frame is a
   * bridge message parsed on the JS thread.
   */
  emitMove?: boolean;
  /**
   * Sent with `boot` and `ready`, so the host can ignore a late message from a document it has
   * already replaced (theme change, retry).
   */
  documentId?: string;
  /** Language of the page, so that a screen reader reads it with the right voice. */
  language?: string;
  /** What a screen reader calls the map and what is on it; without them it hears MapLibre's English. */
  labels?: MapHtmlLabels;
}

export interface MapHtmlLabels {
  map: string;
  toggleAttribution: string;
  userLocation: string;
  approximateUserLocation: string;
}

export interface MapSpotMarker {
  id: string;
  lat: number;
  lng: number;
  createdAt: string;
  /** Null while pending moderation — map markers for live spots always have a value. */
  expiresAt: string | null;
  /** Live statuses tick the secondary freshness ring; others mute the ring. */
  live: boolean;
  /** Suspicious flag renders the warning glyph. */
  warning?: boolean;
  /** Screen-reader label (authenticated community context only). */
  accessibilityLabel?: string;
}

/**
 * Municipal facility marker payload — separate inventory from {@link MapSpotMarker}.
 * Never passed through setSpots.
 */
export interface MapMunicipalMarkerPayload {
  id: string;
  lat: number;
  lng: number;
  /** live | aging | full | full_aging | closed | out_of_service | stale_live | static | invalid */
  occupancyKind: string;
  accessibilityLabel?: string;
}

function assertFiniteCamera(center: LatLng, zoom: number): { lat: number; lng: number; zoom: number } {
  if (
    typeof center.lat !== 'number' ||
    typeof center.lng !== 'number' ||
    !Number.isFinite(center.lat) ||
    !Number.isFinite(center.lng) ||
    center.lat < -90 ||
    center.lat > 90 ||
    center.lng < -180 ||
    center.lng > 180
  ) {
    throw new Error('buildMapHtml: invalid initial center');
  }
  if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < 0 || zoom > 22) {
    throw new Error('buildMapHtml: invalid initial zoom');
  }
  return { lat: center.lat, lng: center.lng, zoom };
}

export function buildMapHtml(options: MapHtmlOptions): string {
  const { mode, colors } = options;
  const camera = assertFiniteCamera(options.center, options.zoom);
  const style = buildRasterStyle();
  const styleJson = safeJsonForHtmlScript(style);
  const colorsJson = safeJsonForHtmlScript(colors);
  const interactive = options.interactiveSpots !== false;
  const { labels } = options;
  const mapLocaleJson = safeJsonForHtmlScript(
    labels
      ? { 'Map.Title': labels.map, 'AttributionControl.ToggleAttribution': labels.toggleAttribution }
      : {},
  );

  const canvasFilter =
    mode === 'dark'
      ? 'invert(1) hue-rotate(200deg) saturate(0.22) brightness(0.82) contrast(0.9)'
      : 'saturate(0.32) contrast(0.94) brightness(1.05)';

  // Local MapLibre runtime — never fetched from a CDN at map startup.
  const maplibreCss = MAPLIBRE_RUNTIME_CSS;
  const maplibreJs = MAPLIBRE_RUNTIME_JS;

  return `<!DOCTYPE html>
<html${options.language ? ` lang="${options.language}"` : ''}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: https://tile.openstreetmap.org; connect-src https://tile.openstreetmap.org; worker-src blob:; child-src blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none';" />
  <style>${maplibreCss}</style>
  <script>${maplibreJs}</script>
  <style>
    html, body, #map { margin: 0; padding: 0; height: 100%; width: 100%; background: ${
      mode === 'dark' ? '#0B1626' : '#ECEFF3'
    }; overflow: hidden; }
    .maplibregl-canvas { filter: ${canvasFilter}; }
    .maplibregl-ctrl-attrib { font-size: 9px; opacity: 0.75; }
    .maplibregl-ctrl-bottom-left { display: none; }

    /* Marker roots (.pk-marker, .pk-dest, .pk-parked, .pk-muni, .pk-user) must not set position:
       MapLibre needs its own absolute, or each marker moves down by the height of those before it. */
    .pk-marker { display: flex; flex-direction: column; align-items: center; cursor: pointer; }
    /* Community = BLUE P (primary); freshness ring is secondary chrome. */
    .pk-spot-pin {
      position: relative;
      width: 34px; height: 34px; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      background: var(--community-accent); color: var(--community-glyph);
      border: 2.5px solid #ffffff;
      box-shadow: 0 4px 14px rgba(0,0,0,0.16);
    }
    /* The pins are 34px: a clear edge takes presses on 44px, the least a finger needs. */
    .pk-spot-pin::before, .pk-muni-pin::before { content: ''; position: absolute; inset: -5px; }
    .pk-spot-p {
      font: 700 15px/1 -apple-system, 'Inter', system-ui, sans-serif;
      letter-spacing: -0.02em;
      position: relative; z-index: 1;
    }
    .pk-spot-ring {
      position: absolute; inset: -5px; pointer-events: none;
    }
    .pk-warn {
      position: absolute; top: -4px; right: -4px; z-index: 2;
      font-size: 9px; line-height: 1;
      background: var(--pill-bg); border-radius: 999px;
      padding: 2px 3px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.18);
    }
    .pk-caret {
      width: 0; height: 0; margin-top: -1px;
      border-left: 5px solid transparent; border-right: 5px solid transparent;
      border-top: 6px solid var(--community-accent);
      filter: drop-shadow(0 2px 2px rgba(0,0,0,0.08));
    }
    .pk-pulse, .pk-pulse::before, .pk-pulse::after { position: absolute; border-radius: 999px; pointer-events: none; }
    .pk-pulse {
      top: 50%; left: 50%; width: 64px; height: 64px; margin: -38px 0 0 -32px;
      border: 1.5px solid var(--pulse); opacity: 0.5;
      animation: pk-pulse 2.2s ease-out infinite;
    }
    .pk-pulse::before { content: ''; inset: -14px; border: 1.5px solid var(--pulse); opacity: 0.32; }
    .pk-pulse::after { content: ''; inset: -30px; border: 1px solid var(--pulse); opacity: 0.18; }
    @keyframes pk-pulse {
      0% { transform: scale(0.85); opacity: 0.55; }
      70% { transform: scale(1.12); opacity: 0.18; }
      100% { transform: scale(1.2); opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) { .pk-pulse { animation: none; } }
    .pk-selected .pk-spot-pin {
      outline: 2px solid var(--pulse);
      transform: scale(1.1);
    }
    .pk-recommended .pk-spot-pin { box-shadow: 0 0 0 3px rgba(0, 128, 105, 0.45); }
    .pk-recommended-top .pk-spot-pin { box-shadow: 0 0 0 4px rgba(0, 128, 105, 0.7); }
    @media (prefers-reduced-motion: reduce) {
      .pk-selected .pk-spot-pin { transform: none; }
    }
    .pk-dest {
      display: flex; flex-direction: column; align-items: center;
      pointer-events: none;
    }
    .pk-dest-pin {
      width: 28px; height: 28px; border-radius: 6px; transform: rotate(45deg);
      background: #008069; border: 2px solid #ffffff;
      box-shadow: 0 2px 8px rgba(0,0,0,0.28);
    }
    .pk-dest-label {
      margin-top: 8px; transform: none;
      font: 600 11px/14px system-ui, sans-serif;
      color: var(--pill-text); background: var(--pill-bg);
      padding: 2px 6px; border-radius: 6px;
      max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      box-shadow: 0 1px 4px rgba(0,0,0,0.18);
    }
    .pk-parked {
      display: flex; flex-direction: column; align-items: center;
      pointer-events: none; z-index: 14;
    }
    .pk-parked-pin {
      width: 28px; height: 28px; border-radius: 50%;
      background: #0F766E; border: 3px solid #ffffff;
      box-shadow: 0 2px 10px rgba(15,118,110,0.45);
    }
    .pk-parked-label {
      margin-top: 6px;
      font: 600 11px/14px system-ui, sans-serif;
      color: var(--pill-text); background: var(--pill-bg);
      padding: 2px 6px; border-radius: 6px;
      max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      box-shadow: 0 1px 4px rgba(0,0,0,0.18);
    }
    .pk-muni-recommended .pk-muni-pin { box-shadow: 0 0 0 3px rgba(0, 128, 105, 0.45); }
    .pk-muni-recommended-top .pk-muni-pin { box-shadow: 0 0 0 4px rgba(0, 128, 105, 0.7); }

    .pk-user { width: 16px; height: 16px; border-radius: 50%; background: var(--user-dot);
      border: 3px solid #fff; box-shadow: 0 0 0 6px var(--user-halo), 0 2px 6px rgba(0,0,0,0.25); }
    /* Approximate location: an area without a centre dot, so it does not read as an exact place. */
    .pk-user.pk-user-approx { width: 72px; height: 72px; background: var(--user-halo);
      border: 2px dashed var(--user-dot); box-shadow: none; }

    /* Municipal = GREEN P (category); occupancy kind only adjusts secondary opacity. */
    .pk-muni {
      display: flex; flex-direction: column; align-items: center; cursor: pointer;
      --muni-accent: ${colors.municipal};
    }
    .pk-muni-pin {
      position: relative;
      width: 34px; height: 34px; border-radius: 10px;
      display: flex; align-items: center; justify-content: center;
      background: var(--muni-accent); color: var(--muni-glyph);
      border: 2.5px solid #ffffff;
      box-shadow: 0 4px 14px rgba(0,0,0,0.16);
    }
    .pk-muni-p {
      font: 700 15px/1 -apple-system, 'Inter', system-ui, sans-serif;
      letter-spacing: -0.02em;
    }
    .pk-muni-caret {
      width: 0; height: 0; margin-top: -1px;
      border-left: 5px solid transparent; border-right: 5px solid transparent;
      border-top: 6px solid var(--muni-accent);
      filter: drop-shadow(0 2px 2px rgba(0,0,0,0.08));
    }
    .pk-muni-kind-full { background: ${colors.expiring}; }
    .pk-muni-kind-full + .pk-muni-caret { border-top-color: ${colors.expiring}; }
    .pk-muni-kind-closed, .pk-muni-kind-out_of_service { background: ${colors.muted}; }
    .pk-muni-kind-closed + .pk-muni-caret, .pk-muni-kind-out_of_service + .pk-muni-caret {
      border-top-color: ${colors.muted};
    }
    .pk-muni-kind-closed .pk-muni-p, .pk-muni-kind-out_of_service .pk-muni-p {
      text-decoration: line-through; text-decoration-thickness: 2px;
    }
    .pk-muni-kind-stale_live { opacity: 0.88; }
    .pk-muni-kind-static, .pk-muni-kind-invalid { opacity: 0.72; }
    .pk-muni-selected .pk-muni-pin {
      outline: 2px solid var(--pulse);
      transform: scale(1.1);
    }
    .pk-muni-selected .pk-muni-pulse { display: block !important; }
    .pk-muni-pulse {
      display: none; position: absolute; top: 50%; left: 50%;
      width: 52px; height: 52px; margin: -32px 0 0 -26px;
      border-radius: 12px; border: 1.5px solid var(--pulse); opacity: 0.45;
      pointer-events: none;
      animation: pk-pulse 2.2s ease-out infinite;
    }
    @media (prefers-reduced-motion: reduce) {
      .pk-muni-pulse { animation: none; }
      .pk-muni-selected .pk-muni-pin { transform: none; }
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    (function () {
      var COLORS = ${colorsJson};
      var INTERACTIVE = ${interactive ? 'true' : 'false'};
      var DOCUMENT_ID = ${safeJsonForHtmlScript(options.documentId ?? '')};
      var LABELS = ${safeJsonForHtmlScript(labels ?? null)};
      function withDocument(message) {
        if (DOCUMENT_ID) message.doc = DOCUMENT_ID;
        return message;
      }
      var RING_R = 15;
      var RING_C = 2 * Math.PI * RING_R;

      document.documentElement.style.setProperty('--pill-bg', COLORS.pillBg);
      document.documentElement.style.setProperty('--pill-text', COLORS.pillText);
      document.documentElement.style.setProperty('--pulse', COLORS.primary);
      document.documentElement.style.setProperty('--user-dot', COLORS.userDot);
      document.documentElement.style.setProperty('--user-halo', COLORS.userHalo);
      document.documentElement.style.setProperty('--community-accent', COLORS.fresh);
      document.documentElement.style.setProperty('--community-glyph', COLORS.communityGlyph);
      document.documentElement.style.setProperty('--muni-glyph', COLORS.municipalGlyph);

      function post(payload) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      }

      function fail(code) { post({ type: 'error', code: code }); }
      if (!window.maplibregl) { fail('maplibre-failed-to-load'); return; }
      ${options.forceInitFailure ? "fail('map-init-failed'); return;" : ''}

      // MapLibre GL JS 6.4.1 requests webgl2 only (GPUInitializationError if absent).
      // Do not treat legacy WebGL1 as sufficient.
      function hasWebGl2() {
        try {
          var probe = document.createElement('canvas');
          return !!probe.getContext('webgl2');
        } catch (probeError) {
          return false;
        }
      }
      if (!hasWebGl2()) { fail('webgl-unavailable'); return; }

      var map;
      try {
        map = new maplibregl.Map({
          container: 'map',
          style: ${styleJson},
          center: [${camera.lng}, ${camera.lat}],
          zoom: ${camera.zoom},
          interactive: ${options.interactive !== false},
          attributionControl: { compact: true },
          locale: ${mapLocaleJson},
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
      } catch (initError) {
        fail('map-init-failed');
        return;
      }
      map.touchZoomRotate.disableRotation();

      var markers = {};   // id -> { marker, el, data }  (community spots)
      var muniMarkers = {}; // id -> { marker, el, data } (municipal facilities)
      var selectedId = null;
      var selectedMunicipalId = null;
      var recommendedCommunity = {}; // id -> true
      var recommendedMunicipal = {}; // id -> true
      var topCommunityId = null;
      var topMunicipalId = null;
      var destinationMarker = null;
      var parkedCarMarker = null;
      var userMarker = null;
      // Event data of silent camera commands: MapLibre hands it to the command's own moveend,
      // also when a later command stops it. A user's move carries an originalEvent instead.
      var SILENT = { parkioSilent: true };
      function eventData(message) { return message.silent ? SILENT : undefined; }

      // MapLibre turns a fly into a jump without the offset when the system asks for less motion.
      function prefersReducedMotion() {
        try {
          return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch (mediaError) {
          return false;
        }
      }

      // Puts a centred target in the middle of the part of the map the cards leave free.
      function cameraOffset(padding) {
        if (!padding) return [0, 0];
        var limit = (map.getContainer().clientHeight || 0) * 0.4;
        var dy = ((padding.top || 0) - (padding.bottom || 0)) / 2;
        return [0, Math.max(-limit, Math.min(limit, dy))];
      }

      function freshColor(fraction) {
        if (fraction > 0.66) return COLORS.fresh;
        if (fraction > 0.33) return COLORS.aging;
        return COLORS.expiring;
      }

      function markerHtml(data) {
        return (
          '<div class="pk-pulse" style="display:none"></div>' +
          '<div class="pk-spot-pin" aria-hidden="true">' +
            '<svg class="pk-spot-ring" width="44" height="44" viewBox="0 0 44 44">' +
              '<circle cx="22" cy="22" r="' + RING_R + '" fill="none" stroke="' + COLORS.track + '" stroke-width="2.5"></circle>' +
              '<circle class="pk-arc" cx="22" cy="22" r="' + RING_R + '" fill="none" stroke="' + COLORS.fresh + '" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="' + RING_C + ' ' + RING_C + '" transform="rotate(-90 22 22)"></circle>' +
            '</svg>' +
            '<span class="pk-spot-p">P</span>' +
            '<span class="pk-warn"' + (data.warning ? '' : ' style="display:none"') + '>⚠︎</span>' +
          '</div>' +
          '<div class="pk-caret"></div>'
        );
      }

      // Writes only a changed value: an unchanged marker must not make the map draw a frame.
      function setAttr(el, name, value) {
        if (el.getAttribute(name) !== value) el.setAttribute(name, value);
      }

      function setDisplay(el, value) {
        if (el.style.display !== value) el.style.display = value;
      }

      function updateMarkerEl(entry, now) {
        var data = entry.data;
        var el = entry.el;
        var arcEl = el.querySelector('.pk-arc');
        if (!arcEl) return;
        if (!data.live || !data.expiresAt) {
          setAttr(arcEl, 'stroke', COLORS.muted);
          setAttr(arcEl, 'stroke-dashoffset', String(RING_C * 0.25));
          return;
        }
        var created = Date.parse(data.createdAt);
        var expires = Date.parse(data.expiresAt);
        var remaining = expires - now;
        if (remaining <= 0) {
          setDisplay(el, 'none');
          return;
        }
        setDisplay(el, '');
        var fraction = Math.max(0, Math.min(1, remaining / Math.max(1, expires - created)));
        var color = freshColor(fraction);
        setAttr(arcEl, 'stroke', color);
        // Half-pixel steps: the ring moves visibly, without a redraw every second.
        setAttr(arcEl, 'stroke-dashoffset', String(Math.round(RING_C * (1 - fraction) * 2) / 2));
      }

      function hasRunningCountdown(now) {
        return Object.keys(markers).some(function (id) {
          var data = markers[id].data;
          return Boolean(data.live && data.expiresAt && Date.parse(data.expiresAt) > now);
        });
      }

      var countdownTimer = null;
      // How far the server's clock is from this phone's; comes with the spots.
      var clockOffsetMs = 0;

      function serverNow() {
        return Date.now() + clockOffsetMs;
      }

      function tickCountdowns() {
        var now = serverNow();
        if (!document.hidden) {
          Object.keys(markers).forEach(function (id) { updateMarkerEl(markers[id], now); });
        }
        syncCountdownTicker(now);
      }

      // The rings tick only while a live spot on the map is counting down: an idle map with
      // nothing to count down holds no timer and draws nothing.
      function syncCountdownTicker(now) {
        var running = hasRunningCountdown(now);
        if (running && countdownTimer === null) {
          countdownTimer = setInterval(tickCountdowns, 1000);
        } else if (!running && countdownTimer !== null) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
      }

      function setSpots(spots) {
        var seen = {};
        spots.forEach(function (data) {
          seen[data.id] = true;
          var entry = markers[data.id];
          if (!entry) {
            var el = document.createElement('div');
            el.className = 'pk-marker';
            el.innerHTML = markerHtml(data);
            if (typeof data.accessibilityLabel === 'string' && data.accessibilityLabel) {
              el.setAttribute('role', 'button');
              el.setAttribute('aria-label', data.accessibilityLabel);
            }
            if (INTERACTIVE) {
              el.addEventListener('click', function (event) {
                event.stopPropagation();
                post({ type: 'spotTap', id: data.id });
              });
            }
            var marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
              .setLngLat([data.lng, data.lat])
              .addTo(map);
            entry = markers[data.id] = { marker: marker, el: el, data: data };
          } else {
            entry.data = data;
            entry.marker.setLngLat([data.lng, data.lat]);
            var warn = entry.el.querySelector('.pk-warn');
            if (warn) setDisplay(warn, data.warning ? '' : 'none');
            if (typeof data.accessibilityLabel === 'string' && data.accessibilityLabel) {
              entry.el.setAttribute('aria-label', data.accessibilityLabel);
            }
          }
          updateMarkerEl(entry, serverNow());
        });
        Object.keys(markers).forEach(function (id) {
          if (!seen[id]) {
            markers[id].marker.remove();
            delete markers[id];
          }
        });
        applySelection();
        syncCountdownTicker(serverNow());
      }

      function applySelection() {
        Object.keys(markers).forEach(function (id) {
          var entry = markers[id];
          var isSelected = id === selectedId;
          var isRecommended = Boolean(recommendedCommunity[id]);
          var isTop = id === topCommunityId;
          entry.el.classList.toggle('pk-selected', isSelected);
          entry.el.classList.toggle('pk-recommended', isRecommended);
          entry.el.classList.toggle('pk-recommended-top', isTop);
          entry.el.querySelector('.pk-pulse').style.display = isSelected ? '' : 'none';
          entry.el.style.zIndex = isSelected ? '10' : isTop ? '8' : isRecommended ? '6' : '1';
        });
        Object.keys(muniMarkers).forEach(function (id) {
          var entry = muniMarkers[id];
          var isSelected = id === selectedMunicipalId;
          var isRecommended = Boolean(recommendedMunicipal[id]);
          var isTop = id === topMunicipalId;
          entry.el.classList.toggle('pk-muni-selected', isSelected);
          entry.el.classList.toggle('pk-muni-recommended', isRecommended);
          entry.el.classList.toggle('pk-muni-recommended-top', isTop);
          entry.el.style.zIndex = isSelected ? '11' : isTop ? '9' : isRecommended ? '7' : '2';
        });
      }

      function setDestinationMarker(marker) {
        if (destinationMarker) {
          destinationMarker.remove();
          destinationMarker = null;
        }
        if (!marker || typeof marker.lat !== 'number' || typeof marker.lng !== 'number') return;
        if (!isFinite(marker.lat) || !isFinite(marker.lng)) return;
        var el = document.createElement('div');
        el.className = 'pk-dest';
        var label = typeof marker.label === 'string' ? marker.label : '';
        el.setAttribute('role', 'img');
        if (label) el.setAttribute('aria-label', label);
        el.innerHTML =
          '<div class="pk-dest-pin" aria-hidden="true"></div>' +
          (label
            ? '<div class="pk-dest-label">' +
              String(label)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;') +
              '</div>'
            : '');
        // The middle of the 32px pin marks the place, not the middle of pin and label.
        destinationMarker = new maplibregl.Marker({ element: el, anchor: 'top', offset: [0, -16] })
          .setLngLat([marker.lng, marker.lat])
          .addTo(map);
      }

      function setParkedCarMarker(marker) {
        if (parkedCarMarker) {
          parkedCarMarker.remove();
          parkedCarMarker = null;
        }
        if (!marker || typeof marker.lat !== 'number' || typeof marker.lng !== 'number') return;
        if (!isFinite(marker.lat) || !isFinite(marker.lng)) return;
        var el = document.createElement('div');
        el.className = 'pk-parked';
        var label = typeof marker.label === 'string' ? marker.label : '';
        el.setAttribute('role', 'img');
        if (label) el.setAttribute('aria-label', label);
        el.innerHTML =
          '<div class="pk-parked-pin" aria-hidden="true"></div>' +
          (label
            ? '<div class="pk-parked-label">' +
              String(label)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;') +
              '</div>'
            : '');
        // The middle of the 34px pin, as above.
        parkedCarMarker = new maplibregl.Marker({ element: el, anchor: 'top', offset: [0, -17] })
          .setLngLat([marker.lng, marker.lat])
          .addTo(map);
      }

      function setRecommendedHighlights(payload) {
        recommendedCommunity = {};
        recommendedMunicipal = {};
        topCommunityId = null;
        topMunicipalId = null;
        if (payload) {
          (payload.communityIds || []).forEach(function (id) {
            if (typeof id === 'string') recommendedCommunity[id] = true;
          });
          (payload.municipalIds || []).forEach(function (id) {
            if (typeof id === 'string') recommendedMunicipal[id] = true;
          });
          if (typeof payload.topCommunityId === 'string') topCommunityId = payload.topCommunityId;
          if (typeof payload.topMunicipalId === 'string') topMunicipalId = payload.topMunicipalId;
        }
        applySelection();
      }

      function muniKindClass(kind) {
        var allowed = {
          live: 1, aging: 1, full: 1, full_aging: 1, closed: 1, out_of_service: 1, stale_live: 1, static: 1, invalid: 1
        };
        return allowed[kind] ? kind : 'static';
      }

      function muniMarkerHtml(kind) {
        return (
          '<div class="pk-muni-pulse"></div>' +
          '<div class="pk-muni-pin pk-muni-kind-' + muniKindClass(kind) + '" aria-hidden="true">' +
            '<span class="pk-muni-p">P</span>' +
          '</div>' +
          '<div class="pk-muni-caret"></div>'
        );
      }

      function setMunicipalFacilities(facilities) {
        var seen = {};
        (facilities || []).forEach(function (data) {
          if (!data || typeof data.id !== 'string') return;
          if (typeof data.lat !== 'number' || typeof data.lng !== 'number') return;
          if (!isFinite(data.lat) || !isFinite(data.lng)) return;
          seen[data.id] = true;
          var entry = muniMarkers[data.id];
          var kind = typeof data.occupancyKind === 'string' ? data.occupancyKind : 'static';
          if (!entry) {
            var el = document.createElement('div');
            el.className = 'pk-muni';
            el.innerHTML = muniMarkerHtml(kind);
            if (typeof data.accessibilityLabel === 'string' && data.accessibilityLabel) {
              el.setAttribute('role', 'button');
              el.setAttribute('aria-label', data.accessibilityLabel);
            }
            if (INTERACTIVE) {
              el.addEventListener('click', function (event) {
                event.stopPropagation();
                post({ type: 'municipalTap', id: data.id });
              });
            }
            var marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
              .setLngLat([data.lng, data.lat])
              .addTo(map);
            entry = muniMarkers[data.id] = { marker: marker, el: el, data: data };
          } else {
            entry.data = data;
            entry.marker.setLngLat([data.lng, data.lat]);
            var pin = entry.el.querySelector('.pk-muni-pin');
            if (pin) {
              pin.className = 'pk-muni-pin pk-muni-kind-' + muniKindClass(kind);
            }
            if (typeof data.accessibilityLabel === 'string' && data.accessibilityLabel) {
              entry.el.setAttribute('aria-label', data.accessibilityLabel);
            }
          }
        });
        Object.keys(muniMarkers).forEach(function (id) {
          if (!seen[id]) {
            muniMarkers[id].marker.remove();
            delete muniMarkers[id];
          }
        });
        applySelection();
      }

      function setUserLocation(loc, approximate) {
        if (!loc) {
          if (userMarker) { userMarker.remove(); userMarker = null; }
          return;
        }
        if (!userMarker) {
          var el = document.createElement('div');
          el.className = 'pk-user';
          userMarker = new maplibregl.Marker({ element: el }).setLngLat([loc.lng, loc.lat]).addTo(map);
        } else {
          userMarker.setLngLat([loc.lng, loc.lat]);
        }
        var dot = userMarker.getElement();
        dot.classList.toggle('pk-user-approx', Boolean(approximate));
        if (LABELS) {
          dot.setAttribute('role', 'img');
          dot.setAttribute('aria-label', approximate ? LABELS.approximateUserLocation : LABELS.userLocation);
        }
      }

      map.on('click', function () { post({ type: 'mapTap' }); });
      map.on('moveend', function (event) {
        if (!event.originalEvent && event.parkioSilent) return;
        var c = map.getCenter();
        post({
          type: 'moveEnd',
          lat: c.lat,
          lng: c.lng,
          zoom: map.getZoom(),
          byGesture: Boolean(event.originalEvent),
        });
      });
      ${
        options.emitMove
          ? `map.on('move', function () {
        var c = map.getCenter();
        post({ type: 'move', lat: c.lat, lng: c.lng });
      });`
          : ''
      }
      // Fires only once every tile in view has loaded; the bridge is usable from boot on.
      map.on('load', function () { post(withDocument({ type: 'ready' })); });
      map.on('error', function () { /* tile errors are non-fatal */ });

      window.__parkio_dispatch = function (json) {
        try {
          var message = typeof json === 'string' ? JSON.parse(json) : json;
          if (message.op === 'setSpots') {
            clockOffsetMs = Number(message.clockOffsetMs) || 0;
            setSpots(message.spots || []);
          }
          else if (message.op === 'setSelected') { selectedId = message.id || null; applySelection(); }
          else if (message.op === 'setMunicipalFacilities') setMunicipalFacilities(message.facilities || []);
          else if (message.op === 'setSelectedMunicipal') {
            selectedMunicipalId = message.id || null;
            applySelection();
          }
          else if (message.op === 'setDestinationMarker') setDestinationMarker(message.marker || null);
          else if (message.op === 'setParkedCarMarker') setParkedCarMarker(message.marker || null);
          else if (message.op === 'setRecommendedHighlights') setRecommendedHighlights(message.payload || null);
          else if (message.op === 'flyTo') {
            var flyOptions = {
              center: [message.lng, message.lat],
              zoom: message.zoom || map.getZoom(),
              offset: cameraOffset(message.padding),
            };
            if (prefersReducedMotion()) {
              flyOptions.duration = 0;
              map.easeTo(flyOptions, eventData(message));
            } else {
              flyOptions.duration = 650;
              map.flyTo(flyOptions, eventData(message));
            }
          }
          else if (message.op === 'jumpTo') {
            // jumpTo has no offset; an instant ease does the same move.
            map.easeTo({
              center: [message.lng, message.lat],
              zoom: message.zoom || map.getZoom(),
              offset: cameraOffset(message.padding),
              duration: 0,
            }, eventData(message));
          }
          else if (message.op === 'fitBounds') {
            var pad = message.padding || { top: 80, bottom: 80, left: 48, right: 48 };
            var bounds = new maplibregl.LngLatBounds(
              [message.west, message.south],
              [message.east, message.north]
            );
            map.fitBounds(bounds, {
              padding: pad,
              maxZoom: typeof message.maxZoom === 'number' ? message.maxZoom : 15,
              duration: 700,
            }, eventData(message));
          }
          else if (message.op === 'setUserLocation') setUserLocation(message.location, message.approximate);
        } catch (error) {
          fail('dispatch-failed');
        }
      };

      post(withDocument({ type: 'boot' }));
    })();
  </script>
</body>
</html>`;
}
