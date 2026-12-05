# Reservas de viajes privados

Aplicación web para que un pasajero (pensada primero para personas mayores con un celular común) reserve un viaje en auto **sin crear una cuenta**: elige día y hora, indica el recorrido, ve el precio final, paga con Mercado Pago y recibe la confirmación. El chofer tiene un **panel privado** con la agenda del día, el próximo pasajero, horarios de trabajo, bloqueos, viajes cargados por teléfono y la tarifa.

Supuesto inicial: **un chofer y un vehículo** (una sola agenda).

## Probarlo en 1 minuto (modo demostración)

Requisitos: Node.js 20.12 o más nuevo.

```bash
npm install
npm run dev
```

Abrí http://localhost:3000. Sin `DATABASE_URL`, `npm run dev` levanta un PostgreSQL embebido con los datos en `./.data/` (persisten entre arranques). Sin credenciales, mapas, pagos y mensajes funcionan en **modo demostración**, identificado con una franja amarilla en todas las pantallas.

### Como pasajero

1. En la portada tocá un día con ✓ y un horario “Libre”, y después **Seguir**.
2. Escribí direcciones de ejemplo y elegilas de la lista, por ejemplo:
   - “San Martín 100” → aparecen 4 localidades distintas (Quilmes, Morón, San Isidro, Lomas de Zamora).
   - “Hospital Italiano”, “Aeroparque”, “Ezeiza”, “Retiro”, “Cabildo”, “La Plata”.
   - “Mar del Plata” → viaje de ~5 h, sirve para ver “el viaje no entra” y los horarios alternativos.
   - “Av. Corrientes (sin número)” → muestra el error de dirección sin altura.
3. **Calcular el precio** → revisá y tocá **Pagar $… y reservar**.
4. Se abre el **simulador de Mercado Pago** con estas opciones: aprobado, pendiente, rechazado, “aprobado pero el pasajero cierra la página” y “aprobado con notificación repetida”.
   - Pendiente: la página muestra “Estamos verificando tu pago” y, solo en demo, botones para simular que se acredita o se rechaza.
   - Rechazado: “Reintentar el pago” abre un nuevo pago sin volver a cargar nada.

Para la demostración en demo, un celular que termina en `0000` simula un **envío fallido** de WhatsApp (para mostrar el reintento desde el panel).

### Como chofer

Entrá a http://localhost:3000/chofer — en demo la contraseña es `demo1234` (se define con `DRIVER_PASSWORD`).

- **Hoy**: próximo pasajero, botones para llamar, abrir el origen en el mapa y WhatsApp.
- **Agenda**: cualquier fecha.
- **Cargar viaje**: viajes acordados por teléfono (ocupan disponibilidad).
- **Horarios y bloqueos**: días/franjas habituales y bloqueos puntuales.
- **Tarifa y ajustes**: tarifa por km, margen entre viajes, intervalo de horarios, anticipación mínima, tiempo para pagar, nombre del servicio, celular para avisos.
- **Para revisar**: pagos aprobados con el horario ya ocupado, pagos duplicados o con importe distinto.
- **Mensajes**: avisos enviados/fallidos con botón **Reintentar envío**.

## Cómo funciona

