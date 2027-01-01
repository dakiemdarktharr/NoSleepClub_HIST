import { distance } from './geo.js';
export interface ReverseFeature {
  properties: { type?: string; osm_key?: string; osm_value?: string; name?: string; housenumber?: string | number; street?: string; district?: string; locality?: string; city?: string; county?: string; country?: string };
  geometry: { coordinates: [number, number] };
}
export function pinnedAddress(feature: ReverseFeature | undefined, pin: { lat: number; lon: number }): string | null {
  if (!feature) return null;
  const [lon, lat] = feature.geometry.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || distance(pin, { lat, lon }) > 250) return null;
  const p = feature.properties;
  const city = p.type?.trim().toLowerCase() === 'city' ||
    (p.osm_key?.trim().toLowerCase() === 'place' && p.osm_value?.trim().toLowerCase() === 'city');
  if (city && !p.street?.trim()) return null;
  const street = [p.housenumber, p.street].filter(value => value !== undefined && value !== '').join(' ');
  const parts = [street || p.name, p.district || p.locality, p.city || p.county, p.country].filter((value): value is string => !!value?.trim());
  if (!street && (!p.name?.trim() || p.name.trim().toLowerCase() === p.city?.trim().toLowerCase())) return null;
  return [...new Set(parts.map(value => value.trim()))].join(', ').slice(0, 700);
}
