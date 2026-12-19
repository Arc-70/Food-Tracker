"""Builds data/usda.json from USDA FoodData Central JSON downloads.

USDA FoodData Central data is in the public domain (CC0 1.0).
Download from https://fdc.nal.usda.gov/download-datasets/ :
  - Foundation Foods (JSON)
  - SR Legacy (JSON)

Usage:
  python3 tools/build_usda.py <foundation.json> <sr_legacy.json> data/usda.json
"""
import json
import sys

# App nutrient key -> USDA nutrient numbers, first one present wins.
NUTRIENTS = [
    ('energy_kcal', ['208', '958', '957']),
    ('protein_g', ['203']),
    ('fat_g', ['204']),
    ('carbs_g', ['205', '1050']),
    ('fiber_g', ['291']),
    ('sodium_mg', ['307']),
    ('sugar_g', ['269', '269.3']),
    ('sat_fat_g', ['606']),
    ('trans_fat_g', ['605']),
    ('cholesterol_mg', ['601']),
    ('potassium_mg', ['306']),
    ('calcium_mg', ['301']),
    ('iron_mg', ['303']),
    ('vitamin_d_mcg', ['328']),
]


def portions(food):
    out = []
    for p in food.get('foodPortions') or []:
        grams = p.get('gramWeight')
        if not grams:
            continue
        unit = (p.get('measureUnit') or {}).get('name') or ''
        if unit in ('undetermined', 'RACC'):
            unit = ''
        amount = p.get('amount') or p.get('value') or 1
        amount = int(amount) if float(amount).is_integer() else round(amount, 2)
        text = ' '.join(x for x in [str(amount), unit, p.get('modifier') or p.get('portionDescription') or ''] if x).strip()
        if text in ('1', '') and (p.get('measureUnit') or {}).get('name') == 'RACC':
            text = 'serving (reference amount)'
        out.append([text[:60], round(grams, 1)])
    return out[:6]


def convert(food, dataset):
    found = {}
    for n in food.get('foodNutrients') or []:
        num = (n.get('nutrient') or {}).get('number')
        if num and n.get('amount') is not None:
            found.setdefault(num, n['amount'])
    row = [food['fdcId'], food['description'], (food.get('foodCategory') or {}).get('description', ''), dataset]
    for _, numbers in NUTRIENTS:
        v = next((found[x] for x in numbers if x in found), None)
        row.append(None if v is None else round(float(v), 2))
    row.append(portions(food))
    return row


def main(foundation_path, sr_path, out_path):
    rows = []
    for path, key, tag in [(foundation_path, 'FoundationFoods', 'F'), (sr_path, 'SRLegacyFoods', 'S')]:
        for food in json.load(open(path))[key]:
            row = convert(food, tag)
            if row[4] is None:  # no energy value: skip
                continue
            rows.append(row)
    rows.sort(key=lambda r: r[1].lower())
    out = {
        'source': 'USDA FoodData Central',
        'licence': 'Public domain (CC0 1.0)',
        'datasets': {'F': 'Foundation Foods ' + foundation_path.split('_')[-1].replace('.json', ''), 'S': 'SR Legacy 2018-04'},
        'fields': ['id', 'name', 'category', 'dataset'] + [k for k, _ in NUTRIENTS] + ['portions'],
        'foods': rows,
    }
    with open(out_path, 'w') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(rows)} foods -> {out_path}')


if __name__ == '__main__':
    main(*sys.argv[1:4])
