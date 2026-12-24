'use client';

import { useEffect, useRef, useState } from 'react';
import { MapContainer, useMap } from 'react-leaflet';
import L from 'leaflet';
import { fetchJson, isFeatureCollection, isRecordArray } from '@/lib/dataFetch';
import { showMapDataNotice } from '@/lib/mapNotice';
import { percentileRank, getLetterGrade, gradeColor, LetterGrade } from '@/lib/letterGrade';
import { getNeighborhoodMap } from '@/lib/loadNeighborhoodData';
import { POINT_LAYER_COLORS, POINT_LAYER_LABELS, POINT_LAYER_ICONS, CANVAS_MARKER_THRESHOLD } from '@/lib/pointLayerColors';
import { resolveScore, ScoreMetricKey, MatchWeights } from '@/lib/scoreMetric';
import { ColorMetricKey, ColorMetricData, loadColorMetricData, rankValue } from '@/lib/colorMetric';
import { findDistrictForPoint, cityForDistrictId, resolveNeighborhoodForPoint } from '@/lib/geo';
import {
  computeRadiusNeighborhood,
  RadiusBaseline,
  TractAffordabilityRow,
  PointEntry,
  TrailEntry,
} from '@/lib/radiusScore';
import type { MatchRegion, MatchRegionBuilding } from '@/lib/matchRegions';

const MATCH_REGION_COLORS = ['#e31a1c', '#ff7f00', '#33a02c', '#1f78b4', '#6a3d9a'];

function makeRegionCenterIcon(rank: number, color: string, active: boolean): L.DivIcon {
  const size = active ? 34 : 26;
  return L.divIcon({
    className: 'match-region-center-icon',
    html: `<div style="background:${color};color:white;width:${size}px;height:${size}px;border-radius:50%;border:${active ? 3 : 2}px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${active ? 15 : 13}px;">${rank}</div>`,
    iconSize: [size, size],
  });
}

// Raw shape of web/public/data/apartment_buildings_{city}.json (see
// pipeline/build.py's build_apartment_buildings()) - only the fields this
// always-on map layer needs.
export interface ApartmentBuildingPoint {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lon: number;
  district_id: number;
}

// Same ray-casting approach as lib/geo.ts's pointInPolygon, extended to
// handle MultiPolygon geometries (some district boundaries are one) -
// used to filter Data Points/trails down to the selected shape.
function ringContains(ring: [number, number][], lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function geometryContains(geometry: any, lat: number, lon: number): boolean {
  if (!geometry) return false;
  if (geometry.type === 'Polygon') {
    return ringContains(geometry.coordinates[0], lon, lat);
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some((poly: [number, number][][]) => ringContains(poly[0], lon, lat));
  }
  return false;
}

function makeMarkerIcon(color: string, emoji: string): L.DivIcon {
  return L.divIcon({
    className: 'point-marker-icon',
    html: `<div style="background:${color};width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:1.5px solid white;box-shadow:0 1px 3px rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;"><span style="transform:rotate(45deg);font-size:12px;line-height:1;">${emoji}</span></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 22],
    popupAnchor: [0, -20],
  });
}

// Markers only bundle into a cluster bubble when a local area (a fixed-size
// pixel cell at the current zoom) actually has more than this many markers
// in it - otherwise every marker renders individually, even if several are
// close together. Recomputed on zoom change since pixel distance between
// two fixed points grows as you zoom in, naturally splitting clusters apart.
const CLUSTER_MIN_COUNT = 50;
const CLUSTER_CELL_PX = 60;

// Layers with more points than CANVAS_MARKER_THRESHOLD render as canvas
// circle markers instead of DOM divIcon markers. A divIcon is a real DOM node
// that the browser has to paint/composite on every pan frame; at a few
// hundred that's invisible, but a high-volume layer (thousands of crime
// points, transit stops, etc.) makes dragging the map visibly stutter.
// Canvas markers are pixels on one shared <canvas> element, so panning stays
// cheap regardless of count.

function makeClusterIcon(count: number): L.DivIcon {
  const size = count > 200 ? 46 : count > 100 ? 40 : 34;
  return L.divIcon({
    className: 'point-cluster-icon',
    html: `<div style="background:#555;color:white;width:${size}px;height:${size}px;border-radius:50%;border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:12px;">${count}</div>`,
    iconSize: [size, size],
  });
}

type PointMarker = L.Marker | L.CircleMarker;

// Toggling display via the marker's existing DOM element is far cheaper than
// removing/re-adding the marker to its layer group: Leaflet rebuilds the icon
// element from scratch (_initIcon) on every add, which is what caused the lag
// when selecting through a high-volume layer. getElement() is undefined until
// the marker's group has actually been added to the map, in which case there
// is nothing to hide yet. Canvas circle markers have no DOM element per
// marker to toggle - visibility for those is handled by add/remove instead
// (see renderAllLabels), which is cheap for canvas layers since there's no
// icon to rebuild.
function setMarkerVisible(marker: PointMarker, visible: boolean) {
  if (!(marker instanceof L.Marker)) return;
  const el = marker.getElement();
  if (el) el.style.display = visible ? '' : 'none';
}

function computeClusters(
  map: L.Map,
  entries: { marker: PointMarker; districtId: number | null }[]
): {
  individual: Set<PointMarker>;
  clusters: { avgLat: number; avgLng: number; count: number; bounds: L.LatLngBounds }[];
} {
  const zoom = map.getZoom();
  const cells = new Map<string, { marker: PointMarker; districtId: number | null }[]>();
  for (const entry of entries) {
    const pt = map.project(entry.marker.getLatLng(), zoom);
    const key = `${Math.floor(pt.x / CLUSTER_CELL_PX)}:${Math.floor(pt.y / CLUSTER_CELL_PX)}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = [];
      cells.set(key, cell);
    }
    cell.push(entry);
  }

  const individual = new Set<PointMarker>();
  const clusters: { avgLat: number; avgLng: number; count: number; bounds: L.LatLngBounds }[] = [];
  for (const group of cells.values()) {
    if (group.length > CLUSTER_MIN_COUNT) {
      const latlngs = group.map((g) => g.marker.getLatLng());
      const avgLat = latlngs.reduce((s, l) => s + l.lat, 0) / latlngs.length;
      const avgLng = latlngs.reduce((s, l) => s + l.lng, 0) / latlngs.length;
      clusters.push({ avgLat, avgLng, count: group.length, bounds: L.latLngBounds(latlngs) });
    } else {
      for (const entry of group) individual.add(entry.marker);
    }
  }
  return { individual, clusters };
}
import type { Neighborhood } from '@/types/neighborhood';
import { supabase, HOUSES_MIN_ZOOM, fetchHousesInBbox } from '@/lib/supabase';
import 'leaflet/dist/leaflet.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import VectorBasemap from '@/components/VectorBasemap';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const POINT_LAYER_FILES: { key: string; url: string }[] = [
  { key: 'points_stpaul', url: '/data/points_stpaul.json' },
  { key: 'points_mpls', url: '/data/points_mpls.json' },
  // Points that fell outside every district polygon in both cities (a
  // boundary sliver, a neighboring suburb) - still real and still within
  // reach of a 1-mile radius search near a city edge, so they're rendered
  // and counted too, just with no district assignment.
  { key: 'points_unassigned', url: '/data/points_unassigned.json' },
  { key: 'lines_trails', url: '/data/lines_trails.json' },
];


interface NeighborhoodMapProps {
  onDistrictSelect: (district: Neighborhood | null) => void;
  selectedDistrict: Neighborhood | null;
  // The second district picked while comparing (NeighborhoodSidebar's
  // Compare flow) - outlined on the map alongside selectedDistrict so both
  // sides of the comparison are visible, not just the first pick.
  compareDistrict?: Neighborhood | null;
  // True while the user is picking the second district to compare - the map
  // zooms back out so the other districts are on screen to click.
  compareArmed?: boolean;
  flyToLocation?: { lat: number; lon: number } | null;
  searchMarker?: { lat: number; lon: number; label: string; address?: string } | null;
  onClearSearchMarker?: () => void;
  onMapClick?: (lat: number, lon: number) => void;
  scoreMetric?: ScoreMetricKey;
  // When set (and no Find Your Match weighting is active), districts are
  // colored by this raw Census metric instead of scoreMetric.
  colorMetric?: ColorMetricKey | null;
  onPlaceScoreComputed?: (neighborhood: Neighborhood) => void;
  hiddenSources?: Set<string>;
  // True while the Data Points overlay files are downloading and building, so a
  // layer just switched on doesn't look dead until its markers appear.
  onOverlaysLoadingChange?: (loading: boolean) => void;
  matchWeights?: MatchWeights | null;
  excludedDistrictIds?: Set<number> | null;
  matchRegions?: MatchRegion[] | null;
  activeRegionId?: string | null;
  onSelectRegion?: (region: MatchRegion) => void;
  // Apartment-building dots are an always-available map layer (toggled from
  // the legend like any other Data Points source), independent of whether
  // "Find Your Match" is open - see NeighborhoodMap's apartment-layer effect.
  apartmentBuildingsVisible?: boolean;
  onSelectApartmentBuilding?: (building: ApartmentBuildingPoint) => void;
  // Houses layer (~100K OSM houses in Supabase PostGIS), fetched per
  // viewport and only at HOUSES_MIN_ZOOM+ - see the houses-layer effect.
  housesVisible?: boolean;
  // Set while the user hovers a letter grade in the legend's scale strip -
  // districts matching that grade get emphasized and all others dimmed.
  highlightedGrade?: LetterGrade | null;
  // Incremented by the page whenever a new explicit selection starts, so a
  // still-pending bare-map click lookup doesn't overwrite that selection.
  selectionVersionRef?: { current: number };
}