| Tema | Implementación |
|---|---|
| Hora | Todo se calcula en `America/Argentina/Buenos_Aires`. |
| Precio | En el servidor: `km por calles (1 decimal) × tarifa por km`, redondeado al peso. Se guarda la cotización y la reserva copia km, tarifa y total: si el chofer cambia la tarifa, los viajes ya cotizados o reservados no cambian. |
| Disponibilidad | El calendario muestra horas de salida posibles. Con el recorrido conocido, se verifica que el viaje completo (`salida → llegada + margen`) entre en el horario de trabajo y no pise otros viajes ni bloqueos. Si no entra, se ofrecen horarios cercanos y se conservan las direcciones. Se vuelve a verificar justo antes de abrir el pago. |
| Superposición | Restricción de exclusión de PostgreSQL (`EXCLUDE USING gist (occupied WITH &&)` sobre viajes retenidos o confirmados): la **base de datos** impide dos viajes superpuestos aunque dos personas paguen a la vez. |
| Retención | Al tocar “Pagar” la franja queda retenida (15 min, configurable) y se muestra hasta qué hora. Vencida sin pago, se libera. La preferencia de Mercado Pago vence a la misma hora y se excluyen pagos en efectivo/cajero (tardan días). |
| Confirmación | Solo desde el servidor: webhook de Mercado Pago con firma `x-signature` validada → se consulta el pago en la API → se verifican estado, importe, moneda ARS y reserva (`external_reference`). Volver del checkout no confirma nada; si el pasajero cierra la página el webhook igual confirma. Si se pierde un webhook, al consultar el estado la app busca el pago en la API. |
| Pago tardío | Si llega aprobado con la retención vencida, se re-verifica la agenda. Si otra persona ya tomó la franja: la reserva queda “para revisar”, se avisa al chofer y al pasajero (otro horario o devolución). Nunca hay dos confirmaciones incompatibles. |
| Idempotencia | Pagos únicos por id de proveedor; avisos únicos por reserva + destinatario + tipo. Una notificación repetida no genera ni otra reserva ni otro aviso. |
| Avisos | Se guardan en la misma transacción que confirma el viaje y se envían después. Si falla el envío, la reserva sigue confirmada y se puede reintentar desde el panel sin duplicar. |
| Privacidad | El calendario público solo expone hora y estado. La página de cada reserva requiere un token secreto en el enlace. El panel usa cookie firmada `HttpOnly`/`SameSite=Strict` y limita intentos de contraseña. |
| Medios de pago | `PAYMENT_METHODS` lista los habilitados (hoy solo `mercadopago`); el público solo ve esos. Para sumar otro, se agrega un proveedor en `src/payments/` con la misma interfaz. |

### Estructura

```
src/
  server.js          arranque (migraciones, chequeo de configuración)
  app.js             rutas y seguridad HTTP
  availability.js    agenda, horarios, ajuste del viaje y sugerencias
  bookings.js        cotización, retención, pago, confirmación, conflictos
  payments/          mercadopago.js (real) y demo.js (simulado)
  maps/              google.js (real) y demo.js (direcciones de ejemplo)
  messaging/         WhatsApp Cloud API y demo
  routes/            público, chofer, demo
  migrations/        esquema SQL
public/              páginas sin paso de compilación (HTML + JS + CSS)
test/                pruebas automáticas (PostgreSQL real embebido)
test/e2e/            recorridos en navegador móvil (Playwright, Python)
```

## Cómo se calculan los turnos

El pasajero elige **día → recorrido → horario**. Los horarios que ve ya están calculados para su recorrido
(`src/schedule.js`). La hora elegida es la hora en que Nicolas tiene que estar en la dirección de búsqueda.
Un horario de la grilla (cada 30 minutos, configurable) se ofrece solo si:

1. **Llega a buscarlo:** fin del viaje anterior + margen operativo + manejo hasta el nuevo origen ≤ hora pedida.
   Si es el primero del día: inicio de la jornada + manejo desde la base de salida ≤ hora pedida.
2. **Llega al viaje siguiente:** hora pedida + duración del viaje + margen + manejo hasta la siguiente búsqueda
   ≤ hora de esa reserva.

Cada tiempo de manejo que da el mapa (con el pasajero y yendo a buscarlo) lleva un **colchón por contratiempos**:
+40 % con un mínimo de 5 minutos (configurable en Mi agenda). Un viaje de 25 minutos se calcula como 35; uno de
10, como 15. Los tiempos de los lugares de prueba ya son definitivos y no llevan colchón.

Además el viaje tiene que terminar dentro de la jornada y no puede pisar un bloqueo. Cuentan los viajes
confirmados (web y cargados a mano) y las retenciones de pago vigentes. Todo se calcula en minutos; la duración
es la real (un viaje de 10 minutos dura 10). El margen se aplica una vez por viaje y, junto con la base de salida,
se configura en **Mi agenda** (valor inicial: 5 minutos). El precio sigue siendo km del recorrido con pasajero ×
tarifa; el manejo vacío solo sirve para organizar la agenda.

