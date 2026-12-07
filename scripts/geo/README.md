# Datos del mapa (public/geo)

`build.py` genera los ficheros estáticos que usa `src/geo/geo.ts` (contrato en `src/geo/types.ts`).

## Fuentes

- Natural Earth (dominio público): `ne_50m_admin_0_countries.geojson`, `ne_10m_admin_1_states_provinces.geojson`
  (https://github.com/nvkelso/natural-earth-vector/tree/master/geojson)
- GeoNames `cities5000.txt` (CC BY 4.0): https://download.geonames.org/export/dump/cities5000.zip

## Uso

```sh
python3 scripts/geo/build.py RAW_DIR \
  --geonames path/to/cities5000.txt \    # por defecto RAW_DIR/cities5000.txt
  --mapshaper path/to/mapshaper \        # por defecto "npx -y mapshaper"
  --out public/geo                       # por defecto
```

Requiere Python 3 y Node (mapshaper). Reescribe `public/geo/adm/` y `public/geo/cities/` por completo.

## Qué hace

- `countries.json`: países 50m, simplificados al 25 % (keep-shapes), quantization 60000. Lleva `np` (nº de
  provincias) y `nr` (nº de comunidades/regiones).
- `adm/<A3>.json`: provincias 10m de cada país, al 20 % de vértices (máx. 30 000 por país; Rusia, Canadá… se
  simplifican más). Solo países con más de una provincia. Comunidades/regiones (`r`) solo para ESP, FRA, ITA, BEL,
  con nombres en español (`REGION_ES`).
- `cities/<A3>.json` y `cities-world.json` (≥ 100 000 hab.): sin barrios ni sitios históricos (PPLX, PPLH, PPLQ,
  PPLW, PPLCH, PPLR). ISO2 → A3 con los ISO de los países (más `ISO_FALLBACK` para territorios como Reunión).
