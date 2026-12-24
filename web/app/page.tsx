'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ListingPrefs } from '@/lib/listingLinks';
import { getNeighborhoodById } from '@/lib/loadNeighborhoodData';
import dynamic from 'next/dynamic';
import NeighborhoodSidebar from '@/components/NeighborhoodSidebar';
import CompareSidebar from '@/components/CompareSidebar';
import PanelBoundary from '@/components/PanelBoundary';
import AddressSearch from '@/components/AddressSearch';
import Legend from '@/components/Legend';
import ScoreSelector from '@/components/ScoreSelector';
import MatchFinder from '@/components/MatchFinder';
import DataFreshness from '@/components/DataFreshness';
import type { Neighborhood } from '@/types/neighborhood';
import type { ScoreMetricKey, MatchWeights } from '@/lib/scoreMetric';
import { SCORE_METRIC_LABELS, hasActiveWeights } from '@/lib/scoreMetric';
import {
  DEFAULT_PERSONAL_WEIGHTS,
  isEqualWeights,
  parseWeightsFromHash,
  persistWeights,
  readStoredWeights,
} from '@/lib/personalWeights';
import { COLOR_METRICS, type ColorMetricKey } from '@/lib/colorMetric';
import { reverseGeocode, googleMapsSearchUrl, snapToNearestBuilding, findNearestNamedPlace, cityForDistrictId } from '@/lib/geo';
import { POINT_LAYER_LABELS } from '@/lib/pointLayerColors';
import { loadBudgetData, isWithinBudget } from '@/lib/budgetData';
import type { MatchRegion } from '@/lib/matchRegions';
import type { ApartmentBuildingPoint } from '@/components/NeighborhoodMap';
import type { LetterGrade } from '@/lib/letterGrade';

const NeighborhoodMap = dynamic(() => import('@/components/NeighborhoodMap'), {
  ssr: false,
  loading: () => <div>Loading map…</div>,
});

// Compare mode (see the comment where it is used in the page component).
type CompareState =
  | { phase: 'off' }
  | { phase: 'picking' } // "Compare" pressed: the next district picked becomes B
  | { phase: 'comparing'; district: Neighborhood };
const COMPARE_OFF: CompareState = { phase: 'off' };