Al pagar, el servidor vuelve a validar el viaje completo con un candado de agenda (`pg_advisory_xact_lock`):
dos pasajeros no pueden retener viajes incompatibles aunque hayan elegido horas distintas. Si no se puede calcular
un tramo de manejo, la página ofrece reintentar antes de pasar al pago. Si un viaje cargado a mano no tiene
ubicación en el mapa, se suponen 30 minutos de manejo hacia y desde ese viaje.

### Ejemplos de Ituzaingó (tiempos de prueba)

Fuera de producción, el buscador de direcciones ofrece lugares de prueba al escribir **"prueba"**. Entre ellos
se usan estos minutos fijos (`src/maps/test-places.js`); con cualquier otra dirección, el mapa real.

| Tramo | Minutos |
|---|---|
| Casa de Ana → Municipalidad (viaje de las 8:00) | 10 |
| Municipalidad → Pasajero cercano | 10 |
| Municipalidad → Pasajero lejano | 25 |
| Pasajero cercano → Hospital de Ituzaingó | 20 |
| Hospital de Ituzaingó → Estación Ituzaingó | 15 |
| Pasajero cercano → Club Ituzaingó | 15 |
| Club Ituzaingó → Estación Ituzaingó | 10 |
| Estación Ituzaingó → Plaza Villa Udaondo (viaje de las 9:00) | 10 |
| Cualquier otro par de lugares de prueba, incluida la base | 15 |

En el panel, **Mi agenda → Probar con ejemplos de Ituzaingó** carga los viajes de las 8:00 (y de las 9:00) en el
día elegido. Los cuatro casos también están en `test/turnos.test.js`.

## Caminos y peajes

Después de elegir origen y destino, el servidor pide al mapa (OSRM) hasta tres caminos con los nodos de
OpenStreetMap que atraviesa cada uno, y consulta en OpenStreetMap cuáles son cabinas de peaje (`barrier=toll_booth`).
Si el más rápido y una alternativa razonable se diferencian en el peaje (por ejemplo, Acceso Oeste con peaje y
calles internas sin peaje), el pasajero ve las dos opciones con su duración y su total; si no, sigue con la más rápida.

- Importe de cada opción = km de ese camino × tarifa + peajes que atraviesa (una vez por cruce).
- Las cabinas se agrupan en plazas, que aparecen solas en *Mi agenda → Peajes* la primera vez que se cotiza un camino
  que las cruza. OpenStreetMap no informa precios: Nicolas carga el importe por sentido (hacia Capital / hacia
  Provincia / ambos) y, si corresponde, por franja horaria (hora pico).
- Sin importe → «Peaje a confirmar»: esa opción no se puede pagar y se ofrece la que no tiene peaje.
- La reserva guarda el camino y el desglose (viaje, peajes, total). El importe enviado a Mercado Pago es ese total.
- Los horarios se calculan con la duración del camino elegido. Los traslados vacíos del chofer usan el camino más
  rápido y no se cobran al pasajero (su peaje queda pendiente de definición).
- Lugares de prueba: **Prueba · Ramos Mejía (estación)** → **Prueba · Ituzaingó Centro**: por autopista 27 min con
  «Prueba · Peaje Acceso Oeste» ($1.200), por calles internas 37 min sin peaje.

## Pasajeros, música y guía

- **Cantidad de pasajeros:** el pasajero tiene que elegirla antes de pagar (botones del 1 al máximo). El máximo se cambia en el panel, en "Tarifa y ajustes" → "Pasajeros como máximo por viaje" (por defecto, 4). El chofer la ve en cada viaje y en el aviso de viaje confirmado.
- **Playlist:** campo opcional para pegar el link que se copia con "Compartir" en Spotify, YouTube / YouTube Music, Apple Music, Deezer, SoundCloud, Tidal o Amazon Music. Se aceptan solo esos servicios. El chofer ve el botón "Playlist de …" en el viaje para abrirla.
- **Guía para pasajeros nuevos:** no se abre sola. La primera vez aparece una tarjeta chica sobre el calendario con "Ver cómo funciona" o "Saltar"; el botón "Ayuda" del encabezado la abre siempre. En el celular se ve en pantalla completa.