// The overlay files are split by city, not by source, so one visible source is
// enough to need the whole set.
const anyPointLayerVisible = (hidden?: Set<string>) =>
  Object.keys(POINT_LAYER_LABELS).some((source) => !(hidden?.has(source) ?? false));

const MISSING_METRIC_COLOR = '#c8c8c8';

// Score used for coloring/ranking a district: the raw Census metric
// when one is selected (and no Find Your Match weighting is active), else the
// normal score. null = no data for that district under the raw metric.
function coloringScore(
  n: Neighborhood,
  kind: 'district',
  scoreMetric: ScoreMetricKey,
  matchWeights: MatchWeights | null,
  colorMetric: ColorMetricKey | null,
  metricData: ColorMetricData | null
): number | null {
  if (colorMetric && !matchWeights) return rankValue(metricData, kind, n.district_id, colorMetric);
  return resolveScore(n, scoreMetric, matchWeights);
}

function makeSearchMarkerIcon(): L.DivIcon {
  return L.divIcon({
    className: 'search-marker-icon',
    html: `<div style="background:#e31a1c;width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2px solid white;box-shadow:0 2px 5px rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;"><span style="transform:rotate(45deg);font-size:14px;line-height:1;">📍</span></div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 26],
    popupAnchor: [0, -24],
  });
}

function MapContent({
  onDistrictSelect,
  selectedDistrict,
  compareDistrict = null,
  compareArmed = false,
  flyToLocation,
  searchMarker,
  onClearSearchMarker,
  onMapClick,
  scoreMetric = 'health_score',
  colorMetric = null,
  onPlaceScoreComputed,
  hiddenSources,
  onOverlaysLoadingChange,
  matchWeights = null,
  excludedDistrictIds = null,
  matchRegions = null,
  activeRegionId = null,
  onSelectRegion,
  apartmentBuildingsVisible = false,
  onSelectApartmentBuilding,
  housesVisible = false,
  highlightedGrade = null,
  selectionVersionRef,
}: NeighborhoodMapProps) {
  const map = useMap();
  const radiusBaselineRef = useRef<Record<'stpaul' | 'mpls', RadiusBaseline | null>>({ stpaul: null, mpls: null });
  const tractsAffordabilityRef = useRef<Record<'stpaul' | 'mpls', TractAffordabilityRow[]>>({ stpaul: [], mpls: [] });
  // Radius scoring needs every point/trail, independent of which map layers are switched on.
  const radiusPointsRef = useRef<{ source: string; latlng: L.LatLng }[]>([]);
  const radiusTrailsRef = useRef<{ source: string; latlngs: L.LatLng[] }[]>([]);
  const overlaysReadyRef = useRef(false);
  const [radiusDataVersion, setRadiusDataVersion] = useState(0);
  const onPlaceScoreComputedRef = useRef(onPlaceScoreComputed);
  onPlaceScoreComputedRef.current = onPlaceScoreComputed;
  // District layers (St. Paul + Minneapolis, pooled together - see
  // health_score.py's compute_health_scores_combined), colored against one
  // shared min/max.
  const layerPoolsRef = useRef<
    { kind: 'district'; entries: { layer: L.GeoJSON; neighborhoodMap: Map<number, Neighborhood> }[] }[]
  >([]);
  const outlineLayersRef = useRef<L.Layer[]>([]);
  const searchMarkerRef = useRef<L.Marker | null>(null);
  const searchRadiusCircleRef = useRef<L.Circle | null>(null);
  const regionCircleLayerRef = useRef<L.LayerGroup | null>(null);
  const onSelectRegionRef = useRef(onSelectRegion);
  onSelectRegionRef.current = onSelectRegion;
  const apartmentBuildingsDataRef = useRef<ApartmentBuildingPoint[] | null>(null);
  const apartmentLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const onSelectApartmentBuildingRef = useRef(onSelectApartmentBuilding);
  onSelectApartmentBuildingRef.current = onSelectApartmentBuilding;
  // All markers per label, keyed by point-layer label (e.g. "Transit
  // Stops"). Never added to the map directly - renderLabel() decides, per
  // zoom level and current filter, which subset gets grouped into cluster
  // bubbles vs. shown individually, and populates labelGroupsRef[label].
  const labelEntriesRef = useRef<Record<string, { marker: PointMarker; districtId: number | null; source: string }[]>>({});
  const labelGroupsRef = useRef<Record<string, L.LayerGroup>>({});
  // Synthetic cluster-bubble markers currently added per label, so
  // renderAllLabels() can remove just these (cheap) instead of clearing and
  // rebuilding the whole group's markers on every filter change.
  const clusterMarkersRef = useRef<Record<string, L.Marker[]>>({});
  // Canvas circle markers currently added to the map per label (individual,
  // non-clustered). Canvas markers have no display style to toggle, so
  // visibility is tracked here and applied via incremental add/remove -
  // cheap for canvas layers since there's no DOM icon to rebuild.
  const canvasMarkersShownRef = useRef<Record<string, Set<L.CircleMarker>>>({});
  // Shared by both point markers AND district polygons (see below) -
  // boundary polygons render as canvas rather than SVG so Leaflet isn't
  // rebuilding the entire SVG <path> DOM (every vertex) on every zoomend,
  // the main cause of visible stutter right as a zoom settles with these
  // vertex-dense, Census-quality boundaries. A canvas renderer instead just
  // repaints pixels, far cheaper at this vertex count.
  //
  // Polygons used to get their own separate L.Canvas() in the default
  // 'overlayPane'. Two independent canvas renderers each paint one full-map
  // <canvas> element into their own pane, and whichever pane sits higher
  // ('markerPane', where every point-marker layer lives) physically
  // occludes the other for native click hit-testing across the ENTIRE map,
  // not just where something is actually drawn - so as soon as any Data
  // Points layer had a marker on screen, its 'markerPane' canvas silently
  // ate every click meant for a district polygon underneath, anywhere
  // on the map. Same class of bug already hit once with region circles vs.
  // this canvas (see 'regionPane' below) and with two independent marker
  // canvases racing each other (see the apartment-buildings effect) - the
  // fix is the same: one shared renderer/pane so Leaflet's own per-shape
  // hit-testing decides what was clicked instead of DOM stacking order.
  const canvasRendererRef = useRef<L.Canvas | null>(null);
  const polygonCanvasRendererRef = canvasRendererRef;
  // Trail/path segments: kept separately from point markers since they're
  // polylines (no single lat/lon) and never carry a district_id, so they're
  // filtered purely by "does any vertex fall within the search radius".
  const trailEntriesRef = useRef<{ layer: L.Layer; latlngs: L.LatLng[]; source: string }[]>([]);
  const trailGroupRef = useRef<L.LayerGroup | null>(null);
  const selectedDistrictRef = useRef<Neighborhood | null>(selectedDistrict);
  const compareArmedRef = useRef(compareArmed);
  compareArmedRef.current = compareArmed;
  const compareDistrictRef = useRef<Neighborhood | null>(compareDistrict);
  const searchMarkerPropRef = useRef<{ lat: number; lon: number; label: string; address?: string } | null | undefined>(searchMarker);
  const hiddenSourcesRef = useRef<Set<string>>(hiddenSources ?? new Set());
  // The overlay files load on demand (first time a layer is switched on), so the
  // loader is kept in a ref for the hiddenSources effect to call.
  const loadOverlaysRef = useRef<null | (() => Promise<void>)>(null);
  const overlaysStartedRef = useRef(false);
  // Parsed overlay features waiting for their layer to be switched on, and the builder that turns
  // them into map layers (see buildOverlays in the map effect).
  const pendingSourcesRef = useRef<Map<string, any[]>>(new Map());
  const buildPendingRef = useRef<null | (() => Promise<void>)>(null);
  const onOverlaysLoadingChangeRef = useRef(onOverlaysLoadingChange);
  onOverlaysLoadingChangeRef.current = onOverlaysLoadingChange;
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  // Bare-map clicks resolve their district asynchronously; any selection made
  // in the meantime invalidates that lookup instead of overwriting it.
  const mapClickRequestRef = useRef(0);
  // Held in a ref (like every other callback prop here) so the big map-loading
  // effect below does NOT depend on this prop's identity. page.tsx defines
  // handleDistrictSelect/handleMapClick inline, so they get a new identity on
  // every render of the page; with them in the dep array, any page state
  // change (selecting a district, a sidebar update, a hover) tore down and
  // re-ran the whole loadMap effect, which ends with
  // map.fitBounds(TWIN_CITIES_BOUNDS) - visibly snapping the user back to the
  // initial zoomed-out extent mid-interaction.
  const onDistrictSelectRef = useRef(onDistrictSelect);
  onDistrictSelectRef.current = onDistrictSelect;
  const didFitInitialViewRef = useRef(false);
  const onClearSearchMarkerRef = useRef(onClearSearchMarker);
  onClearSearchMarkerRef.current = onClearSearchMarker;
  const neighborhoodMapsRef = useRef<Map<number, Neighborhood>[]>([]);
  const [colorMetricData, setColorMetricData] = useState<ColorMetricData | null>(null);
  useEffect(() => {
    if (colorMetric && !colorMetricData) loadColorMetricData().then(setColorMetricData);
  }, [colorMetric, colorMetricData]);
  const scoreMetricRef = useRef<ScoreMetricKey>(scoreMetric);
  const matchWeightsRef = useRef<MatchWeights | null>(matchWeights);
  const excludedDistrictIdsRef = useRef<Set<number> | null>(excludedDistrictIds);
  const districtBoundsRef = useRef<Record<number, L.LatLngBounds>>({});
  // Raw GeoJSON geometry per district id, so Data Points (crime, trails,
  // etc.) can be filtered down to exactly the selected boundary's shape
  // (see geometryContains below).
  const boundaryGeometryRef = useRef<Record<number, any>>({});
  const [isLoading, setIsLoading] = useState(true);

  // Leaflet only re-measures its container on window resize. This map's width
  // also changes without one - the draggable sidebar handle in page.tsx, and
  // any post-paint layout settling (fonts/scrollbar) right after mount - which
  // leaves Leaflet with a stale size and renders tiles/markers at the wrong
  // offset until the next interaction. Re-measure on mount and on any container
  // size change.
  useEffect(() => {
    const container = map.getContainer();
    map.invalidateSize({ animate: false });
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(container);
    return () => ro.disconnect();
  }, [map]);

  const isEntryVisible = (entry:{ marker: PointMarker; districtId: number | null; source: string }) => {
    if (hiddenSourcesRef.current.has(entry.source)) return false;
    const sm = searchMarkerPropRef.current;
    if (sm) {
      const searchLatLng = L.latLng(sm.lat, sm.lon);
      return entry.marker.getLatLng().distanceTo(searchLatLng) <= 1609.34; // 1 mile
    }
    // A district selection narrows Data Points down to just that shape,
    // falling back to the cheap district_id match if the boundary geometry
    // isn't loaded yet.
    const selected = selectedDistrictRef.current;
    if (selected && !selected.is_radius) {
      const geometry = boundaryGeometryRef.current[selected.district_id];
      if (geometry) {
        const ll = entry.marker.getLatLng();
        return geometryContains(geometry, ll.lat, ll.lng);
      }
      return entry.districtId === selected.district_id;
    }
    return true;
  };

  const renderAllLabels = () => {
    for (const label of Object.keys(labelEntriesRef.current)) {
      const group = labelGroupsRef.current[label];
      if (!group) continue;
      const allEntries = labelEntriesRef.current[label];
      const visible = allEntries.filter(isEntryVisible);
      const { individual, clusters } = computeClusters(map, visible);

      const currentCanvasShown = canvasMarkersShownRef.current[label] || new Set<L.CircleMarker>();
      const nextCanvasShown = new Set<L.CircleMarker>();
      for (const entry of allEntries) {
        const show = individual.has(entry.marker);
        if (entry.marker instanceof L.Marker) {
          setMarkerVisible(entry.marker, show);
        } else if (show) {
          nextCanvasShown.add(entry.marker);
          if (!currentCanvasShown.has(entry.marker)) group.addLayer(entry.marker);
        }
      }
      for (const cm of currentCanvasShown) {
        if (!nextCanvasShown.has(cm)) group.removeLayer(cm);
      }
      canvasMarkersShownRef.current[label] = nextCanvasShown;

      const oldClusterMarkers = clusterMarkersRef.current[label] || [];
      for (const clusterMarker of oldClusterMarkers) group.removeLayer(clusterMarker);

      const newClusterMarkers: L.Marker[] = [];
      for (const cluster of clusters) {
        const clusterMarker = L.marker([cluster.avgLat, cluster.avgLng], {
          icon: makeClusterIcon(cluster.count),
        });
        clusterMarker.on('click', () => {
          mapClickRequestRef.current += 1;
          map.fitBounds(cluster.bounds.pad(0.3));
        });
        group.addLayer(clusterMarker);
        newClusterMarkers.push(clusterMarker);
      }
      clusterMarkersRef.current[label] = newClusterMarkers;
    }
  };

  // Trails are radius-filtered when a place is selected (search or map
  // click), or boundary-filtered (any point of the trail within the shape)
  // when a district is selected; otherwise every trail is shown
  // (subject to hiddenSources).
  const renderTrails = () => {
    const group = trailGroupRef.current;
    if (!group) return;
    group.clearLayers();
    const sm = searchMarkerPropRef.current;
    const selected = selectedDistrictRef.current;
    const selectedGeometry =
      selected && !selected.is_radius
        ? boundaryGeometryRef.current[selected.district_id]
        : null;
    for (const entry of trailEntriesRef.current) {
      if (hiddenSourcesRef.current.has(entry.source)) continue;
      if (sm) {
        const searchLatLng = L.latLng(sm.lat, sm.lon);
        const withinRadius = entry.latlngs.some((ll) => ll.distanceTo(searchLatLng) <= 1609.34);
        if (!withinRadius) continue;
      } else if (selectedGeometry) {
        const withinBoundary = entry.latlngs.some((ll) => geometryContains(selectedGeometry, ll.lat, ll.lng));
        if (!withinBoundary) continue;
      }
      group.addLayer(entry.layer);
    }
  };

  useEffect(() => {
    selectedDistrictRef.current = selectedDistrict;
    renderAllLabels();
    renderTrails();
    if (selectedDistrict) {
      const bounds = districtBoundsRef.current[selectedDistrict.district_id];
      if (bounds) {
        map.flyToBounds(bounds, { padding: [80, 80] });
      }
    }
  }, [selectedDistrict]);

  useEffect(() => {
    if (!compareArmed) return;
    // Keep the districts clear of the left-hand control panels on desktop
    const left = map.getContainer().clientWidth > 768 ? 340 : 10;
    map.flyToBounds(TWIN_CITIES_BOUNDS, { paddingTopLeft: [left, 10], paddingBottomRight: [10, 10] });
  }, [compareArmed]);

  useEffect(() => {
    searchMarkerPropRef.current = searchMarker;
    renderAllLabels();
    renderTrails();
  }, [searchMarker]);

  useEffect(() => {
    const invalidatePendingMapClick = () => {
      mapClickRequestRef.current += 1;
    };
    map.on('popupopen', invalidatePendingMapClick);
    return () => {
      map.off('popupopen', invalidatePendingMapClick);
    };
  }, [map]);

  useEffect(() => {
    scoreMetricRef.current = scoreMetric;
  }, [scoreMetric]);

  useEffect(() => {
    matchWeightsRef.current = matchWeights;
  }, [matchWeights]);

  useEffect(() => {
    excludedDistrictIdsRef.current = excludedDistrictIds;
  }, [excludedDistrictIds]);

  useEffect(() => {
    hiddenSourcesRef.current = hiddenSources ?? new Set();
    renderAllLabels();
    renderTrails();
    // Turning a point/line layer on is what triggers its first download (see loadOverlays).
    if (anyPointLayerVisible(hiddenSources) && !overlaysStartedRef.current) {
      loadOverlaysRef.current?.().catch((err) => console.error('Failed to load map overlays:', err));
    } else if (buildPendingRef.current) {
      // The data is already in hand; this builds the layers of the source that was just switched on.
      buildPendingRef.current().catch((err) => console.error('Failed to build map overlays:', err));
    }
  }, [hiddenSources]);


  useEffect(() => {
    // Deferred a frame so this (re-clustering every point layer, an O(total
    // markers) pass) doesn't compete with the browser's own paint of the
    // just-settled zoom frame - running it synchronously in the zoomend
    // handler was blocking that paint and read as part of the zoom stutter.
    const onZoomEnd = () => requestAnimationFrame(() => renderAllLabels());
    map.on('zoomend', onZoomEnd);
    return () => {
      map.off('zoomend', onZoomEnd);
    };
  }, [map]);

  // Clicking anywhere on the map (including on a district polygon, or a
  // building/point within it) drops a search-style pin at that spot - same
  // marker, 1-mile radius, and nearby-groceries behavior as an address
  // search - so a click stands in for "search this place".
  //
  // District-mode selection is normally handled by each polygon's own
  // layer.on('click', ...) below. But a high-volume point layer renders as
  // canvas markers in 'markerPane' (above the polygons) so those markers stay
  // clickable - and since a canvas element is one solid rectangle covering
  // the whole view, it becomes the actual native click target everywhere,
  // not just where a marker is drawn. When it doesn't hit a marker, Leaflet
  // falls back to firing the map's own click event rather than the polygon
  // underneath. So district selection also needs this map-level fallback,
  // using the same point-in-polygon lookup 'place' mode already relies on.
  // One click rule instead of a District/Place mode toggle: clicking a
  // district selects it; clicking inside the district that's already
  // selected (or anywhere while a place pin is down) scores that exact spot.
  // While picking a district to compare, clicks always pick districts.
  const handleDistrictClick = (lat: number, lng: number, neighborhood: Neighborhood) => {
    mapClickRequestRef.current += 1;
    const selected = selectedDistrictRef.current;
    const placeActive = !!searchMarkerPropRef.current;
    const insideSelected = !!selected && !selected.is_radius && selected.district_id === neighborhood.district_id;
    if (!compareArmedRef.current && (placeActive || insideSelected)) {
      onMapClickRef.current?.(lat, lng);
      return;
    }
    onDistrictSelectRef.current(neighborhood);
  };
  const handleDistrictClickRef = useRef(handleDistrictClick);
  handleDistrictClickRef.current = handleDistrictClick;

  useEffect(() => {
    const onClick = (e: L.LeafletMouseEvent) => {
      // A click that landed on the existing search pin means "deselect" - the
      // marker's own handler does that. Never treat it as a request to drop a
      // new pin, even if the event still reaches the map.
      const target = e.originalEvent?.target as Node | null;
      const markerEl = searchMarkerRef.current?.getElement();
      if (target && markerEl && markerEl.contains(target)) return;
      const requestId = ++mapClickRequestRef.current;
      const selectionAtClick = selectionVersionRef?.current ?? 0;
      resolveNeighborhoodForPoint(e.latlng.lat, e.latlng.lng).then((neighborhood) => {
        if (mapClickRequestRef.current !== requestId) return;
        if (selectionVersionRef && selectionVersionRef.current !== selectionAtClick) return;
        if (neighborhood) handleDistrictClickRef.current(e.latlng.lat, e.latlng.lng, neighborhood);
      });
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [map]);

  // District name labels are permanent tooltips. At the map's fully-zoomed-
  // out view (minZoom, 11) all 28 districts' labels - several multi-word -
  // are visible at once, so they're shrunk down there instead of hidden,
  // then step up in size at the next two zoom levels (12, 13) before
  // reaching full size once zoomed in enough that labels have their own room.
  useEffect(() => {
    const updateLabelVisibility = () => {
      const zoom = map.getZoom();
      const container = map.getContainer();
      container.classList.toggle('zoom-labels-1', zoom <= 11);
      container.classList.toggle('zoom-labels-2', zoom === 12);
      container.classList.toggle('zoom-labels-3', zoom === 13);
    };
    updateLabelVisibility();
    map.on('zoomend', updateLabelVisibility);
    return () => {
      map.off('zoomend', updateLabelVisibility);
    };
  }, [map]);

  // Zoom control defaults to top-left, which the address search box and
  // score selector already occupy - move it to top-right instead, where it
  // stacks neatly above the data-layer toggle control.
  useEffect(() => {
    const zoomControl = L.control.zoom({ position: 'topright' });
    zoomControl.addTo(map);
    return () => {
      map.removeControl(zoomControl);
    };
  }, [map]);

  useEffect(() => {
    let cancelled = false;
    const layersToClean: L.Layer[] = [];
    layerPoolsRef.current = [];
    outlineLayersRef.current = [];

    if (!polygonCanvasRendererRef.current) {
      polygonCanvasRendererRef.current = L.canvas({ padding: 0.5, pane: 'markerPane' });
    }

    const buildDistrictLayer = (
      geojson: any,
      neighborhoodMap: Map<number, Neighborhood>,
      allScores: number[]
    ) =>
      L.geoJSON(geojson, {
        style: (feature) => {
          const districtId = (feature?.id || feature?.properties?.district_id) as number;
          const neighborhood = neighborhoodMap.get(districtId);
          const score = neighborhood
            ? resolveScore(neighborhood, scoreMetricRef.current, matchWeightsRef.current)
            : 50;
          const isOverBudget = excludedDistrictIdsRef.current?.has(districtId) ?? false;
          // Colored by the same discrete letter-grade band as the badges
          // (not a continuous gradient) - a continuous scale bunches A and B
          // districts into near-identical dark shades since both sit at the
          // high end of the percentile range. Discrete bands guarantee same
          // grade = same color, different grade = visibly different color.
          const percentile = percentileRank(score, allScores);
          const color = isOverBudget ? '#d0d0d0' : gradeColor(getLetterGrade(percentile));

          const isSelected = selectedDistrict?.district_id === districtId;
          const isCompare = compareDistrict?.district_id === districtId;
          return {
            renderer: polygonCanvasRendererRef.current!,
            fillColor: color,
            fillOpacity: isOverBudget ? 0.25 : 0.7,
            color: isSelected || isCompare ? '#e8963a' : '#fffdf7',
            weight: isSelected || isCompare ? 4 : 1.5,
            opacity: isSelected || isCompare ? 1 : 0.9,
            // Path layers bubble clicks to the map by default. Without this,
            // every polygon click also fired the map's own click event -
            // which now also runs the district-select fallback below - and
            // since that fallback's point-in-polygon lookup is async, it
            // resolved just after the polygon's own handler had selected the
            // district, immediately toggling it back off.
            bubblingMouseEvents: false,
          };
        },
        onEachFeature: (feature, layer) => {
          const districtId = (feature?.id || feature?.properties?.district_id) as number;
          const neighborhood = neighborhoodMap.get(districtId);

          if (neighborhood) {
            districtBoundsRef.current[districtId] = (layer as L.Polygon).getBounds();
            boundaryGeometryRef.current[districtId] = feature?.geometry;

            layer.bindTooltip(escapeHtml(neighborhood.district_name), {
              permanent: true,
              direction: 'center',
              className: 'district-name-label',
              interactive: false,
            });

            layer.on('click', (e: L.LeafletMouseEvent) => {
              handleDistrictClickRef.current(e.latlng.lat, e.latlng.lng, neighborhood);
            });

            layer.on('mouseover', () => {
              if (selectedDistrictRef.current?.district_id === districtId) return;
              if (compareDistrictRef.current?.district_id === districtId) return;
              (layer as L.Path).setStyle({ color: '#1c2a2f', weight: 2.5, opacity: 1 });
            });

            layer.on('mouseout', () => {
              const isSelected = selectedDistrictRef.current?.district_id === districtId;
              const isCompare = compareDistrictRef.current?.district_id === districtId;
              (layer as L.Path).setStyle({
                color: isSelected || isCompare ? '#e8963a' : '#fffdf7',
                weight: isSelected || isCompare ? 4 : 1.5,
                opacity: isSelected || isCompare ? 1 : 0.9,
              });
            });
          }
        },
      });

    const loadMap = async () => {
      try {
        const [stpaulNeighborhoodMap, mplsNeighborhoodMap] = await Promise.all([
          getNeighborhoodMap('stpaul').catch(() => new Map<number, Neighborhood>()),
          getNeighborhoodMap('mpls').catch(() => new Map<number, Neighborhood>()),
        ]);
        if (!stpaulNeighborhoodMap.size) {
          // Boundaries still draw; the sidebar just has no scores to open
          showMapDataNotice(map, 'District scores unavailable — map shapes only. Reload to try again.');
        }
        neighborhoodMapsRef.current = [stpaulNeighborhoodMap, mplsNeighborhoodMap];
        const allNeighborhoods = [
          ...Array.from(stpaulNeighborhoodMap.values()),
          ...Array.from(mplsNeighborhoodMap.values()),
        ];
        const allScores = allNeighborhoods.map((n) => resolveScore(n, scoreMetricRef.current, matchWeightsRef.current));

        const stpaulGeojson = await fetchJson<any>('/data/boundaries.geojson', isFeatureCollection, { timeoutMs: 20_000 });
        if (!stpaulGeojson) {
          // Without the shape file there are no districts to draw: say so instead of an empty map
          showMapDataNotice(map, 'District boundaries unavailable — reload to try again.');
          setIsLoading(false);
          return;
        }
        if (cancelled) return;
        const districtPoolEntries: { layer: L.GeoJSON; neighborhoodMap: Map<number, Neighborhood> }[] = [];
        const stpaulLayer = buildDistrictLayer(stpaulGeojson, stpaulNeighborhoodMap, allScores);
        districtPoolEntries.push({ layer: stpaulLayer, neighborhoodMap: stpaulNeighborhoodMap });
        layersToClean.push(stpaulLayer);

        // Minneapolis district boundaries - colored/clickable like St. Paul
        // when neighborhoods_mpls.json has health-score data available.
        const mplsGeojson = await fetchJson<any>('/data/boundaries_mpls.geojson', isFeatureCollection, { timeoutMs: 20_000 });
        if (!cancelled && mplsGeojson) {
          const mplsLayer = buildDistrictLayer(mplsGeojson, mplsNeighborhoodMap, allScores);
          districtPoolEntries.push({ layer: mplsLayer, neighborhoodMap: mplsNeighborhoodMap });
          layersToClean.push(mplsLayer);
        } else if (!cancelled && !mplsGeojson) {
          showMapDataNotice(map, 'Minneapolis district boundaries unavailable — reload to try again.');
        }

        if (cancelled) return;
        layerPoolsRef.current.push({ kind: 'district', entries: districtPoolEntries });

        if (cancelled) return;
        for (const { layer } of districtPoolEntries) layer.addTo(map);

        // Default view: zoomed out enough to see all of St. Paul + Minneapolis
        // at once, centered on the pannable area (TWIN_CITIES_BOUNDS below).
        // Framed right as the districts are added (not after the outline
        // fetches below) so their labels don't jump after they first appear.
        // animate: false - this runs right as the map first becomes
        // interactive (isLoading clears right after). Left animated, a user
        // who scrolls/zooms in that instant interrupts the in-flight pan/zoom
        // transition, which Leaflet doesn't handle cleanly (tiles render at
        // the wrong offset/zoom for a moment).
        // Guarded: only ever frames the default view once per mounted map. If
        // this effect is re-run for any reason, re-framing here would yank the
        // user back out to the initial zoomed-out extent.
        if (!didFitInitialViewRef.current) {
          didFitInitialViewRef.current = true;
          // On desktop, shift the frame right of the left-hand control panels
          // so western Minneapolis isn't hidden under them.
          const left = map.getContainer().clientWidth > 768 ? 340 : 10;
          map.fitBounds(TWIN_CITIES_BOUNDS, { paddingTopLeft: [left, 10], paddingBottomRight: [10, 10], animate: false });
        }
        // A district restored from a shared link (?d=) can be selected before
        // its bounds exist, so the selection effect couldn't zoom to it yet.
        const pending = selectedDistrictRef.current;
        if (pending && !pending.is_radius && districtBoundsRef.current[pending.district_id]) {
          map.fitBounds(districtBoundsRef.current[pending.district_id], { padding: [80, 80], animate: false });
        }


        // Light outer border around each city (dissolved district boundaries
        // at build time - see pipeline/exports/export_city_outline.py) so the
        // two cities read as distinct areas at a glance.
        try {
          const outlineStyle = {
            color: '#555',
            weight: 3,
            opacity: 0.85,
            fill: false,
            interactive: false,
            renderer: polygonCanvasRendererRef.current!,
          };
          const districtOutlineUrls = ['/data/city_outline_stpaul.geojson', '/data/city_outline_mpls.geojson'];
          for (const url of districtOutlineUrls) {
            const geojson = await fetchJson<any>(url, isFeatureCollection, { timeoutMs: 15_000 });
            if (!geojson || cancelled) continue;
            const outlineLayer = L.geoJSON(geojson, { style: outlineStyle });
            outlineLayersRef.current.push(outlineLayer);
            layersToClean.push(outlineLayer);
          }

          for (const layer of outlineLayersRef.current) {
            layer.addTo(map);
            (layer as L.GeoJSON).bringToFront();
          }

          // The St. Paul/Minneapolis shared border specifically - a thin
          // filled strip (see export_city_outline.py; it's a ~40m-wide
          // polygon, not a single line, since the two cities' independently-
          // digitized boundaries don't share exact vertices) drawn on top of
          // both cities' outlines in a distinct color so it reads as "this
          // is the city line" rather than blending into either perimeter.
          const dividerGeojson = await fetchJson<any>('/data/city_divider.geojson', isFeatureCollection, { timeoutMs: 15_000 });
          if (!cancelled && dividerGeojson?.features?.length > 0) {
            const dividerLayer = L.geoJSON(dividerGeojson, {
              style: {
                color: '#e6550d',
                weight: 1,
                opacity: 0.9,
                fillColor: '#e6550d',
                fillOpacity: 0.7,
                interactive: false,
                renderer: polygonCanvasRendererRef.current!,
              },
            }).addTo(map);
            dividerLayer.bringToFront();
            layersToClean.push(dividerLayer);
          }
        } catch (err) {
          console.error('Failed to load city outline data:', err);
        }

        // Load the small radius-scoring baseline/tract files (used for
        // 1-mile "place" scoring) in the background; not required for the
        // map itself to render.
        (async () => {
          for (const city of ['stpaul', 'mpls'] as const) {
            const [baseline, tractsData] = await Promise.all([
              fetchJson<RadiusBaseline>(`/data/radius_baseline_${city}.json`, (value) => !!value && typeof value === 'object'),
              fetchJson<{ tracts?: TractAffordabilityRow[] }>(`/data/tracts_affordability_${city}.json`, (value) => !!value && typeof value === 'object'),
            ]);
            if (baseline) radiusBaselineRef.current[city] = baseline;
            if (tractsData) tractsAffordabilityRef.current[city] = Array.isArray(tractsData.tracts) ? tractsData.tracts : [];
            if (!baseline || !tractsData) {
              // Clicked-point scores are missing inputs: say so instead of showing a partial score as complete
              showMapDataNotice(map, '1-mile point scoring data unavailable — point scores may be incomplete. Reload to try again.');
            }
          }
          setRadiusDataVersion((v) => v + 1);
        })();

        // The map itself (boundaries, districts, outlines) is fully usable at
        // this point, so clear the spinner here. The point/line overlay files
        // (~12MB combined) are not fetched at all yet - see loadOverlays below.
        setIsLoading(false);

        // Load point/line data-source layers (crime, crashes, transit, schools,
        // trails) as toggleable overlays. They all start hidden (see page.tsx's
        // initial hiddenSources), so the ~12MB of files is fetched the first time
        // a visitor turns one on, not on every page load. The files are parsed
        // once, then only the sources that are actually on get built into map
        // layers: building all ~40k markers (and 12k trail polylines) for layers
        // nobody asked for is what made the first toggle take seconds.
        const overlays: Record<string, L.Layer> = {};
        const yieldToBrowser = () =>
          new Promise<void>((resolve) => (window.requestIdleCallback ?? window.requestAnimationFrame)(() => resolve()));

        const loadOverlays = async () => {
          // Single-shot: the initial call and the legend toggle can both reach this.
          if (overlaysStartedRef.current) return;
          overlaysStartedRef.current = true;
          // The files are ~8MB, so a layer switched on can take seconds to appear
          // (longer on a phone): the legend shows that meanwhile.
          onOverlaysLoadingChangeRef.current?.(true);
          try {
            await buildOverlays();
          } finally {
            onOverlaysLoadingChangeRef.current?.(false);
          }
        };

        // Turn one source's parsed features into a map layer. Safe to call again only after a
        // rebuild; the features are dropped from the pending map once used.
        const buildSource = async (source: string) => {
          const features = pendingSourcesRef.current.get(source);
          if (!features || !features.length) return;
          pendingSourcesRef.current.delete(source);
          await yieldToBrowser();
          if (cancelled) return;

          const color = POINT_LAYER_COLORS[source] || '#666';
          const label = POINT_LAYER_LABELS[source] || source;
          const isLines = features[0]?.geometry?.type === 'LineString';

          if (isLines) {
            // Trails/paths: individual polylines (no clustering), kept
            // in trailEntriesRef so renderTrails() can filter each one
            // to the search radius when a place is selected.
            if (!trailGroupRef.current) {
              trailGroupRef.current = L.layerGroup().addTo(map);
              layersToClean.push(trailGroupRef.current);
            }
            overlays[label] = trailGroupRef.current;
            for (const feature of features) {
              const coords = (feature.geometry?.coordinates || []) as [number, number][];
              if (coords.length < 2) continue;
              const latlngs = coords.map(([lon, lat]) => L.latLng(lat, lon));
              const polyline = L.polyline(latlngs, { color, weight: 2, opacity: 0.6, bubblingMouseEvents: false });
              const featLabel = feature.properties?.label || source;
              const details = feature.properties?.details as Record<string, string | number> | undefined;
              let html = `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(String(featLabel))}</div>`;
              if (details && Object.keys(details).length > 0) {
                html += '<table style="font-size:12px;">';
                for (const [key, value] of Object.entries(details)) {
                  html += `<tr><td style="color:#666;padding-right:8px;vertical-align:top;">${escapeHtml(key)}</td><td>${escapeHtml(String(value))}</td></tr>`;
                }
                html += '</table>';
              }
              polyline.bindPopup(html, { maxWidth: 280 });
              trailEntriesRef.current.push({ layer: polyline, latlngs, source });
            }
            return;
          }

                // Point sources: collect markers per label now; renderAllLabels()
                // decides, per zoom level, which local groups exceed
                // CLUSTER_MIN_COUNT and should bundle into a cluster bubble.
                const emoji = POINT_LAYER_ICONS[source] || '📍';
                const icon = makeMarkerIcon(color, emoji);
                const useCanvas = features.length > CANVAS_MARKER_THRESHOLD;
                if (useCanvas && !canvasRendererRef.current) {
                  // Default renderer pane is 'overlayPane', shared with the
                  // district polygons - same-pane stacking let clicks fall
                  // through to the polygon underneath instead of the marker.
                  // 'markerPane' sits above it (same pane the old divIcon
                  // markers used), so canvas markers win clicks again.
                  canvasRendererRef.current = L.canvas({ padding: 0.5, pane: 'markerPane' });
                }
                const geoJsonLayer = L.geoJSON(
                  { type: 'FeatureCollection', features } as any,
                  {
                    pointToLayer: (_feature, latlng) =>
                      useCanvas
                        ? L.circleMarker(latlng, {
                            renderer: canvasRendererRef.current!,
                            radius: 5,
                            color: '#fff',
                            weight: 1,
                            fillColor: color,
                            fillOpacity: 0.85,
                            // Unlike L.Marker, Path layers bubble click events
                            // to the map by default - without this, clicking a
                            // circle marker also fired the map's own click
                            // handler (drop search pin / select district),
                            // which stole the popup before it could show.
                            bubblingMouseEvents: false,
                          })
                        : L.marker(latlng, { icon }),
                    onEachFeature: (feature, layer) => {
                      const featLabel = feature.properties?.label || source;
                      const details = feature.properties?.details as Record<string, string | number> | undefined;
                      let html = `<div style="font-weight:600;margin-bottom:4px;">${escapeHtml(String(featLabel))}</div>`;
                      if (details && Object.keys(details).length > 0) {
                        html += '<table style="font-size:12px;">';
                        for (const [key, value] of Object.entries(details)) {
                          html += `<tr><td style="color:#666;padding-right:8px;vertical-align:top;">${escapeHtml(key)}</td><td>${escapeHtml(String(value))}</td></tr>`;
                        }
                        html += '</table>';
                      }
                      if (['schools', 'groceries', 'healthcare', 'restaurants', 'entertainment'].includes(source)) {
                        const query = encodeURIComponent(
                          `${String(featLabel)}${details?.Address ? ' ' + details.Address : ''}`
                        );
                        html += `<div style="margin-top:6px;"><a href="https://www.google.com/maps/search/?api=1&query=${query}" target="_blank" rel="noopener noreferrer" style="font-size:12px;color:#1a73e8;">Google Reviews ↗</a></div>`;
                      }
                      layer.bindPopup(html, { maxWidth: 280 });
                    },
                  }
                );
                if (!labelEntriesRef.current[label]) labelEntriesRef.current[label] = [];
                if (!labelGroupsRef.current[label]) {
                  const group = L.layerGroup().addTo(map);
                  labelGroupsRef.current[label] = group;
                  overlays[label] = group;
                  layersToClean.push(group);
                }
                const group = labelGroupsRef.current[label];
                for (let i = 0; i < features.length; i++) {
                  const marker = geoJsonLayer.getLayers()[i] as PointMarker;
                  const districtId = features[i].properties?.district_id;
                  labelEntriesRef.current[label].push({
                    marker,
                    districtId: typeof districtId === 'number' ? districtId : null,
                    source,
                  });
                  if (!useCanvas) {
                    // Added once, permanently - renderAllLabels() toggles
                    // display via setMarkerVisible() rather than re-adding, so
                    // Leaflet never has to rebuild the icon DOM node per filter
                    // change (the cause of selection lag on large layers).
                    group.addLayer(marker);
                  }
                  // Canvas circle markers are left un-added here; renderAllLabels()
                  // adds/removes them directly since that's already cheap for a
                  // canvas layer (no DOM icon to rebuild) and also disables hit
                  // testing for markers that are currently filtered out.
                }
        };

        // Parse every overlay file and group the features by source, then build the layers that are        // already switched on. The rest are kept parsed in pendingSourcesRef until they are.
        const buildOverlays = async () => {
          labelEntriesRef.current = {};
          labelGroupsRef.current = {};
          trailEntriesRef.current = [];
          pendingSourcesRef.current = new Map();
          radiusPointsRef.current = [];
          radiusTrailsRef.current = [];
          const fetchedLayerFiles = await Promise.all(
            POINT_LAYER_FILES.map(async ({ key, url }) => {
              const geojson = await fetchJson<any>(url, isFeatureCollection, { timeoutMs: 25_000 });
              if (!geojson) {
                // The rest of the map still works; this layer's data is missing, and the legend/toggle says so
                showMapDataNotice(map, key === 'lines_trails'
                  ? 'Trails layer: data unavailable. Reload to try again.'
                  : 'Data Points layer: data unavailable. Reload to try again.');
                return null;
              }
              return { url, geojson };
            })
          );

          for (const fetched of fetchedLayerFiles) {
            if (!fetched || cancelled) continue;
            for (const feature of fetched.geojson.features || []) {
              const source = feature.properties?.source || 'other';
              const geom = feature.geometry;
              if (geom?.type === 'LineString') {
                const coords = (geom.coordinates || []) as [number, number][];
                if (coords.length >= 2) {
                  radiusTrailsRef.current.push({
                    source,
                    latlngs: coords.map(([lon, lat]) => L.latLng(lat, lon)),
                  });
                }
              } else if (geom?.type === 'Point') {
                const [lon, lat] = geom.coordinates || [];
                if (Number.isFinite(lat) && Number.isFinite(lon)) {
                  radiusPointsRef.current.push({ source, latlng: L.latLng(lat, lon) });
                }
              }
              const list = pendingSourcesRef.current.get(source);
              if (list) list.push(feature);
              else pendingSourcesRef.current.set(source, [feature]);
            }
          }

          buildPendingRef.current = buildPending;
          overlaysReadyRef.current = true;
          setRadiusDataVersion((v) => v + 1);
          await buildPending();
        };

        // Build the layers of every switched-on source that hasn't been built yet.
        const buildPending = async () => {
          const waiting = [...pendingSourcesRef.current.keys()].filter((s) => !hiddenSourcesRef.current.has(s));
          if (!waiting.length) return;
          // Trails are the heaviest (12k polylines): do them last so the points show first.
          waiting.sort((a, b) => Number(a === 'trails') - Number(b === 'trails'));
          onOverlaysLoadingChangeRef.current?.(true);
          try {
            // Give the "loading" note a frame to paint before the main thread gets busy.
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            for (const source of waiting) {
              if (cancelled) return;
              await buildSource(source);
            }
            renderAllLabels();
            renderTrails();
          } finally {
            onOverlaysLoadingChangeRef.current?.(false);
          }
        };
        loadOverlaysRef.current = loadOverlays;
        // A shared link can name an already-enabled layer in the URL hash, so honour
        // that instead of waiting for a toggle that already happened.
        if (anyPointLayerVisible(hiddenSourcesRef.current)) await loadOverlays();
      } catch (error) {
        console.error('Failed to load boundary data:', error);
        setIsLoading(false);
      }
    };

    loadMap();

    return () => {
      cancelled = true;
      for (const layer of layersToClean) {
        map.removeLayer(layer);
      }
    };
  }, [map]);

  useEffect(() => {
    selectedDistrictRef.current = selectedDistrict;
    compareDistrictRef.current = compareDistrict;
    for (const pool of layerPoolsRef.current) {
      for (const { layer: geoJsonLayer } of pool.entries) {
        geoJsonLayer.eachLayer((layer: L.Layer) => {
          if (layer instanceof L.Path) {
            const feature = (layer as any).feature;
            const districtId = (feature?.id || feature?.properties?.district_id) as number;
            const isSelected = selectedDistrict?.district_id === districtId;
            const isCompare = compareDistrict?.district_id === districtId;

            layer.setStyle({
              color: isSelected || isCompare ? '#e8963a' : '#fffdf7',
              weight: isSelected || isCompare ? 4 : 1.5,
              opacity: isSelected || isCompare ? 1 : 0.9,
            });
          }
        });
      }
    }
  }, [selectedDistrict, compareDistrict]);

  useEffect(() => {
    if (flyToLocation) {
      map.flyTo([flyToLocation.lat, flyToLocation.lon], 15);
    }
  }, [flyToLocation, map]);

  // Recolor district fills when the selected score metric changes,
  // without refetching/rebuilding the whole map.
  useEffect(() => {
    for (const pool of layerPoolsRef.current) {
      const poolNeighborhoods = pool.entries.flatMap((e) => Array.from(e.neighborhoodMap.values()));
      const scoreOf = (n: Neighborhood) =>
        coloringScore(n, pool.kind, scoreMetric, matchWeights, colorMetric, colorMetricData);
      const poolScores = poolNeighborhoods.map(scoreOf).filter((v): v is number => v !== null);

      for (const { layer: geoJsonLayer, neighborhoodMap } of pool.entries) {
        geoJsonLayer.eachLayer((layer: L.Layer) => {
          if (layer instanceof L.Path) {
            const feature = (layer as any).feature;
            const districtId = (feature?.id || feature?.properties?.district_id) as number;
            const neighborhood = neighborhoodMap.get(districtId);
            const score = neighborhood ? scoreOf(neighborhood) : 50;
            const isOverBudget = excludedDistrictIds?.has(districtId) ?? false;
            const fill =
              score === null
                ? MISSING_METRIC_COLOR
                : gradeColor(getLetterGrade(percentileRank(score, poolScores)));
            layer.setStyle({
              fillColor: isOverBudget ? '#d0d0d0' : fill,
              fillOpacity: isOverBudget ? 0.25 : 0.7,
            });
          }
        });
      }
    }
  }, [scoreMetric, matchWeights, excludedDistrictIds, colorMetric, colorMetricData]);

  // Emphasize districts matching the letter grade the user is hovering in
  // the legend's scale strip (Legend.tsx), and dim everything else. Clearing
  // the hover (highlightedGrade === null) restores normal styling.
  useEffect(() => {
    for (const pool of layerPoolsRef.current) {
      const poolNeighborhoods = pool.entries.flatMap((e) => Array.from(e.neighborhoodMap.values()));
      const scoreOf = (n: Neighborhood) =>
        coloringScore(n, pool.kind, scoreMetric, matchWeights, colorMetric, colorMetricData);
      const poolScores = poolNeighborhoods.map(scoreOf).filter((v): v is number => v !== null);

      for (const { layer: geoJsonLayer, neighborhoodMap } of pool.entries) {
        geoJsonLayer.eachLayer((layer: L.Layer) => {
          if (!(layer instanceof L.Path)) return;
          const feature = (layer as any).feature;
          const districtId = (feature?.id || feature?.properties?.district_id) as number;
          const neighborhood = neighborhoodMap.get(districtId);
          const isOverBudget = excludedDistrictIds?.has(districtId) ?? false;
          const isSelected = selectedDistrict?.district_id === districtId;
          const isCompare = compareDistrict?.district_id === districtId;

          if (!highlightedGrade) {
            layer.setStyle({
              color: isSelected || isCompare ? '#e8963a' : '#fffdf7',
              weight: isSelected || isCompare ? 4 : 1.5,
              opacity: isSelected || isCompare ? 1 : 0.9,
              fillOpacity: isOverBudget ? 0.25 : 0.7,
            });
            return;
          }

          const score = neighborhood ? scoreOf(neighborhood) : 50;
          const matches =
            !isOverBudget && score !== null && getLetterGrade(percentileRank(score, poolScores)) === highlightedGrade;

          layer.setStyle({
            fillOpacity: matches ? 0.9 : 0.1,
            weight: matches ? (isSelected || isCompare ? 6 : 4) : (isSelected || isCompare ? 5 : 2),
          });
        });
      }
    }
  }, [highlightedGrade, scoreMetric, matchWeights, excludedDistrictIds, selectedDistrict, compareDistrict, colorMetric, colorMetricData]);

  // Drop (or move) a labeled marker at the searched address/place so the
  // user can see exactly what location their search resolved to.
  useEffect(() => {
    if (searchMarkerRef.current) {
      map.removeLayer(searchMarkerRef.current);
      searchMarkerRef.current = null;
    }
    if (searchRadiusCircleRef.current) {
      map.removeLayer(searchRadiusCircleRef.current);
      searchRadiusCircleRef.current = null;
    }
    if (searchMarker) {
      const marker = L.marker([searchMarker.lat, searchMarker.lon], { icon: makeSearchMarkerIcon() });
      marker.bindTooltip(escapeHtml(searchMarker.label), {
        permanent: true,
        direction: 'top',
        offset: [0, -26],
        className: 'search-marker-label',
      });
      marker.on('click', (e: L.LeafletMouseEvent) => {
        // Stop the Leaflet event (and therefore the map's own click handler)
        // so clicking the pin only clears it instead of re-dropping a pin.
        mapClickRequestRef.current += 1;
        L.DomEvent.stopPropagation(e);
        onClearSearchMarkerRef.current?.();
      });
      marker.addTo(map);
      searchMarkerRef.current = marker;

      // Visualize the 1-mile radius within which nearby data-point markers
      // are shown, regardless of district.
      const circle = L.circle([searchMarker.lat, searchMarker.lon], {
        radius: 1609.34,
        color: '#e31a1c',
        weight: 1.5,
        fillColor: '#e31a1c',
        fillOpacity: 0.05,
        dashArray: '4 4',
      });
      circle.addTo(map);
      searchRadiusCircleRef.current = circle;

      // Compute a 1-mile-radius score for the sidebar, on a comparable 0-100
      // scale to district scores - see web/lib/radiusScore.ts for the method
      // and its limitations (per-area, not per-capita; only sources with
      // client-side raw geometry are included).
      if (onPlaceScoreComputedRef.current) {
        const { lat, lon, label, address } = searchMarker;
        // Point scores always use every source, not only the visible map layers.
        if (!overlaysReadyRef.current) {
          loadOverlaysRef.current?.().catch((err) => console.error('Failed to load map overlays:', err));
          return;
        }
        let cancelled = false;
        findDistrictForPoint(lat, lon).then((result) => {
          if (cancelled) return;
          const city = result ? cityForDistrictId(result.districtId) : 'stpaul';
          const baseline = radiusBaselineRef.current[city];
          const tracts = tractsAffordabilityRef.current[city];
          if (!baseline || !tracts.length) return;
          const points: PointEntry[] = radiusPointsRef.current;
          const trails: TrailEntry[] = radiusTrailsRef.current;

          const neighborhood = computeRadiusNeighborhood({
            lat,
            lon,
            label,
            address,
            baseline,
            points,
            trails,
            tracts,
            containingDistrictId: result?.districtId ?? null,
          });
          if (cancelled) return;
          onPlaceScoreComputedRef.current?.(neighborhood);
        });
        return () => {
          cancelled = true;
        };
      }
    }
    // NOTE: deliberately does NOT depend on onClearSearchMarker (read through
    // a ref instead). It's an inline arrow in the parent, so a dependency on
    // it re-ran this effect on every parent render - tearing down and
    // recreating the marker's DOM element constantly. That both swallowed
    // clicks on the marker (a native click needs mousedown and mouseup on the
    // same element) and re-fired the radius-score computation, whose result is
    // a fresh object passed to setSelectedDistrict, causing another render and
    // so on in a loop.
  }, [searchMarker, map, radiusDataVersion]);

  // "Find Your Match" area recommendations: a numbered, colored circle per
  // recommended district - its 1-mile radius, anchored on that district's
  // highest-scoring apartment building. The buildings themselves are shown
  // by the always-on apartment-buildings layer below, not drawn here.
  useEffect(() => {
    // Region circles/markers need to sit above the canvas layer that point
    // sources (groceries, restaurants, etc.) render into - that canvas lives
    // in 'markerPane' (z-index 600) and covers the whole map as one DOM
    // element, which otherwise swallows clicks on a circle's open area
    // (SVG paths default to the lower-z 'overlayPane') before they ever
    // reach it. A dedicated pane above markerPane fixes that regardless of
    // which layer happened to mount first.
    if (!map.getPane('regionPane')) {
      map.createPane('regionPane');
      map.getPane('regionPane')!.style.zIndex = '650';
    }

    if (regionCircleLayerRef.current) {
      map.removeLayer(regionCircleLayerRef.current);
      regionCircleLayerRef.current = null;
    }
    if (!matchRegions || matchRegions.length === 0) return;

    // regionPane sits above markerPane so a click anywhere in the circle's
    // filled area (not just its stroke) reaches Leaflet at all - but that
    // means the circle's own DOM element also sits above, and fully
    // occludes, the apartment-building dots drawn into markerPane's canvas
    // underneath it, so those dots never receive the native click. Rather
    // than let the circle just reselect the region every time, check
    // whether the click landed on (or very near) one of the region's own
    // buildings first and route it to the building-select handler instead -
    // that's how a click on a dot "inside" the circle still opens that
    // building, same as it would outside any region.
    const BUILDING_HIT_RADIUS_PX = 10;
    const findClickedBuilding = (region: MatchRegion, e: L.LeafletMouseEvent) => {
      const clickPt = map.latLngToContainerPoint(e.latlng);
      let closest: MatchRegionBuilding | null = null;
      let closestDist = BUILDING_HIT_RADIUS_PX;
      for (const b of region.buildings) {
        const pt = map.latLngToContainerPoint([b.lat, b.lon]);
        const dist = clickPt.distanceTo(pt);
        if (dist <= closestDist) {
          closest = b;
          closestDist = dist;
        }
      }
      return closest;
    };
    const handleRegionAreaClick = (region: MatchRegion, e: L.LeafletMouseEvent) => {
      // Pass the Leaflet event: L.DomEvent.stopPropagation sets
      // originalEvent._stopped, which is what makes Leaflet skip the map's
      // own click handler. Passing the native event only stops native DOM
      // bubbling and still lets the map click fallback fire right after a
      // house/building is selected here (which immediately deselected it).
      mapClickRequestRef.current += 1;
      L.DomEvent.stopPropagation(e);
      const building = region.id === activeRegionId ? findClickedBuilding(region, e) : null;
      if (building) {
        onSelectApartmentBuildingRef.current?.({ ...building, district_id: region.districtId });
      } else {
        onSelectRegionRef.current?.(region);
      }
    };

    const circleGroup = L.layerGroup();
    matchRegions.forEach((region, i) => {
      const color = MATCH_REGION_COLORS[i % MATCH_REGION_COLORS.length];
      const active = region.id === activeRegionId;
      const circle = L.circle([region.center.lat, region.center.lon], {
        pane: 'regionPane',
        radius: region.radiusMeters,
        color,
        weight: active ? 2.5 : 1.5,
        fillColor: color,
        fillOpacity: active ? 0.12 : 0.05,
        dashArray: active ? undefined : '4 4',
        bubblingMouseEvents: false,
      });
      circle.on('click', (e: L.LeafletMouseEvent) => handleRegionAreaClick(region, e));
      circle.addTo(circleGroup);

      const marker = L.marker([region.center.lat, region.center.lon], {
        pane: 'regionPane',
        icon: makeRegionCenterIcon(region.rank, color, active),
        bubblingMouseEvents: false,
      });
      marker.bindTooltip(escapeHtml(region.districtName), {
        direction: 'top',
        offset: [0, active ? -18 : -14],
      });
      // The numbered badge represents the whole region, so clicking it always
      // selects the region rather than the anchor building at its center.
      marker.on('click', (e: L.LeafletMouseEvent) => {
        mapClickRequestRef.current += 1;
        L.DomEvent.stopPropagation(e);
        onSelectRegionRef.current?.(region);
      });
      marker.addTo(circleGroup);
    });
    circleGroup.addTo(map);
    regionCircleLayerRef.current = circleGroup;
  }, [matchRegions, activeRegionId, map]);

  // Always-available "Apartment Buildings" point layer (toggled from the
  // legend like any other Data Points source, independent of "Find Your
  // Match"). Loaded once and rendered as canvas dots - same reason every
  // other high-volume point layer uses canvas instead of DOM markers (see
  // CANVAS_MARKER_THRESHOLD above): ~3,500 buildings across both cities
  // would visibly stutter panning as real DOM icons.
  const [apartmentDataVersion, setApartmentDataVersion] = useState(0);

  useEffect(() => {
    if (!apartmentBuildingsVisible || apartmentBuildingsDataRef.current) return;
    let cancelled = false;
    Promise.all(
      (['stpaul', 'mpls'] as const).map((city) =>
        fetchJson<ApartmentBuildingPoint[]>(`/data/apartment_buildings_${city}.json`, isRecordArray)
      )
    ).then(([stpaul, mpls]) => {
      if (cancelled) return;
      if (!stpaul || !mpls) {
        showMapDataNotice(map, 'Apartment Buildings layer: data unavailable. Reload to try again.');
      }
      apartmentBuildingsDataRef.current = [...(stpaul ?? []), ...(mpls ?? [])];
      // Trigger the render effect below now that data has arrived.
      setApartmentDataVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [apartmentBuildingsVisible]);

  // An active "Find Your Match" region always shows its own buildings (the
  // recommendation is the area, so picking it should reveal what's in it),
  // regardless of whether the always-on "Apartment Buildings" layer toggle is
  // on. Keyed by id so a building in both sets isn't drawn twice.
  const activeRegion = activeRegionId ? matchRegions?.find((r) => r.id === activeRegionId) : null;

  useEffect(() => {
    if (apartmentLayerGroupRef.current) {
      map.removeLayer(apartmentLayerGroupRef.current);
      apartmentLayerGroupRef.current = null;
    }
    const showAll = apartmentBuildingsVisible && apartmentBuildingsDataRef.current;
    if (!showAll && !activeRegion) return;

    // Reuse the single shared canvas renderer (canvasRendererRef) that every
    // other high-volume point layer draws into. Two separate L.Canvas
    // instances in the same pane each create their own full-map <canvas>
    // element and bind click handling directly to it - whichever one ends
    // up on top in the DOM silently swallows every click across the whole
    // map for hit-testing, including clicks over the other canvas's
    // markers, which never fire at all. A single shared renderer avoids
    // that stacking race entirely.
    if (!canvasRendererRef.current) {
      canvasRendererRef.current = L.canvas({ padding: 0.5, pane: 'markerPane' });
    }
    const group = L.layerGroup();
    const seen = new Set<string>();
    const addMarker = (b: { id: string; name: string; lat: number; lon: number; kind?: 'apartment' | 'house' }) => {
      if (seen.has(b.id)) return;
      seen.add(b.id);
      // Houses in a Find Your Match region use the Houses layer's styling.
      const style = b.kind === 'house'
        ? { radius: 4, color: '#7a5c3e', weight: 1, fillColor: '#d9b48f', fillOpacity: 0.9 }
        : { radius: 5, color: '#333', weight: 2, fillColor: '#fff', fillOpacity: 1 };
      const marker = L.circleMarker([b.lat, b.lon], { renderer: canvasRendererRef.current!, ...style });
      marker.bindTooltip(escapeHtml(b.name), { direction: 'top', offset: [0, -8] });
      marker.on('click', (e) => {
        // Path layers bubble click events to the map by default; without
        // stopping it, the map's own click handler below fires right after
        // and overwrites this selection with its own district/place logic.
        mapClickRequestRef.current += 1;
        L.DomEvent.stopPropagation(e);
        onSelectApartmentBuildingRef.current?.(b as ApartmentBuildingPoint);
      });
      marker.addTo(group);
    };

    activeRegion?.buildings.forEach(addMarker);
    if (showAll) {
      apartmentBuildingsDataRef.current!.forEach((b) => {
        if (excludedDistrictIds?.has(b.district_id)) return;
        addMarker(b);
      });
    }
    group.addTo(map);
    apartmentLayerGroupRef.current = group;
  }, [apartmentBuildingsVisible, apartmentDataVersion, map, excludedDistrictIds, activeRegion]);

  // Houses layer: fetched from Supabase's houses_in_bbox() RPC for just the
  // visible viewport on each pan/zoom, since ~100K houses can't ship as
  // static JSON the way apartment buildings do. Draws into the shared
  // canvas renderer for the same click-stacking reason as apartments above.
  useEffect(() => {
    if (!housesVisible || !supabase) return;
    const group = L.layerGroup().addTo(map);
    let requestId = 0;
    const refresh = async () => {
      const id = ++requestId;
      group.clearLayers();
      if (map.getZoom() < HOUSES_MIN_ZOOM) return;
      const b = map.getBounds();
      const data = await fetchHousesInBbox(
        { minLon: b.getWest(), minLat: b.getSouth(), maxLon: b.getEast(), maxLat: b.getNorth() },
        10000
      );
      // A newer pan/zoom already superseded this request.
      if (id !== requestId || !data) return;
      if (!canvasRendererRef.current) {
        canvasRendererRef.current = L.canvas({ padding: 0.5, pane: 'markerPane' });
      }
      for (const h of data) {
        L.circleMarker([h.lat, h.lon], {
          renderer: canvasRendererRef.current,
          radius: 4,
          color: '#7a5c3e',
          weight: 1,
          fillColor: '#d9b48f',
          fillOpacity: 0.9,
        })
          .bindTooltip(escapeHtml(h.address || 'Click for address'), { direction: 'top', offset: [0, -4] })
          .on('click', (e) => {
            // Same selection flow as an apartment-building dot (fly-to, place
            // marker, 1-mile radius score); stop propagation so the map's own
            // click handler doesn't overwrite it.
            mapClickRequestRef.current += 1;
            L.DomEvent.stopPropagation(e);
            onSelectApartmentBuildingRef.current?.({
              id: h.osm_id,
              name: h.address || 'Loading address…',
              address: h.address,
              lat: h.lat,
              lon: h.lon,
              district_id: 0,
            });
          })
          .addTo(group);
      }
    };
    refresh();
    map.on('moveend', refresh);
    return () => {
      requestId++;
      map.off('moveend', refresh);
      map.removeLayer(group);
    };
  }, [housesVisible, map]);

  return (
    <>
      <VectorBasemap />
      {isLoading && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 1000,
            backgroundColor: 'white',
            padding: '20px',
            borderRadius: '8px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
          }}
        >
          Loading map...
        </div>
      )}
    </>
  );
}

const TWIN_CITIES_BOUNDS: L.LatLngBoundsExpression = [
  [44.85, -93.38],  // Southwest corner
  [45.07, -92.94],  // Northeast corner
];

// Panning limit. Deliberately MUCH larger than TWIN_CITIES_BOUNDS (the area we
// frame on load): at the initial/minimum zoom of 11, TWIN_CITIES_BOUNDS is only
// ~640px wide on screen, i.e. far narrower than a typical map viewport. When a
// map's viewport is larger than its maxBounds, Leaflet's center-clamping
// (_limitCenter, hard-applied because maxBoundsViscosity is 1.0) has no valid
// center to pick and fights every pan/zoom - the view visibly snaps/jumps at
// the end of a zoom and dragging rubber-bands back. That's the "looks weird
// when you zoom right after loading" symptom, and it disappears on its own once
// you're zoomed in past ~12 (viewport finally smaller than the bounds), which
// is why it read as a load-time/animation glitch. Padding the bounds out so
// they always exceed the viewport at minZoom removes the conflict while still
// keeping the user from panning off to another state.
const MAP_MAX_BOUNDS = L.latLngBounds(TWIN_CITIES_BOUNDS).pad(0.9);

export default function NeighborhoodMap({
  onDistrictSelect,
  selectedDistrict,
  compareDistrict,
  compareArmed,
  flyToLocation,
  searchMarker,
  onClearSearchMarker,
  onMapClick,
  scoreMetric,
  colorMetric,
  onPlaceScoreComputed,
  hiddenSources,
  onOverlaysLoadingChange,
  matchWeights,
  excludedDistrictIds,
  matchRegions,
  activeRegionId,
  onSelectRegion,
  apartmentBuildingsVisible,
  onSelectApartmentBuilding,
  housesVisible,
  highlightedGrade,
  selectionVersionRef,
}: NeighborhoodMapProps) {
  return (
    <MapContainer
      center={[44.9537, -93.094]}
      zoom={11}
      minZoom={11}
      maxBounds={MAP_MAX_BOUNDS}
      maxBoundsViscosity={1.0}
      zoomControl={false}
      className="gmap-container"
      style={{ height: '100%', width: '100%' }}
    >
      <MapContent
        onDistrictSelect={onDistrictSelect}
        selectedDistrict={selectedDistrict}
        compareDistrict={compareDistrict}
        compareArmed={compareArmed}
        flyToLocation={flyToLocation}
        searchMarker={searchMarker}
        onClearSearchMarker={onClearSearchMarker}
        onMapClick={onMapClick}
        scoreMetric={scoreMetric}
        colorMetric={colorMetric}
        onPlaceScoreComputed={onPlaceScoreComputed}
        hiddenSources={hiddenSources}
        onOverlaysLoadingChange={onOverlaysLoadingChange}
        matchWeights={matchWeights}
        excludedDistrictIds={excludedDistrictIds}
        matchRegions={matchRegions}
        activeRegionId={activeRegionId}
        onSelectRegion={onSelectRegion}
        apartmentBuildingsVisible={apartmentBuildingsVisible}
        onSelectApartmentBuilding={onSelectApartmentBuilding}
        housesVisible={housesVisible}
        highlightedGrade={highlightedGrade}
        selectionVersionRef={selectionVersionRef}
      />
    </MapContainer>
  );
}
