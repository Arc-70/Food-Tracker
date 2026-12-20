# Food Tracker

A phone web app for logging food and estimating your energy expenditure, with
your data kept in your own private GitHub repo. It has two parts:

- **Tracker:** a daily food log, weigh-ins, targets, and an adaptive
  expenditure estimate (see [the algorithm](#expenditure)). Search your own
  foods, USDA and Japan's food composition table, or quick-add numbers.
- **Screens:** Dashboard (week of macros, expenditure, weight, habits, today's
  nutrients), Food log (week strip and an hour-by-hour log), **+** (food,
  barcode, quick add, weigh-in, label scan), Strategy (goals, macro programs,
  weekly check-ins), More (your foods, label scanner, settings,
  theme). Dark theme by default; light or "follow the phone" in More.
- **Label maker:** turns a food package's label (Thai, English or Chinese)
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
- Expiry: your choice. If it expires, the app shows a red banner; make a new
  one the same way.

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

```
log/YYYY-MM.json         one file per month: entries, weigh-ins, "not fully logged" marks
settings/profile.json    targets, profile, where the expenditure estimate starts
history/macrofactor.json MacroFactor's own expenditure and trend, from the import
```

The app keeps a local copy so it opens instantly and works without signal.
Changes are sent to GitHub a couple of seconds after you make them, and again
when the app is put in the background.

### Two devices at once

Every diary entry has its own ID and an `updated_at` time. When two devices
change the same month, the app merges entry by entry instead of overwriting the
file: both entries are kept, the newer edit of the same entry wins, and a
deletion is kept as a marker so it can't come back. If GitHub says the file
changed meanwhile, the app re-reads it and merges again.

### Not losing changes

- The app asks the browser to keep its storage (so Chrome doesn't clear it to
  free space).
- A banner shows changes that haven't reached GitHub yet, with **Try now**.
- If GitHub rejects the token, a red banner says so on every screen.
- Every save is a commit, so any mistake can be undone from the repo history.

## Expenditure

The estimate follows `Expenditure_Formula_Spec` (an adaptive TDEE model):

- Weight trend: exponential smoothing of weigh-ins (α = 0.21).
- Each day, the last 7 days' average intake and the trend's change
  (3,360 kcal per kg) give a raw estimate; the expenditure moves 1.15% of the
  way towards it.
- **Only logged days count.** A day with no entries, or marked "not fully
  logged", is skipped. With fewer than 3 logged days in the window, the
  estimate holds still.
- It starts from MacroFactor's first expenditure value if you import your
  history, otherwise from Mifflin-St Jeor (or Cunningham) × activity.

Checked against a real MacroFactor export: over 203 days the median difference
from MacroFactor's own number was about 4 kcal a day.

**Imported days:** MacroFactor's export has daily totals, not individual foods,
so imported days show as one "imported total" entry. If you log a day here that
is also in the export, both count.

## Strategy

Follows MacroFactor's published rules (its help centre), with the user's own
program as a check: from 1,669 kcal expenditure, a 0.52%/week loss goal from
59.09 kg, Balanced and Moderate protein at 161 cm, the maths gives 1,331 kcal,
118 P, 44 F, 115 C against MacroFactor's 1,329 / 118 / 44 / 114. Given
MacroFactor's 1,329 kcal, the macros match exactly (`tests/strategy.test.mjs`).

- **Goals:** lose, maintain or gain. The rate is a % of body weight per week,
  so the kg amount shrinks as weight changes. Calories = expenditure ± rate ×
  7,700 kcal/kg ÷ 7. Maintain: expenditure within 0.7 kg of the goal weight,
  otherwise a 0.15%/week nudge back. Start and end weights are the trend
  weight on those days. Goal history, edit, reopen previous.
- **Programs:** Coached (diet type, calorie floor, training, weekly shifting,
  protein level), Collaborative (your protein, carb/fat split and shifts; no
  floor), Manual (your numbers, never changed). Targets can differ by weekday;
  the food log and dashboard use each day's target.
- **Coached macros:** protein first, then fat and carbs. Fat never under
  (height − 150) × 0.5 + 30 g. Balanced: fat 30% of calories. Low-carb: carbs
  ≤ 30% of calories and ≤ 200 g. The weekly total stays fixed when shifting.
- **Check-in:** weekly on a day you choose. Flags partly logged and unlogged
  days (you can mark a fast as 0 kcal), checks your weigh-ins, then proposes new
  targets. Goal changes apply in full; expenditure changes move halfway, so a
  week of water weight doesn't swing your calories. A new program starts
  straight from the current expenditure.
- **Trend weight for goals:** MacroFactor's own trend from the import, then
  continued with new weigh-ins. MacroFactor's trend fills gaps using later
  weigh-ins, so it can differ from the expenditure formula's trend, which
  never looks ahead.
- **Estimates** (MacroFactor doesn't publish these): protein per level
  (1.6 / 2.0 / 2.2 / 2.6 g/kg with lifting; ×0.9 cardio only, ×0.8 none), the
  low-fat (20% fat) and keto (25 g carbs) splits, coached shifts (+10%), the
  Low floor (800 kcal), the rate bands, and the check-in step (50%). All in
  `js/strategy.js`.

## Food databases

| Source | How | Licence |
|---|---|---|
| USDA FoodData Central (Foundation + SR Legacy, 8,167 foods) | Bundled: `data/usda.json`, built by `tools/build_usda.py` | Public domain (CC0) |
| Japan, MEXT Standard Tables 2020 (8th ed.), 2023 supplement (2,538 foods) | Bundled: `data/mext.json`, built by `tools/build_mext.py` | Numeric data, free to use per MEXT's site terms; credited as processed |
| Thai Food Composition Database (INMU, Mahidol University) | Link out, then enter by hand | All rights reserved; no download or API |
| Open Food Facts (packaged foods, barcodes) | Live: barcode lookup and on-demand search | ODbL, © Open Food Facts contributors |
| FatSecret | Not included | See below |

The databases download the first time you search them (about 360 KB and
100 KB compressed) and are then kept for offline use.

Japan's table: English names come from the 2015 English edition, matched by
food number; foods added later keep their Japanese name (you can search in
Japanese). Carbohydrate is "by difference" (includes fiber, like a label's
total carbohydrate). Sugars and saturated fat are in separate MEXT volumes and
are left empty.

**Open Food Facts:** type or scan a barcode on Add food (Chrome on Android
reads it from the camera; elsewhere you type the number). Your own foods are
checked first, so a product you've saved never needs the internet. Name
searches only go to Open Food Facts when you ask (it allows about 10 searches a
minute). Anyone can edit it, so **Check it against the pack and save to My
foods** opens the values in the label checker (calories vs macros, missing
fiber or sodium) before saving, with the barcode. Drinks are per 100 ml and
used as grams.

**Thai FCD:** the site is marked "all rights reserved", has no download or
API, and doesn't allow other websites to query it. The app links to its search
page; enter what you find as a new food (per 100 g) and it's saved in your
library.

**FatSecret** can't be used from this app as it stands:

1. Its API only gives access tokens to servers at IP addresses you register,
   and doesn't allow calls from a web page. It would need a small server with a
   fixed IP holding the secret.
2. Its terms say nutrition values may not be stored for more than 24 hours
   (only IDs). This app keeps each entry's values in your GitHub history, so
   every FatSecret entry would have to be fetched again whenever it's read.
3. Barcode lookup is a paid (Premier) feature.

## Development

No build step. Serve the folder and open it:

```bash
npm run serve
```

Run the tests (label arithmetic with the two example labels in
`tests/fixtures/`, the expenditure algorithm against the spec's worked example,
diary merging, and the MacroFactor import):

```bash
npm test
```

## Files

| File | What it does |
|---|---|
| `js/app.js` | Router; label maker screens: scan, review, library, food, label image, settings |
| `js/tracker.js` | Tracker screens: food log, add food, quick add, insights, tracker settings |
| `js/home.js` | Dashboard, More, the + menu, theme |
| `js/strategy.js` | Goal, program and check-in maths |
| `js/strategyui.js` | Strategy screens: goals, program wizard, check-in |
| `js/diary.js` | Month files, entries, merging, day totals, weigh-in checks |
| `js/expenditure.js` | Weight trend and expenditure algorithm |
| `js/insights.js` | Runs the algorithm over your log |
| `js/mfimport.js`, `js/xlsx.js` | MacroFactor export import |
| `js/sources.js`, `js/databases.js`, `js/off.js` | Food search: your foods, USDA, Japan, Open Food Facts and barcodes |
| `js/charts.js` | Expenditure and weight charts |
| `js/ctx.js` | Settings, sync scheduling, status banners |
| `js/gemini.js` | Prompt and call to Gemini; cleans up its answer |
| `js/nutrition.js` | All arithmetic and checks (no AI) |
| `js/label.js` | Draws the Nutrition Facts image and the front card |
| `js/github.js` | Reads and commits files in the data repo |
| `js/store.js` | Local copy, offline queue, sync, CSV |
| `js/schema.js` | Food record format and nutrient list |
| `sw.js` | Offline support |
