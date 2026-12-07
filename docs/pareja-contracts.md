# Pareja — contratos entre módulos

Prototipo aprobado (referencia visual y de comportamiento):
`/private/tmp/claude-501/-Users-markelalvaradogarin-Documents-ProyectosPersonales-SCHEURA/fce44df8-debf-4120-af45-df47bb38730a/scratchpad/pareja/index.html`

Tipos: `src/geo/types.ts` y `src/couple/types.ts`.

## src/geo/geo.ts (datos del mapa)

```ts
loadWorld(): Promise<World>                                   // cacheado
loadCountry(a3: string): Promise<CountryDetail | null>        // cacheado; null si el país no tiene fichero (np === 0)
loadWorldCities(): Promise<City[]>                            // cacheado; ciudades ≥ 100.000 hab. de todo el mundo
citiesIn(detail: CountryDetail, feature: AdmFeature | RegionFeature | null, max?: number): City[]
                                                              // ciudades dentro del polígono (null = todo el país), por habitantes; cacheado por id
locate(detail: CountryDetail, lon: number, lat: number): { p?: string; r?: string }   // provincia (adm id) y región
countryAt(world: World, lon: number, lat: number): string | undefined                // ADM0_A3 del punto
regionWord(a3: string): string          // 'Comunidad' (ESP) · 'Región' (FRA, ITA, BEL) · 'Región'
regionWordPlural(a3: string): string    // 'sus comunidades' · 'sus regiones'
admTypeEs(t: string): string            // 'Province' → 'Provincia', 'State' → 'Estado'…
flag(iso: string): string               // emoji de bandera ('🌍' si no hay)
cityName(name: string): string          // nombre en español para las ciudades conocidas (Rome → Roma…)
boundsMain(f: Feature, path: GeoPath): [[number, number], [number, number]]   // ignora territorios lejanos pequeños
```

## src/couple/repo.ts (datos compartidos + sincronización)

```ts
type PlaceBase = Pick<Place, 'id' | 'kind' | 'name'> & Partial<Pick<Place, 'a3' | 'r' | 'p' | 'lon' | 'lat'>>;

useCouple(): CoupleState
createCouple(myName: string): Promise<string>        // devuelve el código formateado XXXXX-XXXXX-XXXXX-XXXXX
joinCouple(code: string, myName: string): Promise<void>   // lanza Error con mensaje en español si el código no existe
leaveCouple(): Promise<void>
startCoupleLoop(): () => void                         // se llama una vez al arrancar la app
useCoupleLive(): void                                 // mientras está montado, sincroniza cada ~3 s (pantalla del mapa / inicio de Pareja)

usePlaces(): Place[] | undefined
useTodos(): PlaceTodo[] | undefined
useActivity(limit?: number): Activity[] | undefined   // más reciente primero
useMembers(): Member[] | undefined
myMemberId(): string | undefined                      // síncrono (cacheado tras cargar)

savePlace(base: PlaceBase, patch: Partial<Place>, activity?: string): Promise<void>  // upsert; activity = texto sin nombre
removePlace(id: string): Promise<void>               // borra el sitio y sus cosas que hacer (pines)
addTodo(base: PlaceBase, text: string): Promise<void> // crea el sitio si no existe (status 'wish'); registra actividad
toggleTodo(todoId: string): Promise<void>            // registra actividad al completar
deleteTodo(todoId: string): Promise<void>
setPresence(p: { viewing?: { id: string; name: string } | null; typing?: string | null }): void  // con throttle
usePartnerPresence(): Presence | undefined            // solo si es reciente (< 90 s)
onPartnerActivity(cb: (a: Activity, who: Member) => void): () => void   // actividad nueva de la pareja llegada por sync
```
