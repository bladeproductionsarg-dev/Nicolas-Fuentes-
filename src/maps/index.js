import { createDemoMaps } from './demo.js';
import { createGoogleMaps } from './google.js';
import { createOsmMaps } from './osm.js';

export function createMaps(cfg) {
  if (cfg.maps.provider === 'google') return createGoogleMaps({ apiKey: cfg.maps.googleApiKey });
  if (cfg.maps.provider === 'osm') return createOsmMaps({ secret: cfg.sessionSecret, provinces: cfg.maps.provinces });
  return createDemoMaps();
}
