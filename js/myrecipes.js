// A user's own recipes and ingredients. They are saved with the user's data and
// registered alongside the built-in ones, so the planner, finder, week and
// shopping list treat them the same way.
//
// myRecipes = [{ id, name, slot, mins, serves, items: [[foodKey, grams]], steps: [text] }]
//             items are the amounts for the whole recipe.
// myFoods   = { key: { name, kcal, p, c, f, ml?, flags } }  (per 100 g or 100 ml)
(function () {
  const P = window.Planner;
  const FOODS = window.FOODS;
  const PACKS = window.PACKS;
  const GROUP_OF = window.Shopping.GROUP_OF;
  const KEYS = ['kcal', 'p', 'c', 'f'];
  const ID = /^my-[a-z0-9]{4,24}$/;
  // What an ingredient can contain, for the diet and allergy filters.
  const CONTAINS = P.ALLERGENS.concat([{ key: 'meat', label: 'Meat' }, { key: 'honey', label: 'Honey' }]);
  const LIMITS = { recipes: 200, foods: 300, items: 40, steps: 30 };
  const KJ_PER_KCAL = 4.184;

  const newId = () => 'my-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  const num = (v, min, max) => (typeof v === 'number' && isFinite(v) && v >= min && v <= max ? v : null);
  const text = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

  function cleanFood(f) {
    if (!f || !text(f.name, 60)) return null;
    const out = { name: text(f.name, 60) };
    for (const k of KEYS) {
      out[k] = num(f[k], 0, k === 'kcal' ? 900 : 100);
      if (out[k] === null) return null;
    }
    out.flags = CONTAINS.map((c) => c.key).filter((k) => (f.flags || []).includes(k));
    if (f.ml) out.ml = true;
    return out;
  }

  // foodExists(key) decides which ingredients are known.
  function cleanRecipe(r, foodExists) {
    if (!r || !ID.test(r.id) || !text(r.name, 80) || !P.SLOTS.some((s) => s.key === r.slot)) return null;
    const items = (Array.isArray(r.items) ? r.items : []).slice(0, LIMITS.items)
      .filter((it) => Array.isArray(it) && foodExists(it[0]) && num(it[1], 0.1, 20000) !== null)
      .map(([food, g]) => [food, g]);
    if (!items.length) return null;
    return {
      id: r.id,
      name: text(r.name, 80),
      slot: r.slot,
      mins: Math.round(num(r.mins, 1, 1440) || 15),
      serves: Math.round(num(r.serves, 1, 50) || 1),
      items,
      steps: (Array.isArray(r.steps) ? r.steps : []).map((s) => text(s, 500)).filter(Boolean).slice(0, LIMITS.steps),
    };
  }

  function sanitize(data) {
    const d = data || {};
    const myFoods = {};
    Object.keys(d.myFoods || {}).filter((k) => ID.test(k)).slice(0, LIMITS.foods).forEach((k) => {
      const f = cleanFood(d.myFoods[k]);
      if (f) myFoods[k] = f;
    });
    const known = (k) => typeof k === 'string' && (Object.prototype.hasOwnProperty.call(myFoods, k) ||
      (!ID.test(k) && Object.prototype.hasOwnProperty.call(FOODS, k)));
    const seen = new Set();
    const myRecipes = (Array.isArray(d.myRecipes) ? d.myRecipes : []).map((r) => cleanRecipe(r, known))
      .filter((r) => r && !seen.has(r.id) && seen.add(r.id)).slice(0, LIMITS.recipes);
    return { myRecipes, myFoods };
  }

  // The planner's version of a user recipe. More than one serve is cooked as a
  // batch and eaten a whole serve at a time; a single serve is scaled to fit.
  function toRecipe(r) {
    const out = {
      id: r.id, slot: r.slot, cuisine: 'Everyday', source: 'user', name: r.name, mins: r.mins,
      items: r.items.map(([food, g]) => [food, g, 'v']), extras: '', steps: r.steps,
    };
    if (r.serves > 1) out.batch = { makes: r.serves, serves: r.serves, one: 'serve', many: 'serves' };
    return out;
  }

  // Replace whichever user's recipes and ingredients are loaded with this data's.
  function register(data) {
    Object.keys(FOODS).filter((k) => ID.test(k)).forEach((k) => { delete FOODS[k]; delete PACKS[k]; delete GROUP_OF[k]; });
    Object.keys(data.myFoods).forEach((k) => {
      FOODS[k] = Object.assign({}, data.myFoods[k]);
      // The pack size isn't known, so the list asks for one pack.
      PACKS[k] = { size: 1e6, label: 'pack (check size)', search: data.myFoods[k].name };
      GROUP_OF[k] = { group: 'My ingredients', order: 99 };
    });
    P.setUserRecipes(data.myRecipes.map(toRecipe));
  }

  // Macros for the whole recipe and for one serve. items: [[foodKey, grams]].
  function macros(items, serves) {
    const total = { kcal: 0, p: 0, c: 0, f: 0 };
    items.forEach(([food, g]) => {
      if (!FOODS[food] || !(g > 0)) return;
      KEYS.forEach((k) => { total[k] += (FOODS[food][k] * g) / 100; });
    });
    const serve = {};
    KEYS.forEach((k) => { serve[k] = total[k] / Math.max(1, serves || 1); });
    return { total, serve };
  }

  // Do an ingredient's calories roughly match its macros? (Catches kJ typed as kcal.)
  function caloriesLookRight(f) {
    const calc = f.p * 4 + f.c * 4 + f.f * 9;
    return Math.abs(calc - f.kcal) <= Math.max(25, f.kcal * 0.3);
  }

  function searchFoods(q, limit) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const rank = (k) => {
      const n = FOODS[k].name.toLowerCase();
      return (ID.test(k) ? 0 : 1) + (n.startsWith(words[0]) ? 0 : n.includes(' ' + words[0]) ? 2 : 4);
    };
    return Object.keys(FOODS)
      .filter((k) => words.every((w) => FOODS[k].name.toLowerCase().includes(w)))
      .sort((a, b) => rank(a) - rank(b) || FOODS[a].name.length - FOODS[b].name.length)
      .slice(0, limit || 8);
  }

  window.MyRecipes = {
    CONTAINS, LIMITS, KJ_PER_KCAL, isMine: (id) => ID.test(id),
    newId, cleanFood, cleanRecipe, sanitize, register, macros, caloriesLookRight, searchFoods,
  };
})();
