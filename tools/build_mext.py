"""Builds data/mext.json from Japan's Standard Tables of Food Composition.

Source: Ministry of Education, Culture, Sports, Science and Technology (MEXT),
"Standard Tables of Food Composition in Japan 2020 (Eighth Revised Edition)",
2023 supplement, chapter 2 data table:
  https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html
MEXT's site terms say numeric data is not subject to copyright and can be used
freely; we credit the source and note that it was processed.

English names come from the 2015 (7th edition) English tables by food number:
  https://www.mext.go.jp/en/policy/science_technology/policy/title01/detail01/1374030.htm
Foods added after 2015 keep only their Japanese name.

Usage:
  python3 tools/build_mext.py <2023-main.xlsx> <out.json> <english-2015.xlsx> [<english-2016-supplement.xlsx> ...]
"""
import json
import re
import sys

import openpyxl

# App nutrient key -> column in the 2023 main table, first number present wins.
# Columns follow the component identifiers in row 12 of the sheet.
COLS = {
    'energy_kcal': [6],        # ENERC_KCAL
    'protein_g': [9, 8],       # PROT- (nitrogen x factor), else PROTCAA
    'fat_g': [12, 10],         # FAT- (total lipid), else FATNLEA
    'carbs_g': [20],           # CHOCDF- (by difference, includes fiber: like a label's total carbohydrate)
    'fiber_g': [18],           # FIB-
    'sodium_mg': [23],         # NA
    'sugar_g': [],             # not in the main table
    'sat_fat_g': [],           # in the separate fatty acid volume
    'trans_fat_g': [],
    'cholesterol_mg': [11],    # CHOLE
    'potassium_mg': [24],      # K
    'calcium_mg': [25],        # CA
    'iron_mg': [28],           # FE
    'vitamin_d_mcg': [43],     # VITD
}

GROUPS = {
    '01': 'Cereals', '02': 'Potatoes and starches', '03': 'Sugars and sweeteners',
    '04': 'Pulses', '05': 'Nuts and seeds', '06': 'Vegetables', '07': 'Fruits',
    '08': 'Mushrooms', '09': 'Algae', '10': 'Fish and shellfish', '11': 'Meat',
    '12': 'Eggs', '13': 'Milk and milk products', '14': 'Fats and oils',
    '15': 'Confectionery', '16': 'Beverages', '17': 'Seasonings and spices',
    '18': 'Prepared foods',
}


def number(v):
    """'(11.3)' is an estimate, 'Tr' is a trace, '-' is not measured."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return round(float(v), 2)
    s = str(v).strip().strip('()').rstrip('†*').strip()
    if s in ('Tr',):
        return 0.0
    if s in ('', '-', '—'):
        return None
    try:
        return round(float(s), 2)
    except ValueError:
        return None


def clean_en(name):
    name = str(name).split('\n')[0]
    name = re.sub(r'\s+', ' ', name.replace('*', '')).strip()
    return name


def clean_ja(name):
    name = str(name).replace('\u3000', ' ')
    return re.sub(r'\s+', ' ', name).strip()


def english_names(paths):
    names = {}
    for path in paths:
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        for ws in wb.worksheets:
            for r in ws.iter_rows(min_row=9, values_only=True):
                if len(r) > 3 and r[1] and r[3] and re.match(r'^\d{5}$', str(r[1])):
                    names.setdefault(str(r[1]), clean_en(r[3]))
    return names


def main(main_path, out_path, *english_paths):
    en = english_names(english_paths)
    wb = openpyxl.load_workbook(main_path, read_only=True, data_only=True)
    rows = list(wb['表全体'].iter_rows(values_only=True))
    ids = rows[11]
    assert ids[6] == 'ENERC_KCAL' and ids[23] == 'NA' and ids[18] == 'FIB-', 'unexpected column layout'
    out = []
    for r in rows[12:]:
        code = r[1]
        if not code or not re.match(r'^\d{5}$', str(code)):
            continue
        ja = clean_ja(r[3])
        row = [code, en.get(code) or ja, GROUPS.get(str(r[0]), ''), ja]
        for key, cols in COLS.items():
            row.append(next((number(r[c]) for c in cols if number(r[c]) is not None), None))
        if row[4] is None:
            continue
        out.append(row)
    out.sort(key=lambda x: x[0])
    data = {
        'source': 'Standard Tables of Food Composition in Japan 2020 (8th ed.), 2023 supplement, MEXT',
        'source_url': 'https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html',
        'licence': 'Numeric data, free to use per the MEXT website terms. Processed (renamed columns, English names from the 2015 tables).',
        'fields': ['id', 'name', 'category', 'name_ja'] + list(COLS) ,
        'foods': out,
    }
    with open(out_path, 'w') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    named = sum(1 for x in out if x[1] != x[3])
    print(f'{len(out)} foods ({named} with English names) -> {out_path}')


if __name__ == '__main__':
    main(*sys.argv[1:])