export default function Home() {
  const [selectedDistrict, setSelectedDistrict] = useState<Neighborhood | null>(null);
  const [flyToLocation, setFlyToLocation] = useState<{ lat: number; lon: number } | null>(null);
  // ?q=<address> deep link (the property-assessment site links here this way).
  const [initialQuery, setInitialQuery] = useState<string | null>(null);
  useEffect(() => {
    setInitialQuery(new URLSearchParams(window.location.search).get('q'));
  }, []);
  const [searchMarker, setSearchMarker] = useState<{ lat: number; lon: number; label: string; isNamedPlace: boolean; address?: string; query?: string } | null>(null);
  const [scoreMetric, setScoreMetric] = useState<ScoreMetricKey>('health_score');
  const [colorMetric, setColorMetric] = useState<ColorMetricKey | null>(null);
  const [hoveredGrade, setHoveredGrade] = useState<LetterGrade | null>(null);
  const [pinnedGrade, setPinnedGrade] = useState<LetterGrade | null>(null);
  const highlightedGrade = hoveredGrade ?? pinnedGrade;
  const [hiddenSources, setHiddenSources] = useState<Set<string>>(
    () => new Set(Object.keys(POINT_LAYER_LABELS))
  );
  const [sidebarWidth, setSidebarWidth] = useState(380);
  const [isDraggingSidebar, setIsDraggingSidebar] = useState(false);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // Phone-only: the score/view selectors collapse behind an "Options" button.
  const [optionsOpen, setOptionsOpen] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const selectedId = selectedDistrict?.district_id;
  // Phone layout stacks the details panel under the map; bring it into view
  // when a place is picked so the selection doesn't look like it did nothing.
  useEffect(() => {
    if (selectedId == null || !window.matchMedia('(max-width: 768px)').matches) return;
    sidebarRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selectedId]);
  const [matchFinderOpen, setMatchFinderOpen] = useState(false);
  // One set of component weights, edited in Find Your Match. While that panel
  // is open they rank its matches; once closed, unequal weights keep
  // recoloring the Overall score and re-ranking districts. Loaded after mount
  // (hash first, then localStorage) to avoid an SSR hydration mismatch.
  // Changes are written with replaceState inside updatePersonalWeights, not
  // in an effect, so the initial load can never overwrite an incoming shared
  // link with defaults.
  const [personalWeights, setPersonalWeights] = useState<MatchWeights>({ ...DEFAULT_PERSONAL_WEIGHTS });
  useEffect(() => {
    const applyFromUrl = () => {
      setPersonalWeights(parseWeightsFromHash(window.location.hash) ?? readStoredWeights() ?? { ...DEFAULT_PERSONAL_WEIGHTS });
    };
    applyFromUrl();
    window.addEventListener('hashchange', applyFromUrl);
    return () => window.removeEventListener('hashchange', applyFromUrl);
  }, []);
  const updatePersonalWeights = useCallback((next: MatchWeights) => {
    setPersonalWeights(next);
    persistWeights(next);
  }, []);
  const [maxRent, setMaxRent] = useState<number | null>(null);
  const [maxHomeValue, setMaxHomeValue] = useState<number | null>(null);
  const [housingMode, setHousingMode] = useState<'rent' | 'buy'>('rent');
  const [minBeds, setMinBeds] = useState<number | null>(null);
  const [listingPrefs, setListingPrefs] = useState<ListingPrefs>({});
  // Only the active mode's budget applies, so a renter doesn't get filtered
  // out by a leftover home-price limit (and vice versa).
  const handleHousingModeChange = (mode: 'rent' | 'buy') => {
    setHousingMode(mode);
    // Home-type options differ by mode, so a hidden checked box can't linger.
    setListingPrefs((p) => ({ ...p, homeTypes: [] }));
    if (mode === 'rent') setMaxHomeValue(null);
    else setMaxRent(null);
  };
  const [budgetExcludedDistrictIds, setBudgetExcludedDistrictIds] = useState<Set<number> | null>(null);
  const [matchCityFilter, setMatchCityFilter] = useState<'all' | 'stpaul' | 'mpls'>('all');
  const [matchRegions, setMatchRegions] = useState<MatchRegion[]>([]);
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null);
  const [apartmentBuildingsVisible, setApartmentBuildingsVisible] = useState(false);
  const [housesVisible, setHousesVisible] = useState(false);
  // True while the map's Data Points overlay files load (~8MB, fetched the
  // first time a layer is switched on), so the legend can say so.
  const [overlaysLoading, setOverlaysLoading] = useState(false);

  // Compare mode: once selectedDistrict is set, "Compare" arms picking a
  // second district (via map click or search). Radius/place selections can't be compared since they have no stable
  // identity to diff against.
  //
  // One state value instead of two booleans-ish fields, so "picking" and
  // "comparing" can never both be on, and every exit path clears both:
  //   off --Compare--> picking --pick B--> comparing --Exit/new selection--> off
  const [compare, setCompare] = useState<CompareState>(COMPARE_OFF);
  const compareArmed = compare.phase === 'picking';
  const compareDistrict = compare.phase === 'comparing' ? compare.district : null;

  const tryAddCompareDistrict = useCallback(
    (candidate: Neighborhood | null) => {
      if (!candidate || candidate.is_radius) return false;
      if (!selectedDistrict || selectedDistrict.is_radius) return false;
      if (candidate.district_id === selectedDistrict.district_id) return false;
      setCompare({ phase: 'comparing', district: candidate });
      return true;
    },
    [selectedDistrict]
  );

  const exitCompare = () => setCompare(COMPARE_OFF);

  // Closing Find Your Match should also clear the ranked-region recommendation
  // circles it drew on the map, not just hide the panel.
  const closeMatchFinder = () => {
    setMatchFinderOpen(false);
    setMatchRegions([]);
    setActiveRegionId(null);
    setMatchCityFilter('all');
  };

  // Recompute which districts exceed the budget filters whenever they change,
  // so the map can gray them out even while the Match Finder panel is closed.
  useEffect(() => {
    if (maxRent === null && maxHomeValue === null) {
      setBudgetExcludedDistrictIds(null);
      return;
    }
    let cancelled = false;
    loadBudgetData().then((budget) => {
      if (cancelled) return;
      const excluded = new Set<number>();
      for (const [idStr, info] of Object.entries(budget)) {
        if (!isWithinBudget(info, maxRent, maxHomeValue)) {
          excluded.add(Number(idStr));
        }
      }
      setBudgetExcludedDistrictIds(excluded);
    });
    return () => {
      cancelled = true;
    };
  }, [maxRent, maxHomeValue]);

  // Combine the budget-based exclusion set with the Find Your Match city
  // filter: picking St. Paul or Minneapolis dims out every district in the
  // other city on the map, same treatment as an over-budget district, so
  // the chosen city stands out clearly instead of both staying equally lit.
  const excludedDistrictIds = useMemo(() => {
    if (matchCityFilter === 'all') return budgetExcludedDistrictIds;
    const combined = new Set<number>(budgetExcludedDistrictIds ?? []);
    const allIds = [
      ...Array.from({ length: 17 }, (_, i) => i + 1),
      ...Array.from({ length: 11 }, (_, i) => i + 101),
    ];
    for (const id of allIds) {
      if (cityForDistrictId(id) !== matchCityFilter) combined.add(id);
    }
    return combined;
  }, [budgetExcludedDistrictIds, matchCityFilter]);

  const MIN_SIDEBAR_WIDTH = 260;
  const MAX_SIDEBAR_WIDTH = 800;

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragStateRef.current = { startX: e.clientX, startWidth: sidebarWidth };
      setIsDraggingSidebar(true);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!dragStateRef.current) return;
        // Sidebar is on the right, so dragging left (negative delta) widens it.
        const delta = dragStateRef.current.startX - moveEvent.clientX;
        const newWidth = Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, dragStateRef.current.startWidth + delta)
        );
        setSidebarWidth(newWidth);
      };

      const handleMouseUp = () => {
        dragStateRef.current = null;
        setIsDraggingSidebar(false);
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [sidebarWidth]
  );

  // Grocery stores and restaurants/bars are the two point layers most
  // relevant to "what's near this place" - auto-reveal them (without
  // touching any other layer the user has toggled) whenever a place gets
  // selected, so results show up without digging into the layer control.
  // Only the ones this actually turned on (not ones already visible) are
  // remembered, so deselecting the place can hide them again symmetrically
  // instead of leaving them on - and re-checking the box after that isn't
  // fighting a reveal that silently re-fires on the next render.
  const autoRevealedSourcesRef = useRef<Set<string>>(new Set());
  // Sources the user has explicitly checked/unchecked themselves - once a
  // layer is here, auto-reveal must leave it alone so it doesn't override a
  // deliberate uncheck the next time a place gets selected.
  const userOverriddenSourcesRef = useRef<Set<string>>(new Set());
  // Async map-click lookups (building snap, named place, reverse geocode)
  // check this before applying; any newer selection bumps it.
  const mapClickIdRef = useRef(0);

  const revealNearbyLayers = () => {
    setHiddenSources((prev) => {
      const toReveal = ['groceries', 'restaurants', 'entertainment'].filter(
        (s) => prev.has(s) && !userOverriddenSourcesRef.current.has(s)
      );
      if (toReveal.length === 0) return prev;
      autoRevealedSourcesRef.current = new Set(toReveal);
      const next = new Set(prev);
      toReveal.forEach((s) => next.delete(s));
      return next;
    });
  };

  const hideAutoRevealedLayers = () => {
    if (autoRevealedSourcesRef.current.size === 0) return;
    const toHide = autoRevealedSourcesRef.current;
    autoRevealedSourcesRef.current = new Set();
    setHiddenSources((prev) => {
      const next = new Set(prev);
      toHide.forEach((s) => next.add(s));
      return next;
    });
  };

  const deselectPlace = () => {
    mapClickIdRef.current += 1;
    setSearchMarker(null);
    setSelectedDistrict(null);
    exitCompare();
    hideAutoRevealedLayers();
  };

  // Clicking a Component Score card (Safety & Health, Amenities & Services,
  // Transportation) in the sidebar auto-reveals the point layers that feed
  // that component, so you can see what's actually nearby without digging
  // into the layer checkboxes yourself. Opportunity and Economic Profile
  // have no map point layers (permits/unemployment/Census figures aren't
  // plotted), so they reveal nothing. Mirrors the groceries/restaurants
  // auto-reveal pattern above: only layers this turned on get remembered,
  // so switching to a different component (or closing the panel) hides
  // exactly what it revealed rather than fighting a manual toggle.
  const COMPONENT_LAYER_SOURCES: Record<string, string[]> = {
    safety: ['crime', 'crashes'],
    amenities: ['schools', 'groceries', 'restaurants', 'healthcare', 'entertainment'],
    transportation: ['transit', 'trails'],
  };
  const componentRevealedSourcesRef = useRef<Set<string>>(new Set());

  const handleExpandedIndexChange = (key: string | null) => {
    setHiddenSources((prev) => {
      const next = new Set(prev);
      // Always undo whatever the previously-expanded component revealed
      // first, so switching straight from one component to another doesn't
      // leave the old one's layers stuck on.
      if (componentRevealedSourcesRef.current.size > 0) {
        componentRevealedSourcesRef.current.forEach((s) => next.add(s));
        componentRevealedSourcesRef.current = new Set();
      }
      const toReveal = (key ? COMPONENT_LAYER_SOURCES[key] || [] : []).filter(
        (s) => next.has(s) && !userOverriddenSourcesRef.current.has(s)
      );
      toReveal.forEach((s) => next.delete(s));
      componentRevealedSourcesRef.current = new Set(toReveal);
      return next;
    });
  };

  const handleDistrictSelect = (district: Neighborhood | null) => {
    if (compareArmed && tryAddCompareDistrict(district)) return;
    mapClickIdRef.current += 1;
    if (searchMarker) {
      setSearchMarker(null);
      hideAutoRevealedLayers();
    }
    setSelectedDistrict(district);
    exitCompare();
  };

  const handleAddressSelect = (
    address: string,
    lat: number,
    lon: number,
    district: Neighborhood | null,
    label: string,
    isNamedPlace: boolean
  ) => {
    if (compareArmed && tryAddCompareDistrict(district)) return;
    mapClickIdRef.current += 1;
    // Shown briefly until NeighborhoodMap's radius-score effect reports the
    // computed 1-mile-radius result for this same searchMarker.
    setSelectedDistrict(district);
    exitCompare();
    setFlyToLocation({ lat, lon });
    setSearchMarker({ lat, lon, label, isNamedPlace, address, query: address });
    revealNearbyLayers();
  };

  const handleMapClick = async (lat: number, lon: number) => {
    // Clicking back near the currently-selected place deselects it instead
    // of re-searching - mirrors the toggle-off behavior district mode
    // already has when you click the same district twice.
    if (searchMarker) {
      const dLat = (lat - searchMarker.lat) * 111320;
      const dLon = (lon - searchMarker.lon) * 111320 * Math.cos((lat * Math.PI) / 180);
      const distanceMeters = Math.sqrt(dLat * dLat + dLon * dLon);
      if (distanceMeters <= 60) {
        deselectPlace();
        return;
      }
    }

    const clickId = ++mapClickIdRef.current;
    exitCompare();
    // Drop the marker immediately at the raw click point so it appears
    // instantly, then refine it in place once the building-snap and
    // reverse-geocode calls (run in parallel, not sequentially) resolve.
    setSearchMarker({ lat, lon, label: 'Loading…', isNamedPlace: false });
    revealNearbyLayers();
    // Resolve the snap and the label independently - waiting on both via
    // Promise.all made the label sit at "Loading…" until the slower of the
    // two (usually the Overpass building-snap query) finished, even though
    // the label only depends on the Nominatim reverse-geocode call.
    // The building-snap (Overpass) and named-place (local index) lookups
    // race independently and both want to move the marker. Without
    // coordination, whichever happens to resolve LAST wins - so a
    // fast-resolving named-place match could get silently overwritten by a
    // slower snap call falling back to the raw click point, making the
    // final marker position (and therefore the 1-mile-radius score) depend
    // on network timing instead of the click itself. Once a named place has
    // been applied, the snap is purely geometric and shouldn't clobber it.
    let namedPlaceApplied = false;
    let snappedPos = { lat, lon };
    snapToNearestBuilding(lat, lon).then((snapped) => {
      if (mapClickIdRef.current !== clickId) return;
      snappedPos = snapped;
      if (namedPlaceApplied) return;
      setSearchMarker((prev) => (prev ? { ...prev, lat: snapped.lat, lon: snapped.lon } : prev));
    });
    // Prefer a nearby named building/POI (checked across name, addr:housename,
    // and operator tags) over Nominatim's reverse geocode, which only reads
    // `name` and falls back to the bare street address for the many buildings
    // that don't carry that specific tag.
    findNearestNamedPlace(lat, lon).then((named) => {
      if (mapClickIdRef.current !== clickId) return;
      if (named) {
        namedPlaceApplied = true;
        setSearchMarker((prev) => (prev ? { lat: named.lat, lon: named.lon, label: named.name, isNamedPlace: true, address: prev.address } : prev));
      }
    });
    reverseGeocode(lat, lon).then(({ label, isNamedPlace, address }) => {
      if (mapClickIdRef.current !== clickId) return;
      setSearchMarker((prev) => (prev && prev.label === 'Loading…' ? { ...snappedPos, label, isNamedPlace, address } : prev ? { ...prev, address } : prev));
    });
  };

  // Picking one of "Find Your Match"'s top-5 recommended areas flies the map
  // to that district's recommendation radius (drawn by NeighborhoodMap from
  // matchRegions) and reveals the apartment buildings inside it as clickable
  // markers - the region itself is the recommendation, not any one building.
  const handleSelectRegion = (region: MatchRegion) => {
    const selectionId = ++mapClickIdRef.current;
    setActiveRegionId(region.id);
    // Populate the sidebar with the recommended district itself, same as
    // clicking that district on the map (not a radius around one building).
    exitCompare();
    setSearchMarker(null);
    hideAutoRevealedLayers();
    setFlyToLocation(region.center);
    getNeighborhoodById(region.districtId, cityForDistrictId(region.districtId)).then((d) => {
      if (mapClickIdRef.current === selectionId && d) setSelectedDistrict(d);
    }).catch(() => {});
  };

  // Clicking an apartment-building dot (the always-on layer, or one inside
  // an active Find Your Match region) shows it via the same place-mode
  // search-pin flow as an address search (marker, 1-mile radius circle,
  // nearby grocery/restaurant layers) - its score is computed live by
  // NeighborhoodMap's radius-score effect rather than reused from any match
  // ranking, same as any other map click.
  const handleSelectApartmentBuilding = (building: ApartmentBuildingPoint) => {
    const clickId = ++mapClickIdRef.current;
    exitCompare();
    setFlyToLocation({ lat: building.lat, lon: building.lon });
    setSearchMarker({
      lat: building.lat,
      lon: building.lon,
      label: building.name,
      isNamedPlace: true,
      address: building.address ?? undefined,
    });
    revealNearbyLayers();
    // House dots without an OSM address tag arrive with a generic name; label
    // them with the reverse-geocoded street address instead.
    if (!building.address && building.district_id === 0) {
      reverseGeocode(building.lat, building.lon).then(({ address }) => {
        if (mapClickIdRef.current !== clickId) return;
        if (!address) return;
        const parts = address.split(',').map((s) => s.trim());
        // Nominatim puts the house number first: "123, Grand Avenue, ..."
        const label = /^\d/.test(parts[0]) && parts[1] ? `${parts[0]} ${parts[1]}` : parts[0];
        setSearchMarker((prev) =>
          prev && prev.lat === building.lat && prev.lon === building.lon
            ? { ...prev, label, address }
            : prev
        );
      });
    }
  };

  // Shareable URLs. The current view lives in the query string, kept up to
  // date with replaceState (no history entries per click):
  //   ?d=<district id>&vs=<compare district id>  selected district (+ compare)
  //   ?q=<address>                              a searched address
  //   ?at=<lat>,<lon>                           a clicked spot / building
  //   ?color=<score or metric key>              map coloring, when not Overall
  // Weights stay in the #weights= hash (lib/personalWeights.ts). Restored once
  // on mount; writes wait for that so an incoming link isn't wiped first.
  const [urlRestored, setUrlRestored] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const color = params.get('color');
    if (color && color in COLOR_METRICS) setColorMetric(color as ColorMetricKey);
    else if (color && color in SCORE_METRIC_LABELS) setScoreMetric(color as ScoreMetricKey);

    const at = params.get('at')?.split(',').map(Number);
    const districtId = Number(params.get('d'));
    const vsId = Number(params.get('vs'));
    if (!params.get('q') && at && at.length === 2 && at.every(Number.isFinite)) {
      setFlyToLocation({ lat: at[0], lon: at[1] });
      handleMapClick(at[0], at[1]);
    } else if (!params.get('q') && Number.isInteger(districtId) && districtId > 0) {
      getNeighborhoodById(districtId, cityForDistrictId(districtId)).then((d) => {
        if (!d) return;
        setSelectedDistrict(d);
        if (Number.isInteger(vsId) && vsId > 0 && vsId !== districtId) {
          getNeighborhoodById(vsId, cityForDistrictId(vsId)).then((b) => {
            if (b) setCompare({ phase: 'comparing', district: b });
          }).catch(() => {});
        }
      }).catch(() => {});
    }
    setUrlRestored(true);
    // Runs once on mount; handleMapClick only reads state set inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!urlRestored) return;
    const url = new URL(window.location.href);
    for (const key of ['d', 'vs', 'q', 'at', 'color']) url.searchParams.delete(key);
    if (searchMarker) {
      if (searchMarker.query) url.searchParams.set('q', searchMarker.query);
      else if (searchMarker.label !== 'Loading…')
        url.searchParams.set('at', `${searchMarker.lat.toFixed(5)},${searchMarker.lon.toFixed(5)}`);
    } else if (selectedDistrict && !selectedDistrict.is_radius) {
      url.searchParams.set('d', String(selectedDistrict.district_id));
      if (compareDistrict) url.searchParams.set('vs', String(compareDistrict.district_id));
    }
    const color = colorMetric ?? (scoreMetric !== 'health_score' ? scoreMetric : null);
    if (color) url.searchParams.set('color', color);
    // Keep "at=44.97,-93.20" readable instead of %2C-encoding the comma.
    const next = url.toString().replace(/%2C/g, ',');
    if (next !== window.location.href) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [urlRestored, searchMarker, selectedDistrict, compareDistrict, scoreMetric, colorMetric]);

  // Personal weights only re-score the Overall score on the default coloring.
  // A single metric in "Color districts by" or an active Find Your Match panel
  // takes precedence, and equal weights keep the published score unchanged.
  const personalActive =
    scoreMetric === 'health_score' &&
    !colorMetric &&
    hasActiveWeights(personalWeights) &&
    !isEqualWeights(personalWeights);
  const mapWeights: MatchWeights | null = matchFinderOpen
    ? (hasActiveWeights(personalWeights) ? personalWeights : null)
    : (personalActive ? personalWeights : null);

  return (
    <div className="container">
      <div className={`map-pane${optionsOpen ? ' options-open' : ''}${matchFinderOpen ? ' match-finder-active' : ''}`}>
        <div className={`map-controls-stack${matchFinderOpen ? ' match-finder-active' : ''}${optionsOpen ? ' options-open' : ''}`}>
          {!matchFinderOpen && (
            <>
              <AddressSearch onAddressSelect={handleAddressSelect} initialQuery={initialQuery} />
              <button
                type="button"
                className="mobile-options-toggle"
                aria-expanded={optionsOpen}
                onClick={() => setOptionsOpen((v) => !v)}
              >
                {optionsOpen ? 'Hide map options ▴' : 'Map options ▾'}
              </button>
              <ScoreSelector value={scoreMetric} onChange={setScoreMetric} colorMetric={colorMetric} onColorMetricChange={setColorMetric} />
            </>
          )}
          <button
            type="button"
            className="match-finder-toggle"
            onClick={() => {
              if (matchFinderOpen) {
                closeMatchFinder();
              } else {
                setMatchFinderOpen(true);
              }
            }}
          >
            {matchFinderOpen ? 'Close Find Your Match' : personalActive ? 'Find Your Match · your weights on' : 'Find Your Match'}
          </button>
          {matchFinderOpen && (
            <MatchFinder
              weights={personalWeights}
              onWeightsChange={updatePersonalWeights}
              maxRent={maxRent}
              onMaxRentChange={setMaxRent}
              maxHomeValue={maxHomeValue}
              onMaxHomeValueChange={setMaxHomeValue}
              housingMode={housingMode}
              onHousingModeChange={handleHousingModeChange}
              minBeds={minBeds}
              onMinBedsChange={setMinBeds}
              listingPrefs={listingPrefs}
              onListingPrefsChange={setListingPrefs}
              cityFilter={matchCityFilter}
              onCityFilterChange={setMatchCityFilter}
              onRegionsChange={setMatchRegions}
              activeRegionId={activeRegionId}
              onSelectRegion={handleSelectRegion}
              onClose={closeMatchFinder}
            />
          )}
          {(searchMarker || selectedDistrict) && (
            <div className="selected-place">
              {searchMarker && <span className="selected-place-name">{searchMarker.label}</span>}
              {!searchMarker && selectedDistrict && (
                <span className="selected-place-name">{selectedDistrict.district_name}</span>
              )}
              {compareDistrict && (
                <span className="selected-place-name" style={{ color: '#e6550d' }}>vs {compareDistrict.district_name}</span>
              )}
              {selectedDistrict && !selectedDistrict.is_radius && !compareDistrict && (
                <button
                  type="button"
                  className="deselect-marker-button"
                  onClick={() => setCompare((c) => (c.phase === 'picking' ? COMPARE_OFF : { phase: 'picking' }))}
                  style={compareArmed ? { background: '#e6550d', color: 'white' } : undefined}
                >
                  {compareArmed
                    ? 'Click another district…'
                    : 'Compare'}
                </button>
              )}
              {compareDistrict && (
                <button type="button" className="deselect-marker-button" onClick={exitCompare}>
                  Exit compare
                </button>
              )}
              <button
                type="button"
                className="deselect-marker-button"
                onClick={deselectPlace}
              >
                Deselect all
              </button>
            </div>
          )}
        </div>
        <Legend
          scoreMetric={scoreMetric}
          colorMetric={colorMetric}
          hiddenSources={hiddenSources}
          layersLoading={overlaysLoading}
          onHoverGrade={setHoveredGrade}
          pinnedGrade={pinnedGrade}
          onClickGrade={(grade) => setPinnedGrade((prev) => (prev === grade ? null : grade))}
          onToggleSource={(key) => {
            // A manual toggle overrides the auto-reveal bookkeeping so
            // deselecting the place later doesn't fight the user's own choice.
            autoRevealedSourcesRef.current.delete(key);
            componentRevealedSourcesRef.current.delete(key);
            userOverriddenSourcesRef.current.add(key);
            setHiddenSources((prev) => {
              const next = new Set(prev);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            });
          }}
          onDeselectAll={(allKeys) => {
            autoRevealedSourcesRef.current = new Set();
            componentRevealedSourcesRef.current = new Set();
            userOverriddenSourcesRef.current = new Set();
            setHiddenSources(new Set(allKeys));
            setApartmentBuildingsVisible(false);
            setHousesVisible(false);
          }}
          apartmentBuildingsVisible={apartmentBuildingsVisible}
          onToggleApartmentBuildings={() => setApartmentBuildingsVisible((v) => !v)}
          housesVisible={housesVisible}
          onToggleHouses={() => setHousesVisible((v) => !v)}
        />
        <div className="map-container">
          <PanelBoundary title="The map">
            <NeighborhoodMap
              onDistrictSelect={handleDistrictSelect}
              selectedDistrict={selectedDistrict}
              compareDistrict={compareDistrict}
              compareArmed={compareArmed}
              flyToLocation={flyToLocation}
              searchMarker={searchMarker}
              onClearSearchMarker={deselectPlace}
              onMapClick={handleMapClick}
              scoreMetric={scoreMetric}
              colorMetric={colorMetric}
              onPlaceScoreComputed={setSelectedDistrict}
              hiddenSources={hiddenSources}
              onOverlaysLoadingChange={setOverlaysLoading}
              matchWeights={mapWeights}
              excludedDistrictIds={excludedDistrictIds}
              matchRegions={matchRegions}
              activeRegionId={activeRegionId}
              onSelectRegion={handleSelectRegion}
              apartmentBuildingsVisible={apartmentBuildingsVisible}
              onSelectApartmentBuilding={handleSelectApartmentBuilding}
              housesVisible={housesVisible}
              highlightedGrade={highlightedGrade}
              selectionVersionRef={mapClickIdRef}
            />
          </PanelBoundary>
        </div>
      </div>
      <div className="sidebar-wrapper" ref={sidebarRef} style={{ width: sidebarWidth }}>
        <div
          className={`sidebar-resize-handle${isDraggingSidebar ? ' dragging' : ''}`}
          onMouseDown={handleResizeStart}
        />
        <div className="hero-banner">
          <div className="hero-subtitle">
            Safety, economic profile, transportation, amenities &amp; opportunity:{' '}
            <span className="hero-callout">search any address for its 1-mile radius score.</span>
          </div>
          <div className="hero-updated">
            <DataFreshness inline="compact" />
          </div>
        </div>
        {compareDistrict && selectedDistrict ? (
          <PanelBoundary title="The comparison panel">
            <CompareSidebar
              districtA={selectedDistrict}
              districtB={compareDistrict}
              onClose={exitCompare}
              maxRent={maxRent}
              maxHomeValue={maxHomeValue}
              housingMode={housingMode}
              minBeds={minBeds}
              listingPrefs={listingPrefs}
            />
          </PanelBoundary>
        ) : (
          <PanelBoundary title="The district details">
            <NeighborhoodSidebar
              district={selectedDistrict}
              onSelectDistrict={handleDistrictSelect}
              scoreMetric={scoreMetric}
              colorMetric={colorMetric}
              personalWeights={personalActive ? personalWeights : null}
              reviewsUrl={
                searchMarker
                  ? googleMapsSearchUrl(searchMarker.lat, searchMarker.lon, searchMarker.isNamedPlace ? searchMarker.label : undefined)
                  : null
              }
              reviewsLinkIsNamedPlace={searchMarker?.isNamedPlace ?? false}
              onExpandedIndexChange={handleExpandedIndexChange}
              center={searchMarker ? { lat: searchMarker.lat, lon: searchMarker.lon } : null}
              maxRent={maxRent}
              maxHomeValue={maxHomeValue}
              housingMode={housingMode}
              minBeds={minBeds}
              listingPrefs={listingPrefs}
            />
          </PanelBoundary>
        )}
      </div>
    </div>
  );
}
