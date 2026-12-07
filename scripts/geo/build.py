#!/usr/bin/env python3
"""Genera los datos del mapa de «Pareja» en public/geo/.

Uso:
  python3 scripts/geo/build.py RAW_DIR [--geonames cities5000.txt] [--out public/geo] [--mapshaper CMD]

RAW_DIR debe contener:
  ne_50m_admin_0_countries.geojson
  ne_10m_admin_1_states_provinces.geojson
  cities5000.txt (GeoNames; o pásalo con --geonames)

--mapshaper: comando de mapshaper (por defecto «npx -y mapshaper»), p. ej. una ruta a node_modules/.bin/mapshaper.

Salida (ver src/geo/types.ts):
  countries.json        TopoJSON, objeto `countries`, props {id,n,iso,lx,ly,lr,np,nr}
  adm/<A3>.json         TopoJSON por país, objeto `adm`, props {id,a,n,t,r?}
  cities/<A3>.json      [[geonameid, nombre, lon, lat, habitantes], …] (desc)
  cities-world.json     [[geonameid, nombre, a3, lon, lat, habitantes], …] (≥ 100.000, desc)
  ATTRIBUTION.txt
"""
import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict

# Países cuyas provincias se agrupan en comunidades/regiones (campo `region` de Natural Earth).
GROUPED = {'ESP', 'FRA', 'ITA', 'BEL'}
REGION_ES = {
    'Canary Is.': 'Canarias', 'Foral de Navarra': 'Navarra', 'Madrid': 'Comunidad de Madrid',
    'Valenciana': 'Comunidad Valenciana', 'Murcia': 'Región de Murcia',
    'Abruzzo': 'Abruzos', 'Emilia-Romagna': 'Emilia-Romaña', 'Friuli-Venezia Giulia': 'Friuli-Venecia Julia',
    'Lazio': 'Lacio', 'Lombardia': 'Lombardía', 'Marche': 'Marcas', 'Piemonte': 'Piamonte', 'Sardegna': 'Cerdeña',
    'Sicily': 'Sicilia', 'Trentino-Alto Adige': 'Trentino-Alto Adigio', 'Umbria': 'Umbría',
    "Valle d'Aosta": 'Valle de Aosta', 'Veneto': 'Véneto',
    'Capital Region': 'Bruselas-Capital', 'Flemish': 'Flandes', 'Walloon': 'Valonia',
    'Auvergne-Rhône-Alpes': 'Auvernia-Ródano-Alpes', 'Bourgogne-Franche-Comté': 'Borgoña-Franco Condado', 'Bretagne': 'Bretaña',
    'Centre-Val de Loire': 'Centro-Valle de Loira', 'Corse': 'Córcega', 'Grand Est': 'Gran Este', 'Guyane française': 'Guayana Francesa',
    'Hauts-de-France': 'Altos de Francia', 'Normandie': 'Normandía', 'Nouvelle-Aquitaine': 'Nueva Aquitania', 'Occitanie': 'Occitania',
    'Pays de la Loire': 'País del Loira', "Provence-Alpes-Côte-d'Azur": 'Provenza-Alpes-Costa Azul', 'Réunion': 'Reunión',
    'Île-de-France': 'Isla de Francia', 'Guadeloupe': 'Guadalupe', 'Martinique': 'Martinica',
}
# GeoNames: barrios, sitios históricos, abandonados… no son ciudades.
EXCLUDED_FCODES = {'PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH', 'PPLR'}

COUNTRIES_SIMPLIFY = '25%'
COUNTRIES_QUANT = 60000
ADM_PCT = 0.20            # porcentaje de vértices que se conservan por país…
ADM_MAX_VERTICES = 30000  # …pero como mucho estos (simplificación más fuerte en países enormes)
ADM_QUANT = 100000
WORLD_MIN_POP = 100000
# Códigos ISO de GeoNames sin país propio en Natural Earth 50m → país que los contiene.
ISO_FALLBACK = {'RE': 'FRA', 'YT': 'FRA', 'GP': 'FRA', 'MQ': 'FRA', 'GF': 'FRA', 'BQ': 'NLD', 'SJ': 'NOR',
                'TK': 'NZL', 'CC': 'AUS', 'CX': 'AUS', 'GI': 'GBR'}


