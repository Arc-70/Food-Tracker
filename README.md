# Food Label Maker

A phone web app that turns a food package's label (Thai, English or Chinese)
into a clean English **Nutrition Facts** image that MacroFactor's label scanner
can read from your gallery.

1. Photograph the nutrition table and ingredient list.
2. Gemini reads the label: it transcribes the numbers and translates the names.
3. You check what was read against the pack and fix anything wrong.
4. The app works out values per 100 g with plain arithmetic, and runs checks
   that use no AI (calories vs macros, salt % vs sodium, rounding on the pack).
5. The food is saved to your private GitHub repo.
6. Make the label image, save it, and pick it in MacroFactor.

## What it does with the numbers

- **Nutrition table on the pack:** scaled to 100 g. Packs round their numbers
  (e.g. calories to the nearest 5, grams to the nearest 1, anything under
  0.5 g printed as 0), so for tiny servings the app shows the range the real
  value could be in.
- **Ingredient percentages:** used for anything the table doesn't give (often
  fiber), or for everything when there's no table. Ingredients without a
  printed percentage share what's left, but never more than the ingredient
  listed before them. What 100 g of each ingredient contains is an AI estimate
  for now; a database checker (Thai Food Composition Table, USDA) is planned.
- **Missing values are never turned into 0.** A missing fiber or sodium value
  is flagged, and left off the label image until you fill it in.
- **The label image uses decimals** (e.g. `4.5g`, not rounded like a real
  label), so MacroFactor gets the exact values.

## Setup

### 1. Open the app on your phone

The app is static files, hosted on GitHub Pages. In Chrome on Android, open the
Pages address, then use the menu's **Add to Home screen** (or **Install app**).

### 2. Gemini API key

Get a free key at <https://aistudio.google.com/apikey> (no card needed) and
paste it in **Settings**. Tap **Load models** to pick the recommended model.
A Google One / Google AI Pro subscription doesn't change the API's free-tier
limits; at a handful of scans a day you're unlikely to hit them.

### 3. Private GitHub repo for the library

Keep the library in a **separate private repo** (e.g. `food-library`). This app's
repo is public, so anything saved here would be public.

Make a fine-grained token at
<https://github.com/settings/personal-access-tokens/new>:

- **Repository access:** Only select repositories → your library repo
- **Repository permissions → Contents:** Read and write (nothing else)
- Set an expiry

Paste the owner, repo name and token in **Settings**, then tap
**Test connection**. The token is kept on your phone only.

## Library format (in the data repo)

```
foods/<id>.json        one file per food; the source of truth
photos/<id>/<n>.jpg    label photos (optional, on by default)
library.csv            every food in one table, rewritten on each save
```

Each food stores values per 100 g, its serving sizes in grams, where each value
came from (`label`, `ingredients` or `manual`), the nutrition table as printed,
the ingredient list with percentages, and the check results. See
[`js/schema.js`](js/schema.js) for the full record. Column names in
`library.csv` follow MacroFactor's style and should be checked against a real
MacroFactor export.

The app keeps a local copy so it opens instantly and works without signal;
saves made offline are sent the next time it syncs.

## Development

No build step. Serve the folder and open it:

```bash
npm run serve
```

Run the tests (the arithmetic and checks, using the two example labels in
`tests/fixtures/`):

```bash
npm test
```

## Files

| File | What it does |
|---|---|
| `js/app.js` | Screens: new food, review, library, food, label image, settings |
| `js/gemini.js` | Prompt and call to Gemini; cleans up its answer |
| `js/nutrition.js` | All arithmetic and checks (no AI) |
| `js/label.js` | Draws the Nutrition Facts image and the front card |
| `js/github.js` | Reads and commits files in the data repo |
| `js/store.js` | Local copy, offline queue, sync, CSV |
| `js/schema.js` | Food record format and nutrient list |
| `sw.js` | Offline support |
