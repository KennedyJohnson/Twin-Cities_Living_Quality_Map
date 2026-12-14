import type { Neighborhood, NeighborhoodsData } from '@/types/neighborhood';
import { fetchJson } from '@/lib/dataFetch';

const cachedData: Record<string, NeighborhoodsData> = {};
const cachedNeighborhoods: Record<string, Map<number, Neighborhood>> = {};

const CITY_FILES: Record<string, string> = {
  stpaul: '/data/neighborhoods.json',
  mpls: '/data/neighborhoods_mpls.json',
};

/** A district row the rest of the app can use: a numeric id and the fields the sidebar reads */
function isNeighborhood(value: unknown): value is Neighborhood {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Neighborhood>;
  return typeof row.district_id === 'number'
    && typeof row.district_name === 'string'
    && typeof row.metrics === 'object' && row.metrics !== null
    && typeof row.indices === 'object' && row.indices !== null
    && typeof row.health_score === 'number';
}

export async function loadNeighborhoodData(city: string = 'stpaul'): Promise<NeighborhoodsData> {
  if (cachedData[city]) return cachedData[city];

  const data = await fetchJson<NeighborhoodsData>(CITY_FILES[city] || CITY_FILES.stpaul, undefined, { timeoutMs: 15_000 });
  // Rows missing the fields everything else reads are dropped; a file with no usable rows is no data
  const neighborhoods = (data?.neighborhoods ?? []).filter(isNeighborhood);
  if (!neighborhoods.length) {
    throw new Error(`Failed to load neighborhoods for ${city}`);
  }
  const usable: NeighborhoodsData = {
    neighborhoods,
    // Missing metadata leaves the fields blank rather than an invented date
    metadata: data?.metadata ?? { total_districts: neighborhoods.length, data_generated: '', note: '' },
  };
  cachedData[city] = usable;
  return usable;
}

export async function getNeighborhoodMap(city: string = 'stpaul'): Promise<Map<number, Neighborhood>> {
  if (cachedNeighborhoods[city]) return cachedNeighborhoods[city];

  const data = await loadNeighborhoodData(city);
  const map = new Map(data.neighborhoods.map((n) => [n.district_id, n]));
  cachedNeighborhoods[city] = map;
  return map;
}

export async function getNeighborhoodById(districtId: number, city: string = 'stpaul'): Promise<Neighborhood | undefined> {
  const map = await getNeighborhoodMap(city);
  return map.get(districtId);
}
