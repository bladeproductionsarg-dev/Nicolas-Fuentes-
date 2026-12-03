import { createDemoMaps } from './demo.js';
import { createGoogleMaps } from './google.js';
import { createOsmMaps } from './osm.js';
import { withTestPlaces } from './test-places.js';

export function createMaps(cfg) {
  let maps;
  if (cfg.maps.provider === 'google') maps = createGoogleMaps({ apiKey: cfg.maps.googleApiKey });
  else if (cfg.maps.provider === 'osm') maps = createOsmMaps({ secret: cfg.sessionSecret, provinces: cfg.maps.provinces });
  else maps = createDemoMaps();
  // Fuera de producción se suman los lugares de prueba de Ituzaingó (escribiendo "prueba").
  return cfg.appEnv === 'production' ? maps : withTestPlaces(maps);
}
