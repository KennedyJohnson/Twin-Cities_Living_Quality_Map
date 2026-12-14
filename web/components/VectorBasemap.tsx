'use client';

import { useEffect } from 'react';
import { useMap } from 'react-leaflet';
import L from 'leaflet';

// Basemap: OpenFreeMap vector tiles (free, no API key, OpenStreetMap-based), drawn by MapLibre GL - the same
// setup Gopher X Metro uses. Esri's tiles are left out because they need an ArcGIS account to be licensed.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const OFM_ATTRIBUTION =
  '<a href="https://openfreemap.org/">© OpenFreeMap</a> · ' +
  '<a href="https://openmaptiles.org/">© OpenMapTiles</a> · ' +
  '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>';
// Fallback for browsers without WebGL: plain image tiles, still OSM
const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
// The empty map shows while maplibre downloads, so it starts in the basemap's own gray instead of white
const LOADING_BACKGROUND = '#f2f1ee';

/** If this browser can draw the vector basemap */
function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * The map's basemap layer. MapLibre is ~1 MB, so it is imported only once the map is on screen: the districts,
 * markers and their interactions are React-Leaflet layers and don't wait for it.
 */
export default function VectorBasemap() {
  const map = useMap();

  useEffect(() => {
    let cancelled = false;
    let layer: L.Layer | null = null;
    map.getContainer().style.background = LOADING_BACKGROUND;

    const raster = () => {
      if (cancelled) return;
      layer = L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map);
    };

    if (!hasWebGL()) {
      raster();
    } else {
      import('@maplibre/maplibre-gl-leaflet')
        .then(() => {
          if (cancelled) return;
          // attributionControl here is the plugin's own option: it feeds this string to the Leaflet control
          const gl = L.maplibreGL({
            style: STYLE_URL,
            attributionControl: { customAttribution: OFM_ATTRIBUTION },
          });
          try {
            gl.addTo(map);
            layer = gl;
          } catch {
            // A half-added layer keeps throwing from the map's move events, so unhook it before falling back
            try { map.removeLayer(gl); } catch { /* already removed */ }
            for (const [type, fn] of Object.entries(gl.getEvents?.() ?? {})) {
              if (fn) map.off(type, fn, gl);
            }
            delete (map as unknown as { _layers: Record<string, L.Layer> })._layers[L.stamp(gl)];
            raster();
          }
        })
        .catch(raster);
    }

    return () => {
      cancelled = true;
      if (layer) {
        try { map.removeLayer(layer); } catch { /* map already gone */ }
      }
    };
  }, [map]);

  return null;
}