def clean_iso(*vals):
    for v in vals:
        if v and v != '-99' and len(v) == 2:
            return v
    return ''


def count_vertices(g):
    if g['type'] == 'Polygon':
        return sum(len(r) for r in g['coordinates'])
    if g['type'] == 'MultiPolygon':
        return sum(len(r) for p in g['coordinates'] for r in p)
    return 0


def run_mapshaper(cmd, args):
    full = shlex.split(cmd) + args
    res = subprocess.run(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        sys.stderr.write(res.stderr)
        raise SystemExit('mapshaper falló: ' + ' '.join(full))


def write_json(path, data):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('raw')
    ap.add_argument('--geonames')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', '..', 'public', 'geo'))
    ap.add_argument('--mapshaper', default='npx -y mapshaper')
    a = ap.parse_args()

    raw = a.raw
    geonames = a.geonames or os.path.join(raw, 'cities5000.txt')
    out = os.path.abspath(a.out)
    with open(os.path.join(raw, 'ne_50m_admin_0_countries.geojson'), encoding='utf-8') as f:
        countries = json.load(f)
    with open(os.path.join(raw, 'ne_10m_admin_1_states_provinces.geojson'), encoding='utf-8') as f:
        admin1 = json.load(f)

    for sub in ('adm', 'cities'):
        shutil.rmtree(os.path.join(out, sub), ignore_errors=True)
        os.makedirs(os.path.join(out, sub), exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='scheura-geo-')

    # ---------- provincias por país ----------
    known = {f['properties']['ADM0_A3'] for f in countries['features']}
    by_country = defaultdict(list)
    for f in admin1['features']:
        p = f['properties']
        a3 = p['adm0_a3']
        if a3 not in known or not f.get('geometry'):
            continue
        props = {'id': p['adm1_code'], 'a': a3, 'n': p.get('name_es') or p.get('name') or '', 't': p.get('type_en') or ''}
        if a3 in GROUPED and p.get('region'):
            props['r'] = REGION_ES.get(p['region'], p['region'])
        by_country[a3].append({'type': 'Feature', 'properties': props, 'geometry': f['geometry']})

    np_count, nr_count = {}, {}
    adm_sizes = {}
    for a3, feats in sorted(by_country.items()):
        if len(feats) <= 1:
            continue
        np_count[a3] = len(feats)
        nr_count[a3] = len({x['properties']['r'] for x in feats if 'r' in x['properties']})
        verts = sum(count_vertices(x['geometry']) for x in feats)
        pct = min(ADM_PCT, ADM_MAX_VERTICES / max(verts, 1))
        src = os.path.join(tmp, f'adm-{a3}.geojson')
        write_json(src, {'type': 'FeatureCollection', 'features': feats})
        dst = os.path.join(out, 'adm', f'{a3}.json')
        run_mapshaper(a.mapshaper, [
            '-i', src, 'name=adm',
            '-simplify', f'{pct * 100:.3f}%', 'keep-shapes',
            '-o', dst, 'format=topojson', f'quantization={ADM_QUANT}',
        ])
        adm_sizes[a3] = os.path.getsize(dst)

    # ---------- países ----------
    iso_to_a3 = {}
    iso_eh_to_a3 = {}
    cfeats = []
    for f in countries['features']:
        p = f['properties']
        a3 = p['ADM0_A3']
        iso = clean_iso(p.get('ISO_A2'), p.get('ISO_A2_EH'))
        if clean_iso(p.get('ISO_A2')):
            iso_to_a3.setdefault(p['ISO_A2'], a3)
        elif iso:
            iso_eh_to_a3.setdefault(iso, a3)
        cfeats.append({'type': 'Feature', 'geometry': f['geometry'], 'properties': {
            'id': a3, 'n': p.get('NAME_ES') or p.get('NAME') or a3, 'iso': iso,
            'lx': round(p['LABEL_X'], 2), 'ly': round(p['LABEL_Y'], 2), 'lr': p.get('LABELRANK') or 9,
            'np': np_count.get(a3, 0), 'nr': nr_count.get(a3, 0),
        }})
    for k, v in iso_eh_to_a3.items():
        iso_to_a3.setdefault(k, v)
    for k, v in ISO_FALLBACK.items():
        iso_to_a3.setdefault(k, v)
    src = os.path.join(tmp, 'countries.geojson')
    write_json(src, {'type': 'FeatureCollection', 'features': cfeats})
    run_mapshaper(a.mapshaper, [
        '-i', src, 'name=countries',
        '-simplify', COUNTRIES_SIMPLIFY, 'keep-shapes',
        '-o', os.path.join(out, 'countries.json'), 'format=topojson', f'quantization={COUNTRIES_QUANT}',
    ])

    # ---------- ciudades ----------
    per = defaultdict(list)
    world = []
    unmapped = Counter()
    with open(geonames, encoding='utf-8') as f:
        for line in f:
            c = line.rstrip('\n').split('\t')
            if len(c) < 15 or c[7] in EXCLUDED_FCODES:
                continue
            a3 = iso_to_a3.get(c[8])
            if not a3:
                unmapped[c[8]] += 1
                continue
            gid, name = int(c[0]), c[1]
            lon, lat, pop = round(float(c[5]), 3), round(float(c[4]), 3), int(c[14] or 0)
            per[a3].append([gid, name, lon, lat, pop])
            if pop >= WORLD_MIN_POP:
                world.append([gid, name, a3, lon, lat, pop])
    for a3, lst in per.items():
        lst.sort(key=lambda x: (-x[4], x[0]))
        write_json(os.path.join(out, 'cities', f'{a3}.json'), lst)
    world.sort(key=lambda x: (-x[5], x[0]))
    write_json(os.path.join(out, 'cities-world.json'), world)

    with open(os.path.join(out, 'ATTRIBUTION.txt'), 'w', encoding='utf-8') as f:
        f.write(
            'Datos del mapa de Scheura\n\n'
            'Fronteras de países y provincias: Natural Earth (https://www.naturalearthdata.com), dominio público.\n'
            '  ne_50m_admin_0_countries, ne_10m_admin_1_states_provinces (simplificados).\n\n'
            'Ciudades: GeoNames (https://www.geonames.org), cities5000, licencia CC BY 4.0\n'
            '  (https://creativecommons.org/licenses/by/4.0/). Filtradas y recortadas.\n'
        )
    shutil.rmtree(tmp, ignore_errors=True)

    # ---------- resumen ----------
    total = sum(os.path.getsize(os.path.join(d, x)) for d, _, fs in os.walk(out) for x in fs)
    print(f'countries.json: {os.path.getsize(os.path.join(out, "countries.json")) / 1024:.0f} KB')
    print(f'adm: {len(adm_sizes)} países, {sum(adm_sizes.values()) / 1024 / 1024:.2f} MB; mayores:',
          ', '.join(f'{k} {v / 1024:.0f} KB' for k, v in sorted(adm_sizes.items(), key=lambda kv: -kv[1])[:5]))
    print(f'cities: {len(per)} países, {sum(len(v) for v in per.values())} ciudades; mundo: {len(world)}')
    skipped = sorted(k for k, v in by_country.items() if len(v) <= 1)
    print('sin provincias (≤1):', ', '.join(skipped) or '—')
    print('ISO2 sin país:', dict(unmapped.most_common()))
    print(f'total public/geo: {total / 1024 / 1024:.2f} MB')


if __name__ == '__main__':
    main()
