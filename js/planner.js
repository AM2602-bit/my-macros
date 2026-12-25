// Meal planning engine: picks a recipe for each meal and scales its protein,
// carb and fat ingredients independently so the meal lands on its macro share.
(function () {
  const FOODS = window.FOODS;
  const RECIPES = window.RECIPES;

  const SLOTS = [
    { key: 'breakfast', label: 'Breakfast', share: 0.25 },
    { key: 'lunch',     label: 'Lunch',     share: 0.30 },
    { key: 'snack',     label: 'Snack',     share: 0.15 },
    { key: 'dinner',    label: 'Dinner',    share: 0.30 },
  ];

  const DIETS = {
    vegetarian: ['meat', 'fish', 'shellfish'],
    vegan:      ['meat', 'fish', 'shellfish', 'dairy', 'egg', 'honey'],
  };

  const ALLERGENS = [
    { key: 'gluten',    label: 'Gluten' },
    { key: 'dairy',     label: 'Dairy' },
    { key: 'egg',       label: 'Eggs' },
    { key: 'fish',      label: 'Fish' },
    { key: 'shellfish', label: 'Shellfish' },
    { key: 'peanut',    label: 'Peanuts' },
    { key: 'treenut',   label: 'Tree nuts' },
    { key: 'soy',       label: 'Soy' },
    { key: 'sesame',    label: 'Sesame' },
  ];

  // Relative importance of hitting each target.
  const WEIGHTS = { kcal: 1.5, p: 1.3, c: 1, f: 1 };
  const KEYS = ['kcal', 'p', 'c', 'f'];
  const SCALE_MIN = 0.35;
  const SCALE_MAX = 3.5;
  const HISTORY_MAX = 10;
  // How much worse than the best-fitting recipe a candidate may be (in error
  // units, roughly a few % off per macro) and still be picked.
  // 0.03 keeps daily totals within ~2% of target while letting most recipes rotate in.
  const FIT_TOLERANCE = 0.03;
  // Any recipe within this error may also be picked, as long as the day can still
  // land within DAY_TOLERANCE. Without it, imported recipes (which keep their
  // source's proportions) almost never came close enough to the independently
  // scaled app recipes to be picked.
  const ACCEPT_ERROR = 0.15;
  // Imported recipes scale as a whole; each ingredient group may drift at most
  // this far from the overall portion so the dish stays true to the source.
  const RECIPE_VARIANCE = 0.05;
  // A day's totals should land within this of every macro target.
  const DAY_TOLERANCE = 0.07;
  const DAY_ATTEMPTS = 30;
  // Order meals are chosen in: the least flexible (whole snack pieces) first,
  // so later meals can make up the difference.
  const PICK_ORDER = ['snack', 'breakfast', 'lunch', 'dinner'];

  // Cuisines users can favour, with recipe counts; 'Everyday' (smoothies, oats, snacks) isn't a cuisine.
  const CUISINES = (() => {
    const counts = {};
    RECIPES.forEach((r) => { if (r.cuisine !== 'Everyday') counts[r.cuisine] = (counts[r.cuisine] || 0) + 1; });
    return Object.keys(counts).sort().map((name) => ({ name, count: counts[name] }));
  })();

  // How complex a dish is to make: 'Easy', 'Medium' or 'Advanced', from its number
  // of ingredients, steps and time. Over an hour is mostly waiting (slow cooker,
  // oven or fridge), so it counts as 25 minutes of work. A recipe's own
  // `complexity` field overrides this.
  const COMPLEXITIES = ['Easy', 'Medium', 'Advanced'];
  function complexityOf(recipe) {
    if (recipe.complexity) return recipe.complexity;
    const work = recipe.mins > 60 ? 25 : Math.min(recipe.mins, 40);
    const score = recipe.items.length + 2 * recipe.steps.length + work / 5;
    return score <= 18 ? 'Easy' : score <= 25 ? 'Medium' : 'Advanced';
  }

  // Accepts the current shape or the original flat one ({ vegetarian, dairyFree, ... }).
  function normalizePrefs(p) {
    p = p || {};
    if (Array.isArray(p.allergies)) {
      return {
        diet: { vegetarian: !!(p.diet && p.diet.vegetarian), vegan: !!(p.diet && p.diet.vegan) },
        allergies: p.allergies.filter((a) => ALLERGENS.some((x) => x.key === a)),
        likes: (p.likes || []).filter((f) => FOODS[f]),
        dislikes: (p.dislikes || []).filter((f) => FOODS[f]),
        cuisines: (p.cuisines || []).filter((c) => CUISINES.some((x) => x.name === c)),
      };
    }
    const allergies = [];
    if (p.dairyFree) allergies.push('dairy');
    if (p.glutenFree) allergies.push('gluten');
    return { diet: { vegetarian: !!p.vegetarian, vegan: !!p.vegan }, allergies, likes: [], dislikes: [], cuisines: [] };
  }

  function blockedFlags(prefs) {
    const out = new Set(prefs.allergies);
    Object.keys(DIETS).forEach((d) => { if (prefs.diet[d]) DIETS[d].forEach((f) => out.add(f)); });
    return out;
  }

  function recipeAllowed(recipe, prefs) {
    const bad = blockedFlags(prefs);
    return recipe.items.every(([food]) =>
      !prefs.dislikes.includes(food) && FOODS[food].flags.every((fl) => !bad.has(fl)));
  }

  function macrosOf(items) {
    const m = { kcal: 0, p: 0, c: 0, f: 0 };
    items.forEach(({ food, g }) => {
      const n = FOODS[food];
      KEYS.forEach((k) => { m[k] += (n[k] * g) / 100; });
    });
    return m;
  }

  // Imported recipes keep the macros their source published: each macro is
  // scaled by (published / calculated at the base portion), so the base portion
  // matches the source exactly and other portions scale from it.
  // Batch recipes list the whole batch, so the published per-serve figures are
  // multiplied up to the batch. Recipes whose published figures are clearly
  // wrong (bookWrong) use macros calculated from their ingredients instead.
  const MACRO_ADJUST = {};
  RECIPES.forEach((r) => {
    if (!r.bookMacros || r.bookWrong) return;
    const base = macrosOf(r.items.map(([food, g]) => ({ food, g })));
    const serves = r.batch ? r.batch.serves : 1;
    MACRO_ADJUST[r.id] = {};
    KEYS.forEach((k) => { MACRO_ADJUST[r.id][k] = base[k] > 0 ? (r.bookMacros[k] * serves) / base[k] : 1; });
  });

  // Imported and users' own recipes are scaled as a whole (with a little leeway per group);
  // app recipes scale their protein, carb and fat groups independently.
  const isProportional = (recipe) => recipe.source === 'imported' || recipe.source === 'user';

  function adjustMacros(recipe, m) {
    const a = MACRO_ADJUST[recipe.id];
    if (!a) return m;
    const out = {};
    KEYS.forEach((k) => { out[k] = m[k] * a[k]; });
    return out;
  }

  // Sum of macros contributed by each role at base amounts.
  function roleTotals(recipe) {
    const totals = {};
    recipe.items.forEach(([food, g, role]) => {
      totals[role] = totals[role] || { kcal: 0, p: 0, c: 0, f: 0 };
      const n = FOODS[food];
      KEYS.forEach((k) => { totals[role][k] += (n[k] * g) / 100; });
    });
    Object.keys(totals).forEach((role) => { totals[role] = adjustMacros(recipe, totals[role]); });
    return totals;
  }

  // Box-constrained least squares on relative error, by coordinate descent.
  function solveScales(recipe, target) {
    const totals = roleTotals(recipe);
    const fixed = totals.v || { kcal: 0, p: 0, c: 0, f: 0 };
    const roles = ['p', 'c', 'f'].filter((r) => totals[r]);
    const s = { p: 1, c: 1, f: 1 };
    const t = {};
    KEYS.forEach((k) => { t[k] = Math.max(target[k], 1); });

    for (let iter = 0; iter < 40; iter++) {
      roles.forEach((r) => {
        let num = 0;
        let den = 0;
        KEYS.forEach((k) => {
          let rest = fixed[k];
          roles.forEach((o) => { if (o !== r) rest += s[o] * totals[o][k]; });
          const w = WEIGHTS[k] / (t[k] * t[k]);
          num += w * totals[r][k] * (target[k] - rest);
          den += w * totals[r][k] * totals[r][k];
        });
        if (den > 0) s[r] = Math.min(SCALE_MAX, Math.max(SCALE_MIN, num / den));
      });
    }
    return s;
  }

  // Scale the whole recipe by one factor m, then let each of the protein, carb
  // and fat groups drift up to RECIPE_VARIANCE from m to close the gap.
  function solveProportional(recipe, target) {
    const totals = roleTotals(recipe);
    const roles = Object.keys(totals);
    const t = {};
    KEYS.forEach((k) => { t[k] = Math.max(target[k], 1); });
    const w = (k) => WEIGHTS[k] / (t[k] * t[k]);

    let num = 0;
    let den = 0;
    KEYS.forEach((k) => {
      let all = 0;
      roles.forEach((r) => { all += totals[r][k]; });
      num += w(k) * all * target[k];
      den += w(k) * all * all;
    });
    const m = Math.min(SCALE_MAX, Math.max(SCALE_MIN, den > 0 ? num / den : 1));
    const s = {};
    roles.forEach((r) => { s[r] = m; });
    const lo = m * (1 - RECIPE_VARIANCE);
    const hi = m * (1 + RECIPE_VARIANCE);
    const free = roles.filter((r) => r !== 'v');

    for (let iter = 0; iter < 30; iter++) {
      free.forEach((r) => {
        let n = 0;
        let d = 0;
        KEYS.forEach((k) => {
          let rest = 0;
          roles.forEach((o) => { if (o !== r) rest += s[o] * totals[o][k]; });
          n += w(k) * totals[r][k] * (target[k] - rest);
          d += w(k) * totals[r][k] * totals[r][k];
        });
        if (d > 0) s[r] = Math.min(hi, Math.max(lo, n / d));
      });
    }
    s.m = m;
    return s;
  }

  // fine: whole grams below 50 g, so small amounts stay within the recipe variance.
  function roundAmount(food, g, fine) {
    const n = FOODS[food];
    if (n.unit) {
      const count = Math.max(n.unit.step, Math.round(g / n.unit.g / n.unit.step) * n.unit.step);
      return count * n.unit.g;
    }
    if (fine && g < 10) return Math.max(0.5, Math.round(g * 2) / 2);
    if (g < (fine ? 50 : 20)) return Math.max(1, Math.round(g));
    return Math.round(g / 5) * 5;
  }

  function errorOf(m, target) {
    let e = 0;
    KEYS.forEach((k) => {
      const rel = (m[k] - target[k]) / Math.max(target[k], 1);
      e += WEIGHTS[k] * rel * rel;
    });
    return e;
  }

  // Most pieces one snack may use: two published serves, at least 3 pieces.
  const maxPieces = (b) => Math.min(b.makes, Math.max(3, Math.ceil((2 * b.makes) / b.serves)));

  // Batch recipes are made exactly as published; the meal is a whole number of
  // pieces from the batch. items stay the full batch (what you cook and buy).
  function fitBatch(recipe, target) {
    const b = recipe.batch;
    const items = recipe.items.map(([food, g]) => ({ food, g }));
    const batchMacros = adjustMacros(recipe, macrosOf(items));
    let best = null;
    for (let n = 1; n <= maxPieces(b); n++) {
      const macros = {};
      KEYS.forEach((k) => { macros[k] = (batchMacros[k] * n) / b.makes; });
      const error = errorOf(macros, target);
      if (!best || error < best.error) best = { id: recipe.id, items, pieces: n, makes: b.makes, macros, error };
    }
    return best;
  }

  // Round an imported recipe's amount, stepping back toward the recipe's own
  // proportion (centre) if rounding would push it past RECIPE_VARIANCE.
  function roundWithin(food, g, centre) {
    let r = roundAmount(food, g, true);
    if (FOODS[food].unit) return r;
    const step = r < 10 ? 0.5 : r < 50 ? 1 : 5;
    let c = r;
    if (r < centre * (1 - RECIPE_VARIANCE)) c = r + step;
    else if (r > centre * (1 + RECIPE_VARIANCE)) c = r - step;
    return Math.abs(c - centre) < Math.abs(r - centre) ? c : r;
  }

  function fitRecipe(recipe, target) {
    if (recipe.batch) return fitBatch(recipe, target);
    if (isProportional(recipe)) {
      const s = solveProportional(recipe, target);
      const items = recipe.items.map(([food, g, role]) => ({ food, g: roundWithin(food, g * s[role], g * s.m) }));
      const macros = adjustMacros(recipe, macrosOf(items));
      return { id: recipe.id, items, scale: Math.round(s.m * 1000) / 1000, macros, error: errorOf(macros, target) };
    }
    const s = solveScales(recipe, target);
    const items = recipe.items.map(([food, g, role]) => ({
      food,
      g: roundAmount(food, role === 'v' ? g : g * s[role]),
    }));
    const macros = adjustMacros(recipe, macrosOf(items));
    return { id: recipe.id, items, macros, error: errorOf(macros, target) };
  }

  const sumMacros = (meals) => {
    const t = { kcal: 0, p: 0, c: 0, f: 0 };
    meals.forEach((m) => { if (m) KEYS.forEach((k) => { t[k] += m.macros[k]; }); });
    return t;
  };

  // Largest relative miss across the four macros, e.g. 0.05 = 5% off.
  function dayDeviation(totals, targets) {
    return Math.max(...KEYS.map((k) => Math.abs(totals[k] - targets[k]) / Math.max(targets[k], 1)));
  }

  // What a meal should provide so the day lands on target: its share of what the
  // already-chosen meals leave over, kept within a sensible range of its usual share.
  function balancedTarget(targets, slotKey, chosen) {
    const slot = SLOTS.find((s) => s.key === slotKey);
    const others = SLOTS.filter((s) => s.key !== slotKey && chosen[s.key]);
    const freeShare = 1 - others.reduce((a, s) => a + s.share, 0);
    const used = sumMacros(others.map((s) => chosen[s.key]));
    const out = {};
    KEYS.forEach((k) => {
      const usual = targets[k] * slot.share;
      const want = ((targets[k] - used[k]) * slot.share) / Math.max(freeShare, slot.share);
      out[k] = Math.min(usual * 1.6, Math.max(usual * 0.5, want));
    });
    return out;
  }

  function slotTarget(targets, share) {
    return { kcal: targets.kcal * share, p: targets.p * share, c: targets.c * share, f: targets.f * share };
  }

  // Liked ingredients, liked cuisines and favourites give a recipe more leeway
  // on fit and a higher chance of being picked.
  function preferenceBoost(recipe, prefs, favourites) {
    const liked = new Set(recipe.items.map(([food]) => food).filter((f) => prefs.likes.includes(f))).size;
    return Math.min(liked, 2) + (favourites.includes(recipe.id) ? 1 : 0) + ((prefs.cuisines || []).includes(recipe.cuisine) ? 1 : 0);
  }

  // Pick at random among recipes that fit nearly as well as the best one, or
  // that fit well enough (ACCEPT_ERROR) for the rest of the day to make up the
  // difference, so plans vary between days. target is what this meal should
  // provide. dayOk(fit), when given, must also pass for the "well enough" ones:
  // it is used once the other meals are fixed, so the day stays within tolerance.
  function pickMeal(slot, target, prefs, favourites, avoid, dayOk) {
    const allowed = RECIPES.filter((r) => r.slot === slot.key && recipeAllowed(r, prefs));
    if (!allowed.length) return null;
    // Avoid recently shown recipes, relaxing that if it would leave nothing.
    let pool = allowed.filter((r) => !avoid.includes(r.id));
    if (!pool.length) pool = allowed.filter((r) => r.id !== avoid[0]);
    if (!pool.length) pool = allowed;

    const good = candidates(pool, target, prefs, favourites, dayOk);
    const weights = good.map((x) => 1 + 1.5 * x.boost);
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < good.length; i++) {
      r -= weights[i];
      if (r <= 0) return good[i].fit;
    }
    return good[good.length - 1].fit;
  }

  // The recipes pickMeal may choose from: near the best fit, or within ACCEPT_ERROR.
  function candidates(pool, target, prefs, favourites, dayOk) {
    const fits = pool.map((r) => ({ fit: fitRecipe(r, target), boost: preferenceBoost(r, prefs, favourites) }));
    const best = Math.min(...fits.map((x) => x.fit.error));
    return fits.filter((x) => x.fit.error <= best + FIT_TOLERANCE * (1 + 2 * x.boost) ||
      (x.fit.error <= ACCEPT_ERROR && (!dayOk || dayOk(x.fit))));
  }

  // How many recipes each meal rotates through for these targets and preferences:
  // { breakfast: { cycling, total }, ... }. total = recipes allowed by diet,
  // allergies and dislikes; cycling = those that fit the meal's usual share well
  // enough to be picked.
  function slotVariety(targets, prefs, favourites) {
    const out = {};
    SLOTS.forEach((slot) => {
      const allowed = RECIPES.filter((r) => r.slot === slot.key && recipeAllowed(r, prefs));
      const cycling = allowed.length ? candidates(allowed, slotTarget(targets, slot.share), prefs, favourites || []).length : 0;
      out[slot.key] = { cycling, total: allowed.length };
    });
    return out;
  }

  // Can be made ahead: whole batches, and recipes whose name or method says so.
  const PREP_WORDS = /overnight|slow cooker|meal[- ]prep|prep b|dump bake|freezer|keeps (a|2|3|4|5) |freezes well/i;
  const isMealPrep = (r) => !!r.batch || PREP_WORDS.test([r.name].concat(r.steps).join(' '));

  // Every recipe for a meal that the user's diet, allergies and dislikes allow,
  // best fit first: [{ recipe, fit, fits }]. fit is portioned for the plan (or a
  // day's meals) when given; fits marks the ones the swap rotation would offer.
  function browseMeals(slotKey, targets, prefs, favourites, plan) {
    const slot = SLOTS.find((s) => s.key === slotKey);
    const allowed = RECIPES.filter((r) => r.slot === slotKey && recipeAllowed(r, prefs));
    if (!allowed.length) return [];
    const good = new Set(candidates(allowed, slotTarget(targets, slot.share), prefs, favourites || []).map((x) => x.fit.id));
    return allowed.map((recipe) => ({ recipe, fit: fitFor(recipe.id, targets, plan), fits: good.has(recipe.id) }))
      .sort((a, b) => a.fit.error - b.fit.error);
  }

  // Narrow a browseMeals list. filters: { q, levels: [], maxMins, cuisine, and
  // true/false for fits, protein, prep, favourite, mine, vegetarian, vegan, noGluten, noDairy }.
  function filterMeals(list, filters, favourites) {
    const f = filters || {};
    const words = (f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const without = (r, flags) => r.items.every(([food]) => !FOODS[food].flags.some((x) => flags.includes(x)));
    return list.filter(({ recipe: r, fit, fits }) => {
      if (f.fits && !fits) return false;
      if (f.levels && f.levels.length && !f.levels.includes(complexityOf(r))) return false;
      if (f.maxMins && r.mins > f.maxMins) return false;
      if (f.cuisine && r.cuisine !== f.cuisine) return false;
      if (f.protein && fit.macros.p * 4 < fit.macros.kcal * 0.3) return false;
      if (f.prep && !isMealPrep(r)) return false;
      if (f.mine && r.source !== 'user') return false;
      if (f.favourite && !(favourites || []).includes(r.id)) return false;
      if (f.vegetarian && !without(r, DIETS.vegetarian)) return false;
      if (f.vegan && !without(r, DIETS.vegan)) return false;
      if (f.noGluten && !without(r, ['gluten'])) return false;
      if (f.noDairy && !without(r, ['dairy'])) return false;
      if (!words.length) return true;
      const text = [r.name, r.cuisine].concat(r.items.map(([food]) => FOODS[food].name)).join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }

  function emptyHistory() {
    const h = {};
    SLOTS.forEach((s) => { h[s.key] = []; });
    return h;
  }

  // dayOk for pickMeal: true when the day, with this fit in slotKey and the
  // other meals as they are, lands within DAY_TOLERANCE.
  function dayCheck(targets, meals, slotKey) {
    const others = SLOTS.filter((s) => s.key !== slotKey).map((s) => meals[s.key]);
    return (fit) => dayDeviation(sumMacros(others.concat([fit])), targets) <= DAY_TOLERANCE;
  }

  // Each meal's swap rotation: a shuffled list of the recipes slotVariety counts,
  // stored on the plan (plan.cycle[slot] = { sig, ids }) so Swap steps forward
  // and Back steps backward through the same list, wrapping at the ends. It is
  // rebuilt when targets, preferences or the recipe list change (sig). A current meal
  // that isn't in the list (e.g. set from favourites) joins it where it is.
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Changes whenever recipes are added or removed, so plans saved before an app
  // update pick up the new recipes.
  const recipesKey = () => RECIPES.length + '-' + RECIPES.reduce((h, r) => {
    for (let i = 0; i < r.id.length; i++) h = (h * 31 + r.id.charCodeAt(i)) >>> 0;
    return h;
  }, 7).toString(36);
  let currentRecipesKey = recipesKey();

  // Swap in the signed-in user's own recipes (source: 'user').
  function setUserRecipes(list) {
    for (let i = RECIPES.length - 1; i >= 0; i--) if (RECIPES[i].source === 'user') RECIPES.splice(i, 1);
    list.forEach((r) => RECIPES.push(r));
    currentRecipesKey = recipesKey();
  }

  function cycleFor(plan, slotKey, targets, prefs, favourites) {
    // Favourites aren't part of sig: hearting a recipe shouldn't reshuffle the list.
    const sig = JSON.stringify([KEYS.map((k) => Math.round(targets[k])), prefs, currentRecipesKey]);
    plan.cycle = plan.cycle || {};
    let c = plan.cycle[slotKey];
    if (!c || c.sig !== sig || !Array.isArray(c.ids) || !c.ids.every((id) => RECIPES.some((r) => r.id === id))) {
      const slot = SLOTS.find((s) => s.key === slotKey);
      const allowed = RECIPES.filter((r) => r.slot === slotKey && recipeAllowed(r, prefs));
      const ids = allowed.length ? candidates(allowed, slotTarget(targets, slot.share), prefs, favourites || []).map((x) => x.fit.id) : [];
      c = plan.cycle[slotKey] = { sig, ids: shuffle(ids) };
    }
    const current = plan.meals[slotKey];
    if (current && !c.ids.includes(current.id)) c.ids.unshift(current.id);
    return c;
  }

  // Where the current meal sits in its rotation: { position (1-based), count }.
  function cyclePosition(plan, slotKey, targets, prefs, favourites) {
    const c = cycleFor(plan, slotKey, targets, prefs, favourites);
    const current = plan.meals[slotKey];
    return { position: current ? c.ids.indexOf(current.id) + 1 : 0, count: c.ids.length };
  }

  // Move step (+1 Swap, -1 Back) through the slot's rotation, fitting the new
  // meal to what the day's other meals leave over.
  function stepMeal(plan, slotKey, step, targets, prefs, favourites) {
    const c = cycleFor(plan, slotKey, targets, prefs, favourites);
    if (!c.ids.length) return plan;
    const current = plan.meals[slotKey];
    const i = current ? c.ids.indexOf(current.id) : -1;
    const next = ((i + step) % c.ids.length + c.ids.length) % c.ids.length;
    pushHistory(plan, slotKey);
    plan.meals[slotKey] = fitFor(c.ids[next], targets, plan);
    rebalance(plan, slotKey, targets);
    return plan;
  }

  // A rotation shows every option in turn, so a swapped-in recipe may not suit
  // the rest of the day. If the day is off target, re-portion the other meals
  // (same recipes, amounts refitted to what's left) and keep that if it's closer.
  function rebalance(plan, slotKey, targets) {
    const dev = (meals) => dayDeviation(sumMacros(SLOTS.map((s) => meals[s.key])), targets);
    if (dev(plan.meals) <= DAY_TOLERANCE) return;
    const meals = Object.assign({}, plan.meals);
    for (let pass = 0; pass < 2; pass++) {
      PICK_ORDER.forEach((key) => {
        if (key === slotKey || !meals[key]) return;
        meals[key] = fitFor(meals[key].id, targets, { meals });
      });
    }
    if (dev(meals) < dev(plan.meals)) Object.assign(plan.meals, meals);
  }

  // Choose meals in PICK_ORDER, each fitted to what the earlier ones leave over.
  // Retries (picks are random) until the day is within DAY_TOLERANCE on every
  // macro, keeping the closest day if none gets there.
  function generateDay(targets, prefs, favourites) {
    let best = null;
    const last = PICK_ORDER[PICK_ORDER.length - 1];
    for (let attempt = 0; attempt < DAY_ATTEMPTS; attempt++) {
      const meals = {};
      PICK_ORDER.forEach((key) => {
        const slot = SLOTS.find((s) => s.key === key);
        const ok = key === last ? dayCheck(targets, meals, key) : null;
        meals[key] = pickMeal(slot, balancedTarget(targets, key, meals), prefs, favourites || [], [], ok);
      });
      const dev = dayDeviation(sumMacros(Object.values(meals)), targets);
      if (!best || dev < best.dev) best = { meals, dev };
      if (dev <= DAY_TOLERANCE) break;
    }
    const meals = {};
    SLOTS.forEach((s) => { meals[s.key] = best.meals[s.key]; });
    return { createdAt: new Date().toISOString(), meals, history: emptyHistory() };
  }

  function pushHistory(plan, slotKey) {
    plan.history = plan.history || emptyHistory();
    const h = plan.history[slotKey] = plan.history[slotKey] || [];
    const current = plan.meals[slotKey];
    if (current) h.push(current);
    if (h.length > HISTORY_MAX) h.shift();
  }

  // Swap = the next recipe in this meal's rotation.
  function swapMeal(plan, slotKey, targets, prefs, favourites) {
    return stepMeal(plan, slotKey, 1, targets, prefs, favourites);
  }

  // Back = the previous recipe in this meal's rotation.
  function prevMeal(plan, slotKey, targets, prefs, favourites) {
    return stepMeal(plan, slotKey, -1, targets, prefs, favourites);
  }

  function undoSwap(plan, slotKey) {
    const h = plan.history && plan.history[slotKey];
    if (h && h.length) plan.meals[slotKey] = h.pop();
    return plan;
  }

  // Fit a specific recipe to its meal's share of the targets, or, given a plan,
  // to what the plan's other meals leave over.
  function fitFor(recipeId, targets, plan) {
    const recipe = RECIPES.find((r) => r.id === recipeId);
    const slot = SLOTS.find((s) => s.key === recipe.slot);
    const target = plan ? balancedTarget(targets, slot.key, plan.meals) : slotTarget(targets, slot.share);
    return fitRecipe(recipe, target);
  }

  function setMeal(plan, recipeId, targets) {
    const slotKey = RECIPES.find((r) => r.id === recipeId).slot;
    pushHistory(plan, slotKey);
    plan.meals[slotKey] = fitFor(recipeId, targets, plan);
    return plan;
  }

  // Replace meals (and undo history) that no longer match the user's preferences.
  // Returns the number of meals replaced.
  function enforcePrefs(plan, targets, prefs, favourites) {
    let changed = 0;
    SLOTS.forEach((slot) => {
      const ok = (m) => m && recipeAllowed(RECIPES.find((r) => r.id === m.id), prefs);
      if (plan.history && plan.history[slot.key]) plan.history[slot.key] = plan.history[slot.key].filter(ok);
      const m = plan.meals[slot.key];
      if ((m && !ok(m)) || (!m && RECIPES.some((r) => r.slot === slot.key && recipeAllowed(r, prefs)))) {
        plan.meals[slot.key] = null;
        plan.meals[slot.key] = pickMeal(slot, balancedTarget(targets, slot.key, plan.meals), prefs, favourites || [], []);
        changed++;
      }
    });
    return changed;
  }

  function dayTotals(plan) {
    return sumMacros(Object.values(plan.meals));
  }

  // Mifflin–St Jeor BMR, activity multiplier, then goal-based macro split.
  function calculateTargets({ sex, age, height, weight, activity, goal }) {
    const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === 'male' ? 5 : -161);
    const tdee = bmr * activity;
    const adjust = { lose: -500, maintain: 0, gain: 300 }[goal];
    const kcal = Math.round((tdee + adjust) / 10) * 10;
    const p = Math.round(weight * ({ lose: 2.2, maintain: 1.8, gain: 2.0 }[goal]));
    const f = Math.round((kcal * 0.25) / 9);
    const c = Math.max(50, Math.round((kcal - p * 4 - f * 9) / 4));
    return { kcal, p, c, f };
  }

  window.Planner = {
    SLOTS, FOODS, RECIPES, ALLERGENS, CUISINES, COMPLEXITIES, complexityOf,
    recipeById: (id) => RECIPES.find((r) => r.id === id),
    normalizePrefs, recipeAllowed,
    generateDay, swapMeal, prevMeal, cyclePosition, undoSwap, setMeal, fitFor, enforcePrefs, slotVariety,
    setUserRecipes, browseMeals, filterMeals, isMealPrep,
    dayTotals, calculateTargets, dayDeviation, DAY_TOLERANCE,
  };
})();
