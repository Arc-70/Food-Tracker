// Draws a US-style "Nutrition Facts" panel and a simple front-of-pack card
// on a canvas, so MacroFactor's label scanner can read them from the gallery.
//
// Values are printed with decimals instead of being rounded the way real
// labels are, so nothing is lost when MacroFactor scales them.

const FONT = 'Helvetica, Arial, Roboto, "Noto Sans", sans-serif';
const THAI_FONT = '"Noto Sans Thai", "Noto Sans", Roboto, sans-serif';

// FDA daily values (2016 rule), used for the % column like a real label.
const DV = {
  fat_g: 78, sat_fat_g: 20, cholesterol_mg: 300, sodium_mg: 2300,
  carbs_g: 275, fiber_g: 28, vitamin_d_mcg: 20, calcium_mg: 1300,
  iron_mg: 18, potassium_mg: 4700,
};

function amount(v, unit) {
  if (unit === 'kcal' || unit === 'mg') return `${Math.round(v)}${unit === 'mg' ? 'mg' : ''}`;
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}${unit}`;
}

// Builds the label's rows for a given serving.
export function labelRows(per100, grams) {
  const f = grams / 100;
  const v = k => (per100[k] === null || per100[k] === undefined ? null : per100[k] * f);
  const dv = k => (DV[k] && v(k) !== null ? `${Math.round((v(k) / DV[k]) * 100)}%` : '');
  const rows = [];
  const row = (key, name, unit, { indent = false, bold = true, prefix = '' } = {}) => {
    if (v(key) === null) return;
    rows.push({ key, name, value: prefix + amount(v(key), unit), dv: dv(key), indent, bold });
  };
  row('fat_g', 'Total Fat', 'g');
  row('sat_fat_g', 'Saturated Fat', 'g', { indent: true, bold: false });
  row('trans_fat_g', 'Trans Fat', 'g', { indent: true, bold: false });
  row('cholesterol_mg', 'Cholesterol', 'mg');
  row('sodium_mg', 'Sodium', 'mg');
  row('carbs_g', 'Total Carbohydrate', 'g');
  row('fiber_g', 'Dietary Fiber', 'g', { indent: true, bold: false });
  row('sugar_g', 'Total Sugars', 'g', { indent: true, bold: false });
  row('protein_g', 'Protein', 'g');
  const extra = [];
  const xrow = (key, name, unit) => {
    if (v(key) === null) return;
    extra.push({ key, name, value: amount(v(key), unit), dv: dv(key), indent: false, bold: false });
  };
  xrow('vitamin_d_mcg', 'Vitamin D', 'mcg');
  xrow('calcium_mg', 'Calcium', 'mg');
  xrow('iron_mg', 'Iron', 'mg');
  xrow('potassium_mg', 'Potassium', 'mg');
  const kcal = v('energy_kcal');
  return { rows, extra, calories: kcal === null ? null : Math.round(kcal) };
}

function wrapText(ctx, text, maxWidth) {
  const words = text.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

// Renders the nutrition panel. `serving` is { label, grams }.
export function drawNutritionLabel(canvas, per100, serving, scale = 2) {
  const { rows, extra, calories } = labelRows(per100, serving.grams);
  const servingText = serving.label && serving.label !== '100 g'
    ? `${serving.label} (${amount(serving.grams, 'g')})`
    : amount(serving.grams, 'g');

  const M = 40;          // white margin around the box
  const W = 420;         // label width
  const P = 10;          // padding inside the box
  const inner = W - 2 * P;

  const ops = [];
  let y = P;
  const text = (str, x, size, weight, align = 'left', font = FONT) => ops.push({ t: 'text', str, x, y, size, weight, align, font });
  const bar = h => { ops.push({ t: 'bar', y, h }); y += h; };

  y += 40; text('Nutrition Facts', 0, 42, 900); y += 8;
  bar(1);
  y += 24; text('Serving size', 0, 19, 700); text(servingText, inner, 19, 700, 'right'); y += 6;
  bar(11);
  y += 18; text('Amount per serving', 0, 14, 700); y += 2;
  y += 34; text('Calories', 0, 32, 900);
  text(calories === null ? '—' : String(calories), inner, 42, 900, 'right'); y += 6;
  bar(6);
  y += 18; text('% Daily Value*', inner, 14, 700, 'right'); y += 5;
  const drawRow = r => {
    bar(1);
    y += 19;
    const x = r.indent ? 18 : 0;
    ops.push({ t: 'row', y, x, name: r.name, value: r.value, bold: r.bold });
    if (r.dv) text(r.dv, inner, 15, 700, 'right');
    y += 6;
  };
  rows.forEach(drawRow);
  if (extra.length) {
    bar(11);
    extra.forEach((r, i) => { if (i > 0) bar(1); else y += 0; y += 19; ops.push({ t: 'row', y, x: 0, name: r.name, value: r.value, bold: false }); if (r.dv) text(r.dv, inner, 15, 400, 'right'); y += 6; });
  }
  bar(6);
  const foot = '* The % Daily Value (DV) tells you how much a nutrient in a serving of food contributes to a daily diet. 2,000 calories a day is used for general nutrition advice.';
  ops.push({ t: 'foot', y: y + 4, str: foot });

  // Measure the footnote to know the final height.
  const mctx = canvas.getContext('2d');
  mctx.font = `400 12px ${FONT}`;
  const footLines = wrapText(mctx, foot, inner);
  y += 4 + footLines.length * 15 + P;

  const H = y;
  canvas.width = (W + 2 * M) * scale;
  canvas.height = (H + 2 * M) * scale;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W + 2 * M, H + 2 * M);
  ctx.translate(M, M);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, W, H);
  ctx.translate(P, 0);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'alphabetic';

  for (const op of ops) {
    if (op.t === 'bar') {
      ctx.fillRect(0, op.y, inner, op.h);
    } else if (op.t === 'text') {
      ctx.font = `${op.weight} ${op.size}px ${op.font}`;
      ctx.textAlign = op.align;
      ctx.fillText(op.str, op.x, op.y);
    } else if (op.t === 'row') {
      ctx.textAlign = 'left';
      ctx.font = `${op.bold ? 700 : 400} 15px ${FONT}`;
      ctx.fillText(op.name, op.x, op.y);
      const w = ctx.measureText(op.name + ' ').width;
      ctx.font = `400 15px ${FONT}`;
      ctx.fillText(op.value, op.x + w, op.y);
    } else if (op.t === 'foot') {
      ctx.textAlign = 'left';
      ctx.font = `400 12px ${FONT}`;
      footLines.forEach((line, i) => ctx.fillText(line, 0, op.y + 12 + i * 15));
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

// A plain "front of pack" card with the name, for MacroFactor's front photo.
export function drawFrontCard(canvas, food, scale = 2) {
  const S = 540;
  canvas.width = S * scale;
  canvas.height = S * scale;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, S, S);
  ctx.fillStyle = '#111';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const max = S - 80;

  const blocks = [];
  if (food.brand) blocks.push({ str: food.brand.toUpperCase(), size: 26, weight: 700, font: FONT, color: '#555' });
  blocks.push({ str: food.name || 'Unnamed food', size: 44, weight: 800, font: FONT, color: '#111' });
  if (food.name_original && food.name_original !== food.name) blocks.push({ str: food.name_original, size: 26, weight: 400, font: THAI_FONT, color: '#333' });
  if (food.net_weight_g) blocks.push({ str: `Net weight ${Math.round(food.net_weight_g)} g`, size: 22, weight: 400, font: FONT, color: '#555' });

  const laid = blocks.map(b => {
    ctx.font = `${b.weight} ${b.size}px ${b.font}`;
    return { ...b, lines: wrapText(ctx, b.str, max) };
  });
  const gap = 18;
  const total = laid.reduce((s, b) => s + b.lines.length * b.size * 1.2, 0) + gap * (laid.length - 1);
  let y = (S - total) / 2;
  for (const b of laid) {
    ctx.font = `${b.weight} ${b.size}px ${b.font}`;
    ctx.fillStyle = b.color;
    for (const line of b.lines) {
      y += b.size * 1.2;
      ctx.fillText(line, S / 2, y - b.size * 0.25);
    }
    y += gap;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not create image'))), type, quality));
}
