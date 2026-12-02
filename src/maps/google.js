// Google Maps Platform: Places API (New) para sugerencias y Routes API para distancia por calles.
// La clave queda en el servidor; el navegador nunca la ve.

const PRECISE_TYPES = new Set(['street_address', 'premise', 'subpremise', 'airport', 'establishment', 'point_of_interest', 'hospital', 'transit_station', 'bus_station', 'train_station']);

export function createGoogleMaps({ apiKey, fetchImpl = fetch }) {
  async function call(url, { method = 'GET', body, fieldMask }) {
    const res = await fetchImpl(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Google Maps ${res.status}: ${data?.error?.message || 'error'}`);
      err.status = 502;
      throw err;
    }
    return data;
  }

  return {
    name: 'google',
    async autocomplete(query, sessionToken) {
      const data = await call('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        body: { input: query, sessionToken, includedRegionCodes: ['ar'], languageCode: 'es', regionCode: 'AR' },
      });
      return (data.suggestions || [])
        .filter((s) => s.placePrediction)
        .slice(0, 6)
        .map(({ placePrediction: p }) => ({
          id: p.placeId,
          main: p.structuredFormat?.mainText?.text || p.text?.text,
          secondary: p.structuredFormat?.secondaryText?.text || '',
        }));
    },
    async resolve(id, sessionToken) {
      const qs = sessionToken ? `?sessionToken=${encodeURIComponent(sessionToken)}&languageCode=es` : '?languageCode=es';
      let data;
      try {
        data = await call(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}${qs}`, {
          fieldMask: 'id,formattedAddress,location,types,addressComponents,displayName',
        });
      } catch {
        return { ok: false, code: 'not_found' };
      }
      if (!data.location) return { ok: false, code: 'not_found' };
      const types = data.types || [];
      const hasNumber = (data.addressComponents || []).some((c) => c.types?.includes('street_number'));
      const precise = hasNumber || types.some((t) => PRECISE_TYPES.has(t));
      if (!precise) return { ok: false, code: 'not_precise' };
      const isPlace = !hasNumber && data.displayName?.text && !data.formattedAddress?.startsWith(data.displayName.text);
      const label = isPlace ? `${data.displayName.text}, ${data.formattedAddress}` : data.formattedAddress;
      return { ok: true, place: { id: data.id, label, lat: data.location.latitude, lng: data.location.longitude } };
    },
    async route(origin, dest) {
      const data = await call('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        fieldMask: 'routes.distanceMeters,routes.duration',
        body: {
          origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
          destination: { location: { latLng: { latitude: dest.lat, longitude: dest.lng } } },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_UNAWARE',
          languageCode: 'es-419',
          units: 'METRIC',
        },
      });
      const r = data.routes?.[0];
      if (!r || !r.distanceMeters) return { ok: false, code: 'no_route' };
      return { ok: true, distanceMeters: r.distanceMeters, durationSeconds: parseInt(String(r.duration).replace('s', ''), 10) };
    },
  };
}