## Navegación con Waze y calles en mal estado

**Waze por tramo.** Cada viaje de la agenda tiene dos tramos: *1 · Buscar al pasajero* con «Ir a buscar al pasajero»
y *2 · Llevarlo al destino* con «Ir al destino». Los botones usan los enlaces HTTPS oficiales
(`https://www.waze.com/ul?ll=lat,lng&navigate=yes`, ver https://developers.google.com/waze/deeplinks), que abren la
app o, si no está instalada, Waze en el navegador. En iPhone (donde esos enlaces a veces abren la web de Waze, por
ejemplo desde el panel agregado a la pantalla de inicio) el botón abre la app directo con `waze://` y, si en 1,5 s no
se abrió, pasa a la web de Waze. Google Maps queda como alternativa debajo de cada botón.

- Tramo con pasajero: `avoid_tolls=true` si eligió el camino sin peaje; `false` si pagó la autopista. Junto al botón
  se ve el camino acordado y el importe cobrado («Por calles internas · Sin peaje · Cobrado $…»), aunque Waze
  sugiera otro recorrido por tránsito.
- Tramo para ir a buscarlo: preferencias de Nicolas en *Mi agenda → Navegación con Waze* (evitar peajes).
- Calles sin pavimentar: `avoid_trails=avoid_all` si Nicolas lo activa; `allow` si no.
- Si un viaje se cargó con la dirección escrita (sin ubicación exacta), el botón abre la búsqueda de Waze
  (`q=calle altura, localidad`) sin arrancar la navegación, para revisar el lugar antes de salir.

**Calles en mal estado** (*Mi agenda → Marcar tramo en mal estado*): desde una altura hasta otra de la misma calle,
qué tiene (pozos, muchas lomas de burro, calzada deteriorada) y una nota; se guarda la fecha y se puede quitar la
marca cuando lo reparen. Un camino *pasa por* el tramo si lo recorre en la dirección de la calle (cruzarlo en una
esquina no cuenta), según la geometría del recorrido que da el mapa.

- Al cotizar, si un camino pasa por un tramo marcado y hay otro viable del mismo tipo (con o sin peaje; hasta 50 %
  o 15 minutos más), al pasajero se le ofrece el otro, con sus km, duración, peajes, total y horarios.
- En *Cargar viaje* el chofer compara todos los caminos: duración, km, peaje, total y qué cuadras marcadas atraviesa.
- Limitaciones: el mapa gratuito (OSRM) no informa tránsito en vivo (los tiempos llevan el colchón por
  contratiempos; el tránsito real se ve en Waze), y la falta de marcas no significa que una calle esté en buen estado.

## Pruebas

```bash
npm test
```

19 pruebas con PostgreSQL real (embebido), entre ellas:

- reserva exitosa completa y que el calendario público no expone datos personales;
- **dos pasajeros superpuestos al mismo tiempo** (y seis a la vez para el mismo horario): solo uno retiene; inserción directa en la base rechazada por la restricción;
- **viaje demasiado largo** para el hueco y fuera del horario de trabajo, con alternativas que realmente se pueden reservar;
- **pago pendiente → rechazado → reintento → aprobado**;
- **notificación recibida 2 y 3 veces**: una sola reserva, un solo pago registrado, un solo aviso por destinatario; reintento de aviso fallido sin duplicar;
- retención vencida que libera la franja, pago tardío con franja ocupada (conflicto) y pago tardío con franja libre (confirma);
- Mercado Pago con API simulada: preferencia por el importe exacto, firma inválida rechazada, importe/moneda distintos, pago de otra reserva, notificación perdida, pago duplicado;
- cambio de tarifa que no altera viajes cotizados; direcciones imprecisas; panel protegido, viajes telefónicos, bloqueos, horarios y ajustes.

Recorridos en navegador (360 px, táctil, teclado, texto al 225 %), con la app corriendo en modo demo:

```bash
pip install playwright && playwright install chromium
BASE_URL=http://localhost:3000 python test/e2e/flujo_movil.py
BASE_URL=http://localhost:3000 python test/e2e/teclado_y_zoom.py
```

## Avisos al chofer: notificación web (gratis)

Cada viaje confirmado le llega al chofer como **notificación del navegador** en su celular, aunque tenga el panel cerrado. No necesita WhatsApp, Meta ni ninguna cuenta paga.

- **Android (Chrome):** entrar a `/chofer` y tocar **Activar avisos en este celular** → *Permitir*.
- **iPhone (iOS 16.4 o más nuevo):** abrir `/chofer` en Safari → *Compartir* → **Agregar a inicio**; abrir el panel desde ese ícono y tocar **Activar avisos**.
- Se pueden activar en varios dispositivos. Las claves (VAPID) se generan solas y quedan en la base de datos.
- Si un aviso no llega (por ejemplo, el celular dio de baja los permisos), queda en **Mensajes** con el botón *Reintentar envío*. Si además se configura WhatsApp, se usa como respaldo.

## Integraciones: qué funciona y qué hay que conectar

| Integración | Sin credenciales | Para conectarla |
|---|---|---|
| **Mercado Pago** (Checkout Pro) | Simulador propio que recorre el mismo procesamiento de servidor que el webhook real. | **Conectar Mercado Pago** (recomendado): la agencia tiene una aplicación en su cuenta (`MP_CLIENT_ID` en `render.yaml`, `MP_CLIENT_SECRET` en Render) con la *Redirect URL* `https://SU-DOMINIO/api/mercadopago/callback`. El cliente toca **Conectar Mercado Pago** en su panel (Hoy o Ajustes), entra con su usuario y autoriza: los pagos le entran a él. Los tokens se guardan cifrados y se renuevan solos. Alternativa para pruebas: `MP_ACCESS_TOKEN`. Webhook (evento **Pagos**) → `https://SU-DOMINIO/api/webhooks/mercadopago`; con `MP_WEBHOOK_SECRET` se validan las firmas. El aviso nunca se toma como prueba de pago: siempre se consulta el pago en la API. |
| **Mapas** | **Gratis, por defecto (`MAPS_PROVIDER=osm`)**: direcciones con altura de [Georef](https://www.argentina.gob.ar/georef) (solo alturas que existen, con su localidad; provincias en `SERVICE_PROVINCES`, por defecto CABA y Buenos Aires), lugares de OpenStreetMap (Photon), recorrido por calles con OSRM y mapa con Leaflet + OpenStreetMap. Los servidores públicos de Photon, OSRM y los mosaicos de OSM son de uso razonable: con mucho tráfico conviene un proveedor propio. `MAPS_PROVIDER=demo`: 22 direcciones de ejemplo. | Proyecto en Google Cloud con facturación, habilitar *Places API (New)* y *Routes API*, crear clave restringida a esas dos APIs → `GOOGLE_MAPS_API_KEY`. La clave solo se usa desde el servidor. |
| **WhatsApp** (Cloud API de Meta) | No sale ningún mensaje: el panel → *Mensajes* los muestra como **Simulado · no se envió** y dice qué falta. | Cuenta de WhatsApp Business verificada, número dedicado, token permanente (`WHATSAPP_TOKEN`), `WHATSAPP_PHONE_NUMBER_ID` y las 4 plantillas de abajo aprobadas por Meta. Para saber si llegó: webhook de la app de Meta → `https://SU-DOMINIO/api/webhooks/whatsapp` (campo *messages*), con `WHATSAPP_VERIFY_TOKEN` y `WHATSAPP_APP_SECRET`. |

**Estados de cada aviso** (panel → Mensajes): *Simulado* (demo, no salió), *Enviado · sin confirmación de entrega*
(WhatsApp o la notificación web lo aceptaron), *Entregado* (solo cuando WhatsApp confirma la entrega por el webhook),
*Falló* (con el motivo; se reintenta solo ese aviso, la reserva sigue confirmada). Al chofer se le avisa primero por
notificación web (celular con "Activar avisos"); si no tiene ninguno, por WhatsApp al celular cargado en Ajustes.
Al pasajero, al celular que cargó en la reserva (se le muestra antes de pagar).

### Plantillas de WhatsApp a aprobar (categoría “Utilidad”, idioma es_AR)

- `viaje_confirmado_pasajero`: «Tu viaje está confirmado. Código: {{1}}. Fecha: {{2}}. Te buscamos a las {{3}} h en {{4}}. Destino: {{5}}. Camino: {{6}}. Total abonado: {{7}}.»
- `viaje_confirmado_chofer`: «Tenés un viaje confirmado. Buscalo a las {{1}} h ({{2}}) en {{3}}. Destino: {{4}}. Camino: {{5}}. Pasajero: {{6}} ({{7}}). Total abonado: {{8}}. Código: {{9}}. Viajan: {{10}}.»
- `pago_horario_ocupado_pasajero`: «Recibimos tu pago de {{4}} (código {{1}}), pero el horario del {{2}} a las {{3}} h ya fue tomado. Nos vamos a comunicar para ofrecerte otro horario o devolverte el dinero.»
- `pago_horario_ocupado_chofer`: «Pago aprobado con horario ocupado. Código: {{1}}. Fecha: {{2}} {{3}} h. Importe: {{4}}. Pasajero: {{5}} (+{{6}}). Coordiná otro horario o la devolución.»

## Vista previa sin servidor

`node preview/build.mjs` genera `preview/dist/vista-previa.html`: la misma interfaz en un solo archivo, con un servidor simulado en el navegador (datos de ejemplo en memoria). Sirve para mostrarle el recorrido al cliente desde el celular sin desplegar nada. No reemplaza al servidor real: no guarda datos ni cobra.

## Despliegue

`render.yaml` define la app y la base en [Render](https://render.com) (Nuevo → *Blueprint* → este repositorio), en planes gratuitos y modo demo. Las credenciales se cargan después en *Environment*.

Publicada en https://reservas-viajes.onrender.com (panel: `/chofer`).

**Sin costo:**
- El plan gratuito de Render apaga la app tras 15 minutos sin visitas. `.github/workflows/mantener-activa.yml` la visita cada 10 minutos para que no se duerma (un servicio prendido todo el mes entra en las 750 horas gratuitas).
- La base gratuita de Render vence a los 30 días. Para no perder datos: crear un proyecto gratuito en [Neon](https://neon.com) (sin vencimiento, región AWS US East, la misma que Render) y pegar su cadena de conexión en Render → *Environment* → **`NEON_DATABASE_URL`**. Al reiniciar, la app usa Neon y, la primera vez, copia sola todos los datos desde la base anterior (`DATABASE_URL`); queda registrado en la tabla `db_copy_log` y nunca pisa una base que ya tenga reservas. La app no consulta la base cuando no hay uso, así que Neon puede dormirse y no gasta horas. Para producción: `APP_ENV=production`, `PUBLIC_URL=https://…`, `DRIVER_PASSWORD` (10+ caracteres) y todas las credenciales; si falta alguna, la app no arranca y dice cuál.

Funciona en cualquier servicio con Node 20+ y PostgreSQL 13+ (Railway, Fly.io, un VPS…): `npm install --omit=dev && npm start`. Las migraciones se aplican solas al arrancar.

## Datos que faltan para producción

1. **Nombre comercial**, teléfono de contacto y, si hay, logo/colores (hoy “Viajes Privados”, editable en el panel).
2. **Tarifa por km**, margen entre viajes, días y horarios de trabajo, anticipación mínima (hoy: $1.000/km, 15 min, lunes a sábado 8–20 h, 60 min).
3. **Mercado Pago**: cuenta del cliente, Access Token de producción y clave secreta del webhook.
4. **Google Maps**: proyecto con facturación y clave.
5. **WhatsApp**: confirmar el canal; cuenta Business verificada, número, token y plantillas aprobadas. Celular del chofer para los avisos.
6. **Dominio** y hosting (por ejemplo Render: plan web + PostgreSQL).
7. **Contraseña** del panel del chofer.
8. Política de **cancelación y devolución** (la app registra los conflictos; la devolución se hace hoy desde Mercado Pago).
9. Textos legales (términos y privacidad) si el cliente los requiere.
