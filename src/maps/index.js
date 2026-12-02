import { createDemoMaps } from './demo.js';
import { createGoogleMaps } from './google.js';

export function createMaps(cfg) {
  if (cfg.maps.provider === 'google') return createGoogleMaps({ apiKey: cfg.maps.googleApiKey });
  return createDemoMaps();
}
