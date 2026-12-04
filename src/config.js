// Configuración leída de variables de entorno.
// Cada integración funciona en modo real si tiene credenciales, o en modo demostración si no.
// Con APP_ENV=production no se permite ningún modo demostración.

/**
 * Saca la dirección postgres:// de lo que se pegó (por ejemplo, si vino con `psql '…'` o comillas) y comprueba
 * que tenga un servidor real. Devuelve { url } o { problem } (sin mostrar la dirección, que lleva la contraseña).
 */
export function postgresUrlFrom(raw) {
  if (!raw) return { url: '' };
  const m = String(raw).match(/postgres(?:ql)?:\/\/[^\s'"`]+/);
  if (!m) return { url: '', problem: 'no contiene una dirección que empiece con postgresql://' };
  try {
    const u = new URL(m[0]);
    if (!u.hostname.includes('.')) return { url: '', problem: `el servidor "${u.hostname}" no parece válido` };
    if (!u.password) return { url: '', problem: 'le falta la contraseña (copiala con el botón de copiar de Neon)' };
    return { url: m[0] };
  } catch {
    return { url: '', problem: 'no es una dirección válida' };
  }
}

function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export function loadConfig(overrides = {}) {
  const appEnv = env('APP_ENV', 'demo');
  const { url: neonUrl, problem: neonUrlProblem } = postgresUrlFrom(env('NEON_DATABASE_URL'));
  const cfg = {
    appEnv,
    port: Number(env('PORT', '3000')),
    // Si está NEON_DATABASE_URL (y es válida), la app usa esa base y al primer arranque copia todo desde DATABASE_URL.
    databaseUrl: neonUrl || env('DATABASE_URL'),
    copyFromDatabaseUrl: neonUrl && env('DATABASE_URL') && env('DATABASE_URL') !== neonUrl ? env('DATABASE_URL') : '',
    neonUrlProblem,
    publicUrl: env('PUBLIC_URL', env('RENDER_EXTERNAL_URL', `http://localhost:${env('PORT', '3000')}`)).replace(/\/$/, ''),
    sessionSecret: env('SESSION_SECRET', appEnv === 'production' ? '' : 'solo-para-demo-no-usar-en-produccion'),
    driverPassword: env('DRIVER_PASSWORD', appEnv === 'production' ? '' : 'demo1234'),
    businessName: env('BUSINESS_NAME'),
    paymentMethods: env('PAYMENT_METHODS', 'mercadopago').split(',').map((s) => s.trim()).filter(Boolean),

    maps: {
      // google (con clave) · osm (gratis: Georef + OpenStreetMap) · demo (direcciones de ejemplo)
      provider: env('MAPS_PROVIDER', env('GOOGLE_MAPS_API_KEY') ? 'google' : 'osm'),
      // Provincias donde se buscan direcciones (ids de Georef: 02 = CABA, 06 = Buenos Aires).
      provinces: env('SERVICE_PROVINCES', '02,06').split(',').map((x) => x.trim()).filter(Boolean),
      googleApiKey: env('GOOGLE_MAPS_API_KEY'),
    },
    mercadopago: {
      provider: env('MP_ACCESS_TOKEN') || (env('MP_CLIENT_ID') && env('MP_CLIENT_SECRET')) ? 'mercadopago' : 'demo',
      accessToken: env('MP_ACCESS_TOKEN'),
      // Aplicación de la agencia para que cada cliente conecte su cuenta ("Conectar Mercado Pago").
      clientId: env('MP_CLIENT_ID'),
      clientSecret: env('MP_CLIENT_SECRET'),
      oauthTest: env('MP_OAUTH_TEST', 'false') === 'true',
      webhookSecret: env('MP_WEBHOOK_SECRET'),
      useSandbox: env('MP_USE_SANDBOX', 'false') === 'true',
      binaryMode: env('MP_BINARY_MODE', 'false') === 'true',
      statementDescriptor: env('MP_STATEMENT_DESCRIPTOR'),
    },
    messaging: {
      provider: env('MESSAGING_PROVIDER', env('WHATSAPP_TOKEN') && env('WHATSAPP_PHONE_NUMBER_ID') ? 'whatsapp' : 'demo'),
      whatsappToken: env('WHATSAPP_TOKEN'),
      whatsappPhoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'),
      whatsappApiVersion: env('WHATSAPP_API_VERSION', 'v21.0'),
      whatsappVerifyToken: env('WHATSAPP_VERIFY_TOKEN'),
      whatsappAppSecret: env('WHATSAPP_APP_SECRET'),
      templateLang: env('WHATSAPP_TEMPLATE_LANG', 'es_AR'),
      templates: {
        'passenger:confirmed': env('WHATSAPP_TEMPLATE_PASSENGER_CONFIRMED', 'viaje_confirmado_pasajero'),
        'driver:confirmed': env('WHATSAPP_TEMPLATE_DRIVER_CONFIRMED', 'viaje_confirmado_chofer'),
        'passenger:conflict': env('WHATSAPP_TEMPLATE_PASSENGER_CONFLICT', 'pago_horario_ocupado_pasajero'),
        'driver:conflict': env('WHATSAPP_TEMPLATE_DRIVER_CONFLICT', 'pago_horario_ocupado_chofer'),
      },
    },
    driverPhone: env('DRIVER_PHONE'),
    ...overrides,
  };

  cfg.demo = {
    maps: cfg.maps.provider === 'demo',
    payments: cfg.mercadopago.provider === 'demo',
    messaging: cfg.messaging.provider === 'demo',
  };
  cfg.demo.any = cfg.demo.maps || cfg.demo.payments || cfg.demo.messaging;
  return cfg;
}

export function validateConfig(cfg) {
  const problems = [];
  if (!cfg.databaseUrl) problems.push('DATABASE_URL');
  if (cfg.appEnv === 'production') {
    if (!cfg.sessionSecret || cfg.sessionSecret.length < 32) problems.push('SESSION_SECRET (32+ caracteres)');
    if (!cfg.driverPassword || cfg.driverPassword.length < 10) problems.push('DRIVER_PASSWORD (10+ caracteres)');
    if (!/^https:\/\//.test(cfg.publicUrl)) problems.push('PUBLIC_URL (https://…)');
    if (cfg.demo.maps) problems.push('MAPS_PROVIDER (osm o google)');
    if (cfg.demo.payments) problems.push('MP_CLIENT_ID y MP_CLIENT_SECRET (o MP_ACCESS_TOKEN)');
    if (cfg.demo.messaging) problems.push('WHATSAPP_TOKEN y WHATSAPP_PHONE_NUMBER_ID');
  }
  return problems;
}
