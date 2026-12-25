(function () {
  const P = window.Planner;
  const S = window.Shopping;
  const W = window.Week;
  const MR = window.MyRecipes;
  const C = window.PriceCapture;
  const { SLOTS, FOODS } = P;
  const Cloud = window.Cloud;

  const MACROS = [
    { key: 'p', label: 'Protein', color: 'var(--protein)' },
    { key: 'c', label: 'Carbs',   color: 'var(--carbs)' },
    { key: 'f', label: 'Fat',     color: 'var(--fat)' },
  ];

  const $ = (sel) => document.querySelector(sel);
  const form = $('#targets-form');

  // ---------- Local storage (fails soft in private mode) ----------
  const local = {
    get(key) {
      try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    },
    remove(key) {
      try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    },
  };

  // ---------- State ----------
  // Data is kept per user: 'guest' or a Firebase uid.
  const state = { user: null, ns: 'guest', data: null, prefsChanged: false, view: null };

  // Meals saved before a recipe became a batch recipe lack a piece count.
  const staleBatch = (m) => !!m && !!P.recipeById(m.id) && !!P.recipeById(m.id).batch && !m.pieces;

  const okMeal = (m) => !m || (!!P.recipeById(m.id) && Array.isArray(m.items) && m.items.every((it) => FOODS[it.food]) && !staleBatch(m));

  function planValid(plan) {
    return plan && plan.meals && SLOTS.every((s) => okMeal(plan.meals[s.key]));
  }

  // Re-fit saved meals of recipes that are now batch recipes, keeping the rest of the plan.
  function refreshStaleMeals(d) {
    const plan = d && d.plan;
    if (!plan || !plan.meals || !d.targets) return;
    SLOTS.forEach((s) => {
      if (staleBatch(plan.meals[s.key])) plan.meals[s.key] = P.fitFor(plan.meals[s.key].id, d.targets, plan);
    });
  }

  function sanitize(d) {
    d = d || {};
    // The user's own recipes and ingredients first: everything below may use them.
    const mine = MR.sanitize(d);
    MR.register(mine);
    refreshStaleMeals(d);
    const out = {
      myRecipes: mine.myRecipes,
      myFoods: mine.myFoods,
      targets: d.targets || null,
      prefs: P.normalizePrefs(d.prefs),
      favourites: (d.favourites || []).filter((id) => P.recipeById(id)),
      plan: planValid(d.plan) ? d.plan : null,
      week: W.sanitizeWeek(d.week, okMeal,
        (m, day) => (staleBatch(m) && d.targets ? P.fitFor(m.id, d.targets, { meals: day }) : null)),
      cart: S.sanitizeCart(d.cart, (id) => !!P.recipeById(id)),
      prices: S.sanitizePrices(d.prices),
    };
    if (out.plan) {
      const h = out.plan.history || {};
      SLOTS.forEach((s) => { h[s.key] = (h[s.key] || []).filter((m) => planValid({ meals: { [s.key]: m } })); });
      out.plan.history = h;
    }
    if (!out.plan && out.targets) out.plan = P.generateDay(out.targets, out.prefs, out.favourites);
    return out;
  }

  function loadLocal(ns) {
    let d = local.get('mm.data.' + ns);
    if (!d && ns === 'guest' && local.get('mm.targets')) {
      // Data saved by the first version of the app.
      d = { targets: local.get('mm.targets'), prefs: local.get('mm.prefs'), plan: local.get('mm.plan') };
    }
    return sanitize(d);
  }

  function save() {
    local.set('mm.data.' + state.ns, state.data);
    if (state.user && !state.user.offline) Cloud.save(state.user.uid, state.data);
  }

  // ---------- Helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const r0 = (n) => Math.round(n);
  const slotLabel = (key) => SLOTS.find((s) => s.key === key).label;
  const isFav = (id) => state.data.favourites.includes(id);
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function toast(msg, action) {
    const el = $('#toast');
    el.innerHTML = '';
    el.append(document.createTextNode(msg));
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.addEventListener('click', () => { el.classList.remove('show'); action.run(); });
      el.append(b);
    }
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2200);
  }

  function formatAmount(food, g) {
    const n = FOODS[food];
    const unit = n.ml ? 'ml' : 'g';
    if (n.unit) {
      const count = g / n.unit.g;
      const label = count === 1 ? n.unit.one : n.unit.many;
      const shown = Number.isInteger(count) ? count : count.toFixed(1).replace('.5', '½').replace(/^0/, '');
      return `${shown} ${label} (${g} ${unit})`;
    }
    return `${g} ${unit}`;
  }

  function chips(m) {
    return `<span class="chip kcal-chip">${r0(m.kcal)} kcal</span>` +
      MACROS.map((x) => `<span class="chip" style="--c:${x.color}">${x.label[0]} ${r0(m[x.key])}g</span>`).join('');
  }

  const ICONS = {
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>',
    swap: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>',
    cart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2l2.4 11h10.2L20 8H6.2" /><circle cx="9" cy="19.5" r="1.5" /><circle cx="17" cy="19.5" r="1.5" /></svg>',
    minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>',
    calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>',
  };

  // ---------- Views ----------
  function show(view) {
    if (view === 'plan' && !state.data.plan) view = 'targets';
    state.view = view;
    if (view === 'plan' && state.prefsChanged) applyPrefsToPlan();
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'view-' + view; });
    $('#tabbar').hidden = view === 'signin';
    $('#avatar').hidden = view === 'signin';
    document.querySelectorAll('#tabbar button').forEach((b) => {
      if (b.dataset.view === view) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (view === 'week') renderWeek();
    if (view === 'favourites') renderFavourites();
    if (view === 'me') renderMe();
    if (view === 'shop') renderShop();
    window.scrollTo(0, 0);
  }

  $('#tabbar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    if ((btn.dataset.view === 'plan' || btn.dataset.view === 'week') && !state.data.plan) {
      toast('Enter your targets first');
      return;
    }
    show(btn.dataset.view);
  });
  $('#avatar').addEventListener('click', () => show('me'));

  function renderAvatar() {
    const el = $('#avatar');
    const u = state.user;
    if (u) {
      el.textContent = (u.displayName || u.email || '?')[0].toUpperCase();
    } else {
      el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>';
    }
  }

  // ---------- Targets form ----------
  function fillForm() {
    ['kcal', 'p', 'c', 'f'].forEach((k) => { form.elements[k].value = state.data.targets ? state.data.targets[k] : ''; });
    $('#intro').hidden = !!state.data.targets;
    checkMacros();
  }

  function readTargets() {
    const t = {};
    ['kcal', 'p', 'c', 'f'].forEach((k) => { t[k] = parseFloat(form.elements[k].value); });
    return t;
  }

  function checkMacros() {
    const t = readTargets();
    const el = $('#macro-check');
    el.classList.remove('warn');
    if ([t.p, t.c, t.f].some(isNaN)) { el.textContent = ''; return; }
    const fromMacros = r0(t.p * 4 + t.c * 4 + t.f * 9);
    if (isNaN(t.kcal)) {
      el.textContent = `Your macros add up to ${fromMacros} kcal.`;
      return;
    }
    const diff = fromMacros - t.kcal;
    if (Math.abs(diff) > t.kcal * 0.1) {
      el.classList.add('warn');
      el.textContent = `Heads up: your macros add up to ${fromMacros} kcal, ${Math.abs(diff)} ${diff > 0 ? 'more' : 'less'} than your calorie target.`;
    } else {
      el.textContent = `Your macros add up to ${fromMacros} kcal. Looks good.`;
    }
  }

  form.addEventListener('input', (e) => {
    if (['kcal', 'p', 'c', 'f'].includes(e.target.name)) checkMacros();
  });

  $('#btn-calc').addEventListener('click', () => {
    const el = form.elements;
    const input = {
      sex: el.sex.value,
      age: parseFloat(el.age.value),
      height: parseFloat(el.height.value),
      weight: parseFloat(el.weight.value),
      activity: parseFloat(el.activity.value),
      goal: el.goal.value,
    };
    if ([input.age, input.height, input.weight].some((n) => isNaN(n) || n <= 0)) {
      toast('Please fill in age, height and weight');
      return;
    }
    const t = P.calculateTargets(input);
    ['kcal', 'p', 'c', 'f'].forEach((k) => { el[k].value = t[k]; });
    checkMacros();
    $('#calc').open = false;
    toast('Targets filled in. Adjust if you like');
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = readTargets();
    const bad = ['kcal', 'p', 'c', 'f'].find((k) => {
      const inp = form.elements[k];
      return isNaN(t[k]) || t[k] < parseFloat(inp.min) || t[k] > parseFloat(inp.max);
    });
    if (bad) {
      form.elements[bad].focus();
      toast('Please check your ' + { kcal: 'calories', p: 'protein', c: 'carbs', f: 'fat' }[bad]);
      return;
    }
    const d = state.data;
    d.targets = t;
    d.plan = P.generateDay(d.targets, d.prefs, d.favourites);
    W.refitWeek(d.week, t);
    state.prefsChanged = false;
    save();
    $('#intro').hidden = true;
    renderPlan();
    show('plan');
  });

  // ---------- Plan ----------
  function renderSummary() {
    const { plan, targets: t } = state.data;
    const totals = P.dayTotals(plan);
    $('#sum-kcal').textContent = r0(totals.kcal).toLocaleString();
    $('#sum-kcal-target').textContent = `/ ${r0(t.kcal).toLocaleString()} kcal`;
    $('#plan-date').textContent = new Date(plan.createdAt).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
    $('#sum-bars').innerHTML = MACROS.map((m) => {
      const pct = Math.min(100, (totals[m.key] / Math.max(t[m.key], 1)) * 100);
      return `<div class="bar-row" style="--c:${m.color}">
        <b>${m.label}</b>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <span class="val">${r0(totals[m.key])} / ${r0(t[m.key])} g</span>
      </div>`;
    }).join('');
  }

  // "3 balls", "1 serve"
  const piecesText = (b, n) => `${n} ${n === 1 ? b.one : b.many}`;

  // What to cook and how much of it this meal is.
  function portionNote(recipe, meal) {
    if (recipe.batch && meal.pieces) {
      const b = recipe.batch;
      const meals = slotLabel(recipe.slot).toLowerCase();
      const covers = Math.floor(b.makes / meal.pieces);
      return `<p class="portion"><b>Your ${meals}: ${esc(piecesText(b, meal.pieces))}</b> from a batch of ${b.makes}.${covers > 1 ? ` One batch covers ${covers} ${meals}s, so keep the rest for the next few days.` : ''}</p>`;
    }
    if (meal.scale) {
      return `<p class="portion">Portion: <b>${+meal.scale.toFixed(2)}×</b> ${recipe.source === 'user' ? 'your recipe' : "the book's serve"}, keeping the recipe's proportions.</p>`;
    }
    return '';
  }

  // The source's published figures, for recipes whose published macros don't add up.
  function originalMacros(recipe) {
    if (!recipe.bookWrong) return '';
    const b = recipe.batch;
    const per = b && b.makes !== b.serves ? `per serve (${esc(piecesText(b, b.makes / b.serves))})` : b ? `per ${esc(b.one)}` : 'per serve';
    const what = recipe.sourceUrl ? 'source' : 'book';
    return `<div class="recommended-note">
      <p><b>Recommended recipe.</b> The ${what}'s published macros don't add up for these ingredients, so the figures shown here are calculated from the ingredients.</p>
      <details class="original">
        <summary>View original</summary>
        <p>As published in the ${esc(recipe.sourceName)}, ${per}:</p>
        <div class="chips">${chips(recipe.bookMacros)}</div>
        <p class="hint">The ingredients and method are the ${what}'s; only the macros differ.</p>
      </details>
    </div>`;
  }

  // Attribution required by openly licensed sources (e.g. CC BY 4.0).
  const CREDITS = {
    nhmrc: {
      text: 'Based on material provided by the National Health and Medical Research Council',
      licence: 'CC BY 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    },
  };
  function creditNote(recipe) {
    const c = CREDITS[recipe.credit];
    if (!c) return '';
    const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
    const original = recipe.sourceUrl ? ` · ${link(recipe.sourceUrl, 'Original recipe')}` : '';
    return `<p class="origin-note credit">${esc(c.text)} · ${link(c.licenceUrl, c.licence)}${original}</p>`;
  }

  function recipeBody(recipe, meal) {
    const ingredients = meal.items.map((it) =>
      `<li><span>${esc(FOODS[it.food].name)}</span><span class="amt">${esc(formatAmount(it.food, it.g))}</span></li>`
    ).join('');
    const heading = recipe.batch ? `Make the batch · makes ${recipe.batch.makes} ${esc(recipe.batch.many)}` : 'Ingredients';
    return `<div class="recipe">
        <p class="origin-note">${esc(originText(recipe))}</p>
        ${creditNote(recipe)}
        ${originalMacros(recipe)}
        ${portionNote(recipe, meal)}
        <h4>${heading}</h4>
        <ul class="ingredients">${ingredients}</ul>
        ${recipe.extras ? `<p class="extras">Plus: ${esc(recipe.extras)}</p>` : ''}
        ${recipe.steps.length ? `<h4>Method</h4>
        <ol class="steps">${recipe.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
        ${reportButton(recipe)}
      </div>`;
  }

  function recipeDetails(recipe, meal) {
    return `<details>
      <summary>Ingredients &amp; method</summary>
      ${recipeBody(recipe, meal)}
    </details>`;
  }

  // Where a recipe came from: written for the app, or imported from a source.
  const originLabel = (r) => (r.source === 'imported' ? 'Imported' : r.source === 'user' ? 'My recipe' : 'App created');
  function originText(r) {
    if (r.source === 'user') return 'Your own recipe · macros calculated from the ingredients';
    if (r.source !== 'imported') return 'Origin: App created recipe';
    const macros = r.bookWrong ? ' · macros calculated from the ingredients' : r.bookMacros ? ' · macros as published in the source' : '';
    return `Origin: Imported from ${r.sourceName || 'an external source'}${macros}`;
  }
  const originBadge = (r) => `<span class="origin-badge ${r.source === 'imported' ? 'imported' : 'app'}">${esc(originLabel(r))}${r.source === 'imported' && r.sourceName ? ' · ' + esc(r.sourceName) : ''}</span>` +
    (r.bookWrong ? ' <span class="origin-badge recommended">Recommended recipe</span>' : '');

  const complexityBadge = (r) => {
    const level = P.complexityOf(r);
    return `<span class="origin-badge complexity ${level.toLowerCase()}" title="${level} to make: ${r.items.length} main ingredients, ${r.steps.length} step${r.steps.length === 1 ? '' : 's'}, ${r.mins} min">${level}</span> `;
  };

  function heartButton(id) {
    const on = isFav(id);
    return `<button class="icon-btn heart" type="button" data-fav="${id}" aria-pressed="${on}" aria-label="${on ? 'Remove from' : 'Add to'} favourites">${ICONS.heart}</button>`;
  }

  // "3 of 12": where this meal is in its swap rotation. Swap moves forward,
  // Back moves backward; after the last one it starts again from 1.
  function varietyTag(pos) {
    if (!pos || !pos.count) return '';
    return ` <span class="variety" title="Recipe ${pos.position} of the ${pos.count} that fit your targets and preferences. Swap goes to the next one, Back to the previous; after ${pos.count} it starts again.">· ${pos.position} of ${pos.count}</span>`;
  }

  function mealCard(slot, meal, pos) {
    const hasFavs = state.data.favourites.some((id) => P.recipeById(id).slot === slot.key && (!meal || id !== meal.id));
    if (!meal) {
      return `<article class="card empty">
        <p class="eyebrow">${slot.label}</p>
        <p>No ${slot.label.toLowerCase()} recipes match your diet, allergies and dislikes. Try relaxing your food dislikes under <b>Me</b>.</p>
      </article>`;
    }
    const recipe = P.recipeById(meal.id);
    return `<article class="card meal" data-slot="${slot.key}">
      <div class="meal-head">
        <div class="meal-slot"><span class="eyebrow">${slot.label}${varietyTag(pos)}</span><span class="time">${esc(recipe.cuisine)} · ${recipe.mins} min${recipe.batch && meal.pieces ? ' · ' + esc(piecesText(recipe.batch, meal.pieces)) : ''}</span></div>
        ${complexityBadge(recipe)}${originBadge(recipe)}
        <div class="meal-title"><h3>${esc(recipe.name)}</h3>
          <div class="title-actions">
            <button class="icon-btn" type="button" data-week="${slot.key}" aria-label="Add to a day of the week">${ICONS.calendar}</button>
            <button class="icon-btn" type="button" data-cart="${slot.key}" aria-label="Add to shopping cart">${ICONS.cart}</button>
            ${heartButton(recipe.id)}
          </div>
        </div>
        <div class="chips">${chips(meal.macros)}</div>
      </div>
      ${recipeDetails(recipe, meal)}
      <div class="meal-actions">
        ${pos && pos.count > 1 ? `<button class="btn" type="button" data-undo="${slot.key}">${ICONS.back} Back</button>` : ''}
        <button class="btn" type="button" data-swap="${slot.key}">${ICONS.swap} Swap</button>
        <button class="btn" type="button" data-find="${slot.key}">${ICONS.search} Find</button>
        ${hasFavs ? `<button class="btn" type="button" data-pick="${slot.key}">${ICONS.heart} Favourites</button>` : ''}
      </div>
    </article>`;
  }

  function renderPlan() {
    if (!state.data.plan) return;
    renderSummary();
    const d = state.data;
    // Building a rotation shuffles it, so save when one was (re)built; otherwise
    // the order would change on the next reload.
    const before = JSON.stringify(d.plan.cycle || null);
    const pos = {};
    if (d.targets) SLOTS.forEach((s) => { pos[s.key] = P.cyclePosition(d.plan, s.key, d.targets, d.prefs, d.favourites); });
    if (JSON.stringify(d.plan.cycle || null) !== before) save();
    $('#meals').innerHTML = SLOTS.map((s) => mealCard(s, d.plan.meals[s.key], pos[s.key])).join('');
  }

  function applyPrefsToPlan() {
    state.prefsChanged = false;
    const d = state.data;
    if (!d.plan) return;
    const n = P.enforcePrefs(d.plan, d.targets, d.prefs, d.favourites);
    if (n) {
      save();
      renderPlan();
      toast(`Updated ${n} meal${n > 1 ? 's' : ''} to match your preferences`);
    }
  }

  function toggleFavourite(id) {
    const favs = state.data.favourites;
    const i = favs.indexOf(id);
    if (i >= 0) favs.splice(i, 1);
    else favs.unshift(id);
    save();
    toast(i >= 0 ? 'Removed from favourites' : 'Saved to favourites');
  }

  function useRecipe(id) {
    const d = state.data;
    P.setMeal(d.plan, id, d.targets);
    save();
    renderPlan();
  }

  $('#meals').addEventListener('click', (e) => {
    const d = state.data;
    const fav = e.target.closest('[data-fav]');
    const swap = e.target.closest('[data-swap]');
    const undo = e.target.closest('[data-undo]');
    const pick = e.target.closest('[data-pick]');
    const cart = e.target.closest('[data-cart]');
    const week = e.target.closest('[data-week]');
    const find = e.target.closest('[data-find]');
    if (find) {
      openFinder(find.dataset.find);
    } else if (week) {
      pickDaysForRecipe(d.plan.meals[week.dataset.week].id);
    } else if (cart) {
      addToCart([d.plan.meals[cart.dataset.cart]]);
    } else if (fav) {
      toggleFavourite(fav.dataset.fav);
      renderPlan();
    } else if (swap) {
      P.swapMeal(d.plan, swap.dataset.swap, d.targets, d.prefs, d.favourites);
      save();
      renderPlan();
    } else if (undo) {
      P.prevMeal(d.plan, undo.dataset.undo, d.targets, d.prefs, d.favourites);
      save();
      renderPlan();
    } else if (pick) {
      openFavouritePicker(pick.dataset.pick);
    }
  });

  $('#btn-day-cart').addEventListener('click', () => {
    addToCart(SLOTS.map((s) => state.data.plan.meals[s.key]).filter(Boolean));
  });

  $('#btn-new-plan').addEventListener('click', () => {
    const d = state.data;
    const previous = clone(d.plan);
    d.plan = P.generateDay(d.targets, d.prefs, d.favourites);
    save();
    renderPlan();
    toast('Fresh plan generated', {
      label: 'Undo',
      run: () => { d.plan = previous; save(); renderPlan(); },
    });
  });

  // ---------- Favourites ----------
  function favRow(id, actionsHtml) {
    const recipe = P.recipeById(id);
    const allowed = P.recipeAllowed(recipe, state.data.prefs);
    const fit = state.data.targets ? P.fitFor(id, state.data.targets) : null;
    return `<div class="fav-row${allowed ? '' : ' blocked'}">
      <div class="fav-main">
        <p class="fav-name">${esc(recipe.name)}</p>
        <p class="fav-meta">${esc(recipe.cuisine)} · ${recipe.mins} min · ${P.complexityOf(recipe)} · ${esc(originLabel(recipe))}${allowed ? '' : ' · <span class="warn-text">doesn\'t match your current preferences</span>'}</p>
        ${fit ? `<div class="chips">${chips(fit.macros)}</div>` : ''}
      </div>
      <div class="fav-actions">${actionsHtml(allowed)}</div>
    </div>`;
  }

  function renderMyRecipes() {
    const d = state.data;
    $('#my-recipes').innerHTML = `<div class="card fav-group">
      <div class="card-head"><h2>My recipes</h2>${d.myRecipes.length ? `<span class="hint">${d.myRecipes.length}</span>` : ''}</div>
      ${d.myRecipes.length ? '' : '<p class="hint">Save your own recipes and the app works out the macros for you.</p>'}
      ${d.myRecipes.map((r) => {
        const allowed = P.recipeAllowed(P.recipeById(r.id), d.prefs);
        return `<div class="my-row${allowed ? '' : ' blocked'}">
          <p class="fav-name">${esc(r.name)}</p>
          <p class="fav-meta">${slotLabel(r.slot)} · ${r.mins} min · ${r.serves > 1 ? `Serves ${r.serves} · per serve` : '1 serve'}${allowed ? '' : ' · <span class="warn-text">doesn\'t match your current preferences</span>'}</p>
          <div class="chips">${chips(MR.macros(r.items, r.serves).serve)}</div>
          <div class="my-actions">
            ${d.plan && allowed ? `<button class="btn btn-ghost btn-sm" type="button" data-use="${r.id}">Add to plan</button>` : ''}
            <button class="btn btn-link btn-sm" type="button" data-edit-recipe="${r.id}">Edit</button>
            ${d.targets && allowed ? `<button class="icon-btn" type="button" data-week-fav="${r.id}" aria-label="Add to a day of the week">${ICONS.calendar}</button>` : ''}
            ${d.targets ? `<button class="icon-btn" type="button" data-cart-fav="${r.id}" aria-label="Add to shopping cart">${ICONS.cart}</button>` : ''}
            ${heartButton(r.id)}
          </div>
        </div>`;
      }).join('')}
      <button class="btn btn-ghost btn-block" type="button" data-new-recipe>+ Create a recipe</button>
    </div>`;
  }

  function renderFavourites() {
    renderMyRecipes();
    const favs = state.data.favourites;
    const el = $('#fav-list');
    if (!favs.length) {
      el.innerHTML = `<div class="card empty">
        <p class="empty-icon">${ICONS.heart}</p>
        <p>No favourites yet. Tap the heart on any meal in your plan to save it here for quick recall.</p>
      </div>`;
      return;
    }
    el.innerHTML = SLOTS.map((slot) => {
      const ids = favs.filter((id) => P.recipeById(id).slot === slot.key);
      if (!ids.length) return '';
      return `<div class="card fav-group">
        <h2>${slot.label}</h2>
        ${ids.map((id) => favRow(id, (allowed) =>
          `${state.data.plan && allowed ? `<button class="btn btn-ghost btn-sm" type="button" data-use="${id}">Add to plan</button>` : ''}
           ${state.data.targets && allowed ? `<button class="icon-btn" type="button" data-week-fav="${id}" aria-label="Add to a day of the week">${ICONS.calendar}</button>` : ''}
           ${state.data.targets ? `<button class="icon-btn" type="button" data-cart-fav="${id}" aria-label="Add to shopping cart">${ICONS.cart}</button>` : ''}
           ${heartButton(id)}`)).join('')}
      </div>`;
    }).join('');
  }

  $('#view-favourites').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-recipe]');
    if (edit) return openEditor(edit.dataset.editRecipe);
    if (e.target.closest('[data-new-recipe]')) return openEditor();
    const use = e.target.closest('[data-use]');
    const fav = e.target.closest('[data-fav]');
    const cart = e.target.closest('[data-cart-fav]');
    const week = e.target.closest('[data-week-fav]');
    if (week) {
      pickDaysForRecipe(week.dataset.weekFav);
    } else if (cart) {
      addToCart([P.fitFor(cart.dataset.cartFav, state.data.targets)]);
    } else if (use) {
      const slot = P.recipeById(use.dataset.use).slot;
      useRecipe(use.dataset.use);
      show('plan');
      toast(`Added to ${slotLabel(slot).toLowerCase()}`);
    } else if (fav) {
      toggleFavourite(fav.dataset.fav);
      renderFavourites();
    }
  });

  // Bottom sheet listing favourites for one meal slot.
  const sheet = $('#sheet');
  function openFavouritePicker(slotKey) {
    const current = state.data.plan.meals[slotKey];
    const ids = state.data.favourites.filter((id) => P.recipeById(id).slot === slotKey && (!current || id !== current.id));
    $('#sheet-title').textContent = 'Favourite ' + slotLabel(slotKey).toLowerCase() + 's';
    $('#sheet-body').innerHTML = ids.map((id) => favRow(id, (allowed) =>
      allowed ? `<button class="btn btn-ghost btn-sm" type="button" data-use="${id}">Use</button>` : '')).join('');
    sheet.showModal();
  }
  $('#sheet-body').addEventListener('click', (e) => {
    const use = e.target.closest('[data-use]');
    if (!use) return;
    useRecipe(use.dataset.use);
    sheet.close();
  });
  $('#sheet-close').addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  // ---------- Find a meal: search and filters ----------
  const FIND_PAGE = 20;
  const FIND_TIMES = [10, 20, 30];
  const FIND_TAGS = [
    ['fits', 'Fits my targets'], ['protein', 'High protein'], ['prep', 'Meal prep'], ['mine', 'My recipes'], ['favourite', 'Favourites'],
    ['vegetarian', 'Vegetarian'], ['vegan', 'Vegan'], ['noGluten', 'No gluten'], ['noDairy', 'No dairy'],
  ];
  let finder = null;

  // dayKey: fill that day of the week instead of today's plan.
  function openFinder(slotKey, dayKey) {
    const d = state.data;
    const day = dayKey ? { meals: d.week[dayKey] } : d.plan;
    const label = slotLabel(slotKey).toLowerCase();
    finder = {
      slotKey, dayKey, shown: FIND_PAGE, filters: { fits: true, levels: [] },
      list: P.browseMeals(slotKey, d.targets, d.prefs, d.favourites, day),
      current: day.meals[slotKey] && day.meals[slotKey].id,
    };
    if (dayKey) fillTarget = { dayKey, slotKey };
    const cuisines = {};
    finder.list.forEach(({ recipe: r }) => { cuisines[r.cuisine] = (cuisines[r.cuisine] || 0) + 1; });
    const pill = (type, attrs, text) => `<label class="pill"><input type="${type}" ${attrs}><span>${text}</span></label>`;
    const tag = ([k, text]) => pill('checkbox', `data-find-tag="${k}"${finder.filters[k] ? ' checked' : ''}`, text);
    $('#sheet-title').textContent = `Find a ${label}${dayKey ? ' for ' + W.dayLabel(dayKey) : ''}`;
    $('#sheet-body').innerHTML = `<div id="finder">
      <input class="search" type="search" data-find-q placeholder="Search meals or ingredients" aria-label="Search meals or ingredients" autocomplete="off">
      <div class="find-group" role="group" aria-label="Difficulty">${P.COMPLEXITIES.map((l) => pill('checkbox', `data-find-level="${l}"`, l)).join('')}</div>
      <div class="find-group" role="group" aria-label="Time">${pill('radio', 'name="find-time" value="" checked', 'Any time')}${FIND_TIMES.map((n) => pill('radio', `name="find-time" value="${n}"`, `≤ ${n} min`)).join('')}</div>
      <div class="find-group" role="group" aria-label="Type">${FIND_TAGS.slice(0, 3).map(tag).join('')}</div>
      <details class="find-more"><summary>More filters</summary>
      <div class="find-group" role="group" aria-label="Favourites and diet">${FIND_TAGS.slice(3).map(tag).join('')}</div>
      <select data-find-cuisine aria-label="Cuisine"><option value="">All cuisines</option>${Object.keys(cuisines).sort().map((c) => `<option value="${esc(c)}">${esc(c)} (${cuisines[c]})</option>`).join('')}</select>
      </details>
      <div class="find-count"><span class="hint" id="find-count" role="status"></span><button class="btn btn-link btn-sm" type="button" data-find-clear>Clear filters</button></div>
      <div id="find-results"></div>
      <button class="btn btn-link btn-block" type="button" data-create-recipe>+ Create my own recipe</button>
    </div>`;
    renderFinder();
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }

  function renderFinder() {
    const { list, filters, shown, current, dayKey } = finder;
    const found = P.filterMeals(list, filters, state.data.favourites);
    $('#find-count').textContent = `${found.length} of ${list.length} meals`;
    const more = FIND_TAGS.slice(3).filter(([k]) => filters[k]).length + (filters.cuisine ? 1 : 0);
    $('.find-more > summary').textContent = 'More filters' + (more ? ` (${more})` : '');
    $('[data-find-clear]').hidden = found.length === list.length;
    $('#find-results').innerHTML = found.slice(0, shown).map(({ recipe: r, fit, fits }) => `<div class="find-item">
        <div class="fav-row">
          <div class="fav-main">
            <p class="fav-name">${esc(r.name)}</p>
            <p class="fav-meta">${esc(r.cuisine)} · ${r.mins} min · ${P.complexityOf(r)}${fit.pieces ? ' · ' + esc(piecesText(r.batch, fit.pieces)) : ''}${fits ? '' : ' · <span class="warn-text">may miss your targets</span>'}</p>
            <div class="chips">${chips(fit.macros)}</div>
          </div>
          <div class="fav-actions">${r.id === current ? '<span class="hint">Current</span>'
            : `<button class="btn btn-ghost btn-sm" type="button" ${dayKey ? 'data-fill' : 'data-use'}="${r.id}" aria-label="Use ${esc(r.name)}">Use</button>`}</div>
        </div>
        ${recipeDetails(r, fit)}
      </div>`).join('') + (found.length > shown ? '<button class="btn btn-ghost btn-block" type="button" data-find-more>Show more</button>' : '') +
      (found.length ? '' : '<p class="empty">No meals match. Try removing a filter.</p>');
  }

  $('#sheet-body').addEventListener('input', (e) => {
    const t = e.target;
    if (!finder || !t.closest('#finder')) return;
    const f = finder.filters;
    if (t.matches('[data-find-q]')) f.q = t.value;
    else if (t.dataset.findLevel) f.levels = [...document.querySelectorAll('[data-find-level]:checked')].map((x) => x.dataset.findLevel);
    else if (t.name === 'find-time') f.maxMins = +t.value || 0;
    else if (t.dataset.findTag) f[t.dataset.findTag] = t.checked;
    else if (t.matches('[data-find-cuisine]')) f.cuisine = t.value;
    finder.shown = FIND_PAGE;
    renderFinder();
  });

  $('#sheet-body').addEventListener('click', (e) => {
    if (e.target.closest('[data-find-week]')) {
      openFinder(fillTarget.slotKey, fillTarget.dayKey);
    } else if (e.target.closest('[data-find-more]')) {
      finder.shown += FIND_PAGE;
      renderFinder();
    } else if (e.target.closest('[data-find-clear]')) {
      const box = $('#finder');
      box.querySelector('[data-find-q]').value = '';
      box.querySelector('[data-find-cuisine]').value = '';
      box.querySelectorAll('input[type=checkbox]').forEach((x) => { x.checked = false; });
      box.querySelector('input[name="find-time"][value=""]').checked = true;
      finder.filters = { levels: [] };
      finder.shown = FIND_PAGE;
      renderFinder();
    }
  });

  // ---------- My recipes: create, edit, delete ----------
  let draft = null; // recipe being edited: { id?, name, slot, mins, serves, steps, items: [{ food, g, byUnit }], dirty }
  let foodDraft = null; // key of the user's ingredient being edited, or 'new'

  const amountNow = (it) => (it.byUnit ? it.g / FOODS[it.food].unit.g : it.g);
  const draftItems = () => draft.items.filter((it) => it.g > 0).map((it) => [it.food, it.g]);

  function openEditor(id, slotKey) {
    const r = id && state.data.myRecipes.find((x) => x.id === id);
    draft = r
      ? { id: r.id, name: r.name, slot: r.slot, mins: r.mins, serves: r.serves, steps: r.steps.join('\n'), items: r.items.map(([food, g]) => ({ food, g, byUnit: !!FOODS[food].unit })) }
      : { name: '', slot: slotKey || 'dinner', mins: 20, serves: 1, steps: '', items: [] };
    showEditor();
  }

  function showEditor() {
    finder = null;
    foodDraft = null;
    $('#sheet-title').textContent = draft.id ? 'Edit recipe' : 'Create a recipe';
    $('#sheet-body').innerHTML = `<form id="recipe-form" class="recipe-form" novalidate autocomplete="off">
      <label class="field"><span>Recipe name</span><input class="search" type="text" name="name" maxlength="80" value="${esc(draft.name)}" placeholder="e.g. Mum's chicken soup"></label>
      <div class="grid">
        <label class="field"><span>Meal</span><select name="slot">${SLOTS.map((s) => `<option value="${s.key}"${s.key === draft.slot ? ' selected' : ''}>${s.label}</option>`).join('')}</select></label>
        <label class="field"><span>Serves</span><input type="number" inputmode="numeric" name="serves" min="1" max="50" value="${draft.serves}"></label>
        <label class="field"><span>Minutes</span><input type="number" inputmode="numeric" name="mins" min="1" max="1440" value="${draft.mins}"></label>
      </div>
      <h4>Ingredients <small>for the whole recipe</small></h4>
      <div id="rf-items"></div>
      <input class="search" type="search" id="rf-search" placeholder="Search to add an ingredient" aria-label="Search to add an ingredient">
      <div id="rf-found"></div>
      <div id="rf-food"></div>
      <div class="rf-macros" id="rf-macros" role="status"></div>
      <label class="field"><span>Method (optional, one step per line)</span><textarea name="steps" rows="4" maxlength="6000">${esc(draft.steps)}</textarea></label>
      <p class="hint warn" id="rf-error" role="alert"></p>
      <button class="btn btn-primary btn-block" type="submit">Save recipe</button>
      ${draft.id ? '<button class="btn btn-link btn-block warn-text" type="button" data-rf-delete>Delete recipe</button>' : ''}
    </form>`;
    renderDraftItems();
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }

  function renderDraftItems() {
    $('#rf-items').innerHTML = draft.items.map((it, i) => {
      const n = FOODS[it.food];
      const unit = n.ml ? 'ml' : 'g';
      const mine = MR.isMine(it.food);
      return `<div class="rf-item">
        <span class="rf-name">${esc(n.name)}${mine ? ` <button class="btn-text" type="button" data-rf-edit-food="${it.food}">Edit</button>` : ''}</span>
        <input type="number" inputmode="decimal" min="0" step="any" data-rf-amount="${i}" value="${+amountNow(it).toFixed(2) || ''}" aria-label="Amount of ${esc(n.name)}">
        ${n.unit ? `<select data-rf-unit="${i}" aria-label="Unit for ${esc(n.name)}"><option value="unit"${it.byUnit ? ' selected' : ''}>${esc(n.unit.many)}</option><option value="g"${it.byUnit ? '' : ' selected'}>${unit}</option></select>` : `<span class="rf-unit">${unit}</span>`}
        <button class="icon-btn" type="button" data-rf-remove="${i}" aria-label="Remove ${esc(n.name)}">${ICONS.close}</button>
      </div>`;
    }).join('') || '<p class="hint">Nothing added yet. Search below to add your first ingredient.</p>';
    renderDraftMacros();
  }

  function renderDraftMacros() {
    const m = MR.macros(draftItems(), draft.serves);
    $('#rf-macros').innerHTML = `<p class="fav-name">${draft.serves > 1 ? 'Each serve' : 'Macros for this recipe'}</p>
      <div class="chips">${chips(m.serve)}</div>
      ${draft.serves > 1 ? `<p class="hint">Whole recipe (${draft.serves} serves): ${r0(m.total.kcal).toLocaleString()} kcal · P ${r0(m.total.p)} · C ${r0(m.total.c)} · F ${r0(m.total.f)} g</p>`
        : '<p class="hint">In your plan, the portion is scaled to suit your targets.</p>'}`;
  }

  function renderFoodSearch() {
    const q = $('#rf-search').value.trim();
    $('#rf-found').innerHTML = !q ? '' : `${MR.searchFoods(q, 8).map((k) => {
      const n = FOODS[k];
      return `<button class="rf-hit" type="button" data-rf-add="${k}"><b>${esc(n.name)}</b><small>${r0(n.kcal)} kcal · P ${n.p} · C ${n.c} · F ${n.f} per 100 ${n.ml ? 'ml' : 'g'}</small></button>`;
    }).join('') || '<p class="hint">No matching ingredients.</p>'}
      <button class="btn btn-link btn-sm" type="button" data-rf-new-food>+ Add “${esc(q)}” as my own ingredient</button>`;
  }

  // Inline form for an ingredient that isn't in the app, from its nutrition label.
  function openFoodForm(key, name) {
    foodDraft = key || 'new';
    const n = key ? FOODS[key] : { name: name || '', flags: [] };
    const field = (k, label, unit) => `<label class="field"><span>${label}</span><div class="input-wrap"><input type="number" inputmode="decimal" step="any" min="0" data-ff="${k}" value="${n[k] === undefined ? '' : n[k]}"><em>${unit}</em></div></label>`;
    $('#rf-found').innerHTML = '';
    $('#rf-search').value = '';
    $('#rf-food').innerHTML = `<div class="rf-food">
      <h4>${key ? 'Edit' : 'New'} ingredient</h4>
      <p class="hint">Copy these from the “per 100 g” column on the packet.</p>
      <label class="field"><span>Name</span><input class="search" type="text" data-ff="name" maxlength="60" value="${esc(n.name)}"></label>
      <div class="rf-pair">
        <label class="field"><span>Energy</span><input type="number" inputmode="decimal" step="any" min="0" data-ff="energy" value="${n.kcal === undefined ? '' : n.kcal}"></label>
        <label class="field"><span>Energy unit</span><select data-ff="energyUnit"><option value="kj"${key ? '' : ' selected'}>kJ</option><option value="kcal"${key ? ' selected' : ''}>Calories (kcal)</option></select></label>
      </div>
      <div class="grid">${field('p', 'Protein', 'g')}${field('c', 'Carbs', 'g')}${field('f', 'Fat', 'g')}</div>
      <label class="field"><span>Measured in</span><select data-ff="ml"><option value="">Grams (per 100 g)</option><option value="1"${n.ml ? ' selected' : ''}>Millilitres (per 100 ml)</option></select></label>
      <p class="hint">Contains (used for diet and allergy filters):</p>
      <div class="find-group">${MR.CONTAINS.map((c) => `<label class="pill"><input type="checkbox" data-ff-flag="${c.key}"${n.flags.includes(c.key) ? ' checked' : ''}><span>${c.label}</span></label>`).join('')}</div>
      <p class="hint warn" id="ff-error" role="alert"></p>
      <div class="rf-pair">
        <button class="btn btn-link" type="button" data-ff-cancel>Cancel</button>
        <button class="btn btn-ghost" type="button" data-ff-save>${key ? 'Save changes' : 'Add ingredient'}</button>
      </div>
    </div>`;
    $('#rf-food [data-ff="name"]').focus();
  }

  function saveFoodForm() {
    const box = $('#rf-food');
    const val = (k) => box.querySelector(`[data-ff="${k}"]`).value;
    const n = (k) => (val(k).trim() === '' ? NaN : parseFloat(val(k)));
    const err = (m) => { $('#ff-error').textContent = m; };
    const kcal = val('energyUnit') === 'kj' ? n('energy') / MR.KJ_PER_KCAL : n('energy');
    if (!val('name').trim()) return err('Give the ingredient a name.');
    if ([kcal, n('p'), n('c'), n('f')].some(isNaN)) return err('Fill in energy, protein, carbs and fat. Use 0 if there is none.');
    const food = MR.cleanFood({
      name: val('name'), kcal: Math.round(kcal * 10) / 10, p: n('p'), c: n('c'), f: n('f'), ml: !!val('ml'),
      flags: [...box.querySelectorAll('[data-ff-flag]:checked')].map((x) => x.dataset.ffFlag),
    });
    if (!food || food.p + food.c + food.f > 101) return err('Those numbers are too high for 100 g. Check you used the “per 100 g” column.');
    if (!MR.caloriesLookRight(food) && box.dataset.confirmed !== JSON.stringify(food)) {
      box.dataset.confirmed = JSON.stringify(food);
      return err('The energy doesn\'t match the protein, carbs and fat. Check whether it\'s kJ or calories, or tap the button again to keep it.');
    }
    const d = state.data;
    const editing = foodDraft !== 'new';
    if (!editing && Object.keys(d.myFoods).length >= MR.LIMITS.foods) return err('You\'ve reached the limit for your own ingredients.');
    const key = editing ? foodDraft : MR.newId();
    d.myFoods[key] = food;
    MR.register(d);
    if (editing) refreshMyMeals(d.myRecipes.filter((r) => r.items.some(([f]) => f === key)).map((r) => r.id));
    else { draft.items.push({ food: key, g: 100, byUnit: false }); draft.dirty = true; }
    save();
    foodDraft = null;
    delete box.dataset.confirmed;
    box.innerHTML = '';
    renderDraftItems();
  }

  // After a user recipe changes or goes: refit it wherever it's used, or take it out.
  function refreshMyMeals(ids) {
    const d = state.data;
    if (!ids.length) return;
    const hit = (m) => m && ids.includes(m.id);
    const still = (id, slotKey) => { const r = P.recipeById(id); return r && (!slotKey || r.slot === slotKey); };
    d.favourites = d.favourites.filter((id) => still(id));
    if (d.plan && d.targets) {
      SLOTS.forEach((s) => {
        if (d.plan.history && d.plan.history[s.key]) d.plan.history[s.key] = d.plan.history[s.key].filter((m) => !hit(m));
        if (hit(d.plan.meals[s.key])) d.plan.meals[s.key] = still(d.plan.meals[s.key].id, s.key) ? P.fitFor(d.plan.meals[s.key].id, d.targets, d.plan) : null;
      });
      P.enforcePrefs(d.plan, d.targets, d.prefs, d.favourites);
    }
    W.DAYS.forEach((day) => SLOTS.forEach((s) => {
      const m = d.week[day.key][s.key];
      if (hit(m)) d.week[day.key][s.key] = still(m.id, s.key) ? W.fitForDay(d.week, day.key, m.id, d.targets) : null;
    }));
    d.cart.entries = d.cart.entries.filter((e) => still(e.recipeId));
    if (d.targets) {
      d.cart.entries.filter((e) => ids.includes(e.recipeId)).forEach((e) => {
        const m = P.fitFor(e.recipeId, d.targets);
        delete e.pieces;
        delete e.makes;
        Object.assign(e, { items: m.items, kcal: r0(m.macros.kcal) }, m.pieces ? { pieces: m.pieces, makes: m.makes } : {});
      });
    }
  }

  function afterMyRecipesChanged() {
    save();
    if (state.data.plan) renderPlan();
    updateShopBadge();
    if (state.view === 'week') renderWeek();
    if (state.view === 'shop') renderShop();
    if (state.view === 'favourites') renderFavourites();
  }

  function saveDraft() {
    const d = state.data;
    const err = (m) => { $('#rf-error').textContent = m; };
    if (foodDraft) return err('Finish or cancel the ingredient you\'re adding first.');
    if (!draft.name.trim()) return err('Give your recipe a name.');
    if (!draft.items.length) return err('Add at least one ingredient.');
    if (draft.items.some((it) => !(it.g >= 0.1 && it.g <= 20000))) return err('Enter an amount for every ingredient.');
    if (!(draft.serves >= 1 && draft.serves <= 50)) return err('Serves must be between 1 and 50.');
    if (!(draft.mins >= 1 && draft.mins <= 1440)) return err('Enter how many minutes it takes.');
    if (!draft.id && d.myRecipes.length >= MR.LIMITS.recipes) return err('You\'ve reached the limit for your own recipes.');
    const isNew = !draft.id;
    const rec = MR.cleanRecipe({
      id: draft.id || MR.newId(), name: draft.name, slot: draft.slot, mins: draft.mins, serves: draft.serves,
      items: draftItems(), steps: draft.steps.split('\n'),
    }, (k) => !!FOODS[k]);
    if (!rec) return err('Something in this recipe isn\'t valid. Check the amounts.');
    const i = d.myRecipes.findIndex((r) => r.id === rec.id);
    if (i >= 0) d.myRecipes[i] = rec;
    else d.myRecipes.unshift(rec);
    MR.register(d);
    if (!isNew) refreshMyMeals([rec.id]);
    draft = null;
    sheet.close();
    afterMyRecipesChanged();
    if (state.view !== 'favourites') show('favourites');
    const allowed = P.recipeAllowed(P.recipeById(rec.id), d.prefs);
    toast(isNew ? 'Recipe saved' : 'Recipe updated', isNew && d.plan && allowed ? { label: 'Add to plan', run: () => { useRecipe(rec.id); show('plan'); } } : null);
  }

  function deleteMyRecipe(id) {
    const d = state.data;
    const previous = clone(d);
    d.myRecipes = d.myRecipes.filter((r) => r.id !== id);
    MR.register(d);
    refreshMyMeals([id]);
    draft = null;
    sheet.close();
    afterMyRecipesChanged();
    toast('Recipe deleted', { label: 'Undo', run: () => { state.data = previous; MR.register(previous); afterMyRecipesChanged(); } });
  }

  $('#sheet-body').addEventListener('input', (e) => {
    const t = e.target;
    if (!draft || !t.closest('#recipe-form')) return;
    if (t.id === 'rf-search') return renderFoodSearch();
    if (t.dataset.ff || t.dataset.ffFlag) return;
    draft.dirty = true;
    $('#rf-error').textContent = '';
    if (t.dataset.rfAmount) {
      const it = draft.items[t.dataset.rfAmount];
      const v = parseFloat(t.value) || 0;
      it.g = it.byUnit ? v * FOODS[it.food].unit.g : v;
    } else if (t.dataset.rfUnit) {
      draft.items[t.dataset.rfUnit].byUnit = t.value === 'unit';
      return renderDraftItems();
    } else if (t.name === 'serves' || t.name === 'mins') {
      draft[t.name] = Math.round(parseFloat(t.value)) || 0;
    } else if (t.name) {
      draft[t.name] = t.value;
    }
    renderDraftMacros();
  });

  $('#sheet-body').addEventListener('click', (e) => {
    const create = e.target.closest('[data-create-recipe]');
    if (create) return openEditor(null, finder && finder.slotKey);
    if (!draft || !e.target.closest('#recipe-form')) return;
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.rfAdd) {
      const n = FOODS[b.dataset.rfAdd];
      const at = draft.items.findIndex((it) => it.food === b.dataset.rfAdd);
      if (at < 0 && draft.items.length >= MR.LIMITS.items) { $('#rf-error').textContent = 'That\'s the most ingredients a recipe can have.'; return; }
      if (at < 0) draft.items.push({ food: b.dataset.rfAdd, g: n.unit ? n.unit.g : 100, byUnit: !!n.unit });
      draft.dirty = true;
      $('#rf-search').value = '';
      renderFoodSearch();
      renderDraftItems();
      const input = $(`[data-rf-amount="${at < 0 ? draft.items.length - 1 : at}"]`);
      input.focus();
      input.select();
    } else if (b.dataset.rfRemove) {
      draft.items.splice(+b.dataset.rfRemove, 1);
      draft.dirty = true;
      renderDraftItems();
    } else if (b.hasAttribute('data-rf-new-food')) {
      openFoodForm(null, $('#rf-search').value.trim());
    } else if (b.dataset.rfEditFood) {
      openFoodForm(b.dataset.rfEditFood);
    } else if (b.hasAttribute('data-ff-cancel')) {
      foodDraft = null;
      $('#rf-food').innerHTML = '';
    } else if (b.hasAttribute('data-ff-save')) {
      saveFoodForm();
    } else if (b.hasAttribute('data-rf-delete')) {
      deleteMyRecipe(draft.id);
    }
  });

  $('#sheet-body').addEventListener('submit', (e) => {
    if (e.target.id !== 'recipe-form') return;
    e.preventDefault();
    saveDraft();
  });
  // Enter in the search or ingredient fields shouldn't save the whole recipe.
  $('#sheet-body').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !draft || e.target.tagName !== 'INPUT' || !e.target.closest('#recipe-form')) return;
    e.preventDefault();
    if (e.target.dataset.ff) saveFoodForm();
  });

  // Closing by accident shouldn't lose a half-written recipe.
  sheet.addEventListener('close', () => {
    if (!draft) return;
    const kept = draft;
    draft = null;
    if (kept.dirty) toast('Recipe not saved', { label: 'Keep editing', run: () => { draft = kept; showEditor(); } });
  });

  // ---------- Report an issue with a recipe ----------
  const REPORT_CATEGORIES = [
    ['amounts', 'Ingredients or amounts'], ['method', 'Method or cooking time'], ['macros', 'Calories or macros'],
    ['allergens', 'Allergy or diet'], ['taste', 'Taste or texture'], ['other', 'Something else'],
  ];
  const REPORT_STATUS = { new: 'Waiting for review', fixed: 'Recipe updated', declined: 'Reviewed, no change' };
  let report = null; // the report being written: { recipe, portion, category, details }

  // Reports go to the app's database, so they need an account. Your own recipes can just be edited.
  const reportButton = (r) => (Cloud.enabled && state.user && r.source !== 'user'
    ? `<button class="btn btn-link btn-sm" type="button" data-report="${r.id}">Report an issue with this recipe</button>` : '');

  function openReport() {
    finder = null;
    $('#sheet-title').textContent = 'Report an issue';
    $('#sheet-body').innerHTML = `<form id="report-form" class="recipe-form" novalidate>
      <p class="fav-name">${esc(report.recipe.name)}</p>
      <label class="field"><span>What's it about?</span><select name="category">${REPORT_CATEGORIES.map(([k, label]) => `<option value="${k}"${k === report.category ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="field"><span>What's wrong, and what would fix it?</span><textarea name="details" rows="5" maxlength="1000" placeholder="e.g. Too dry. It needs about 100 ml more milk.">${esc(report.details)}</textarea></label>
      <p class="hint">Reports are reviewed daily. You'll see the answer under Me.</p>
      <p class="hint warn" id="report-error" role="alert"></p>
      <button class="btn btn-primary btn-block" type="submit">Send report</button>
    </form>`;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-report]');
    if (!b) return;
    // The amounts on screen, since portions are different for everyone.
    const portion = [...b.closest('.recipe').querySelectorAll('.ingredients li')]
      .map((li) => [...li.children].map((x) => x.textContent).join(': ')).join('\n').slice(0, 2000);
    report = { recipe: P.recipeById(b.dataset.report), portion, category: 'amounts', details: '' };
    openReport();
  });

  $('#sheet-body').addEventListener('input', (e) => {
    if (report && e.target.closest('#report-form')) report[e.target.name] = e.target.value;
  });

  $('#sheet-body').addEventListener('submit', async (e) => {
    if (e.target.id !== 'report-form') return;
    e.preventDefault();
    const sending = report;
    const btn = e.target.querySelector('[type="submit"]');
    const err = e.target.querySelector('#report-error');
    if (sending.details.trim().length < 5) { err.textContent = 'Write a few words about what\'s wrong.'; return; }
    err.textContent = '';
    btn.disabled = true;
    try {
      await Cloud.sendReport({
        recipe_id: sending.recipe.id, recipe_name: sending.recipe.name,
        category: sending.category, details: sending.details.trim(), portion: sending.portion,
      });
      if (report === sending) {
        report = null;
        sheet.close();
      }
      toast('Report sent. Thanks!');
      if (state.view === 'me') renderReports();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });

  sheet.addEventListener('close', () => {
    if (!report) return;
    const kept = report;
    report = null;
    if (kept.details.trim()) toast('Report not sent', { label: 'Keep writing', run: () => { report = kept; openReport(); } });
  });

  async function renderReports() {
    const el = $('#my-reports');
    const user = state.user;
    el.hidden = true;
    el.innerHTML = '';
    if (!Cloud.enabled || !user || user.offline) return;
    let list;
    try {
      list = await Cloud.myReports(user.uid);
    } catch (e) {
      console.warn('Reports unavailable', e);
      return;
    }
    if (state.user !== user || !list.length) return;
    el.innerHTML = `<h2>My recipe reports</h2>${list.map((r) => `<div class="my-row">
      <p class="fav-name">${esc(r.recipe_name)}</p>
      <p class="fav-meta">${esc(new Date(r.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))} · ${esc(REPORT_STATUS[r.status] || r.status)}</p>
      <p class="report-text">${esc(r.details)}</p>
      ${r.reply ? `<p class="report-reply"><b>Reply:</b> ${esc(r.reply)}</p>` : ''}
    </div>`).join('')}`;
    el.hidden = false;
  }

  // ---------- Week calendar ----------
  const isToday = (dayKey) => dayKey === W.todayKey();
  const listNames = (names) => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0]);

  // Sheet with Mon–Sun checkboxes. `slots` are the meal slots that would be filled on each day.
  let dayPick = null;
  function openDayPicker(title, slots, apply) {
    const week = state.data.week;
    dayPick = { apply };
    $('#sheet-title').textContent = title;
    $('#sheet-body').innerHTML = `<form id="day-pick" class="day-pick">
      ${W.DAYS.map((day) => {
        const taken = slots.map((s) => week[day.key][s]).filter(Boolean);
        const note = !taken.length ? 'Free'
          : slots.length === 1 ? 'Replaces ' + P.recipeById(taken[0].id).name
          : `Replaces ${taken.length} meal${taken.length > 1 ? 's' : ''}`;
        return `<label class="day-opt">
          <input type="checkbox" name="day" value="${day.key}">
          <span><b>${day.label}${isToday(day.key) ? ' · Today' : ''}</b><small>${esc(note)}</small></span>
        </label>`;
      }).join('')}
      <button class="btn btn-primary btn-block" type="submit">Add to week</button>
    </form>`;
    sheet.showModal();
  }

  // One recipe on chosen days, each portion balanced against that day's other meals.
  function pickDaysForRecipe(recipeId) {
    const d = state.data;
    const recipe = P.recipeById(recipeId);
    openDayPicker(`Add ${recipe.name} to…`, [recipe.slot],
      (dayKey) => W.assign(d.week, dayKey, W.fitForDay(d.week, dayKey, recipeId, d.targets)));
  }

  $('#btn-day-week').addEventListener('click', () => {
    const meals = SLOTS.map((s) => state.data.plan.meals[s.key]).filter(Boolean);
    openDayPicker("Add this day's meals to…", meals.map((m) => P.recipeById(m.id).slot),
      (dayKey) => meals.forEach((m) => W.assign(state.data.week, dayKey, m)));
  });

  $('#sheet-body').addEventListener('submit', (e) => {
    if (e.target.id !== 'day-pick') return;
    e.preventDefault();
    const days = [...e.target.elements.day].filter((c) => c.checked).map((c) => c.value);
    if (!days.length) return toast('Pick at least one day');
    days.forEach((dayKey) => dayPick.apply(dayKey));
    save();
    sheet.close();
    if (state.view === 'week') renderWeek();
    toast('Added to ' + listNames(days.map((k) => W.DAYS.find((x) => x.key === k).short)), { label: 'View', run: () => show('week') });
  });

  // Sheet for filling or changing one slot on one day.
  let fillTarget = null;
  function openSlotPicker(dayKey, slotKey) {
    const d = state.data;
    const current = d.week[dayKey][slotKey];
    fillTarget = { dayKey, slotKey };
    const planMeal = d.plan && d.plan.meals[slotKey];
    const ids = [];
    if (planMeal) ids.push(planMeal.id);
    d.favourites.forEach((id) => {
      if (P.recipeById(id).slot === slotKey && !ids.includes(id) && P.recipeAllowed(P.recipeById(id), d.prefs)) ids.push(id);
    });
    const choices = ids.filter((id) => !current || id !== current.id);
    $('#sheet-title').textContent = `${slotLabel(slotKey)} on ${W.dayLabel(dayKey)}`;
    $('#sheet-body').innerHTML = `
      <button class="btn btn-ghost btn-block" type="button" data-fill-suggest>${ICONS.swap} Suggest a ${slotLabel(slotKey).toLowerCase()}</button>
      <button class="btn btn-ghost btn-block" type="button" data-find-week>${ICONS.search} Find a ${slotLabel(slotKey).toLowerCase()}</button>
      ${choices.map((id) => {
        const r = P.recipeById(id);
        const fit = W.fitForDay(d.week, dayKey, id, d.targets);
        const from = planMeal && id === planMeal.id ? 'From your plan' : 'Favourite';
        return `<div class="fav-row">
          <div class="fav-main">
            <p class="fav-name">${esc(r.name)}</p>
            <p class="fav-meta">${from} · ${esc(r.cuisine)} · ${r.mins} min · ${P.complexityOf(r)}${fit.pieces ? ' · ' + esc(piecesText(r.batch, fit.pieces)) : ''}</p>
            <div class="chips">${chips(fit.macros)}</div>
          </div>
          <div class="fav-actions"><button class="btn btn-ghost btn-sm" type="button" data-fill="${id}">Use</button></div>
        </div>`;
      }).join('')}
      ${choices.length ? '' : '<p class="hint">Favourite meals you like and they\'ll show up here.</p>'}`;
    sheet.showModal();
  }

  $('#sheet-body').addEventListener('click', (e) => {
    const fill = e.target.closest('[data-fill]');
    const suggest = e.target.closest('[data-fill-suggest]');
    if (!fillTarget || (!fill && !suggest)) return;
    const d = state.data;
    const { dayKey, slotKey } = fillTarget;
    if (fill) {
      W.assign(d.week, dayKey, W.fitForDay(d.week, dayKey, fill.dataset.fill, d.targets));
    } else {
      const temp = { meals: clone(d.week[dayKey]) };
      P.swapMeal(temp, slotKey, d.targets, d.prefs, d.favourites);
      if (!temp.meals[slotKey]) return toast(`No ${slotLabel(slotKey).toLowerCase()} recipes match your preferences`);
      d.week[dayKey][slotKey] = temp.meals[slotKey];
    }
    save();
    sheet.close();
    renderWeek();
  });

  function dayStatus(week, dayKey) {
    const n = W.dayMeals(week, dayKey).length;
    if (!n) return '';
    if (n < SLOTS.length) return `<span class="day-status">${SLOTS.length - n} to add</span>`;
    const dev = P.dayDeviation(W.dayTotals(week, dayKey), state.data.targets);
    return dev <= P.DAY_TOLERANCE
      ? '<span class="day-status ok">On target</span>'
      : `<span class="day-status off">${Math.round(dev * 100)}% off target</span>`;
  }

  function weekRow(dayKey, slot, meal) {
    if (!meal) {
      return `<div class="wk-meal wk-empty">
        <span class="wk-slot">${slot.label}</span>
        <button class="btn btn-link btn-sm" type="button" data-wk-fill="${slot.key}">+ Add</button>
      </div>`;
    }
    const r = P.recipeById(meal.id);
    const allowed = P.recipeAllowed(r, state.data.prefs);
    return `<details class="wk-meal">
      <summary>
        <span class="wk-slot">${slot.label}</span>
        <span class="wk-name">${esc(r.name)}${r.batch && meal.pieces ? ` <small>· ${esc(piecesText(r.batch, meal.pieces))}</small>` : ''}</span>
        <span class="wk-kcal">${r0(meal.macros.kcal)} kcal</span>
      </summary>
      <div class="wk-body">
        <div class="chips">${chips(meal.macros)}</div>
        ${allowed ? '' : '<p class="hint warn-text">This meal doesn\'t match your current preferences.</p>'}
        ${recipeBody(r, meal)}
        <div class="wk-actions">
          <button class="btn btn-link btn-sm" type="button" data-wk-fill="${slot.key}">${ICONS.swap} Change</button>
          <button class="btn btn-link btn-sm" type="button" data-wk-remove="${slot.key}">${ICONS.close} Remove</button>
        </div>
      </div>
    </details>`;
  }

  function renderWeek() {
    const { week, targets: t } = state.data;
    const all = W.weekMeals(week);
    const head = `<div class="card week-head">
      <p class="hint">Tap ${ICONS.calendar} on a meal in your plan or favourites to put it on days of the week, or fill a gap below.</p>
      ${all.length ? `<div class="day-links">
        <button class="btn btn-link btn-sm" type="button" data-week-cart>+ Add week to cart (${all.length} meal${all.length > 1 ? 's' : ''})</button>
        <button class="btn btn-link btn-sm" type="button" data-week-clear>Clear week</button>
      </div>` : ''}
    </div>`;
    const days = W.DAYS.map((day) => {
      const n = W.dayMeals(week, day.key).length;
      const tot = W.dayTotals(week, day.key);
      return `<article class="card week-day${isToday(day.key) ? ' today' : ''}" data-day="${day.key}">
        <div class="week-day-head">
          <h2>${day.label}${isToday(day.key) ? ' <span class="today-tag">Today</span>' : ''}</h2>
          ${dayStatus(week, day.key)}
        </div>
        ${n ? `<p class="day-kcal"><b>${r0(tot.kcal).toLocaleString()}</b> / ${r0(t.kcal).toLocaleString()} kcal · P ${r0(tot.p)} · C ${r0(tot.c)} · F ${r0(tot.f)} g</p>` : ''}
        ${SLOTS.map((s) => weekRow(day.key, s, week[day.key][s.key])).join('')}
        ${n ? `<div class="meal-actions">
          <button class="btn" type="button" data-day-cart>${ICONS.cart} Cart</button>
          <button class="btn" type="button" data-day-plan>Open in Plan</button>
          <button class="btn" type="button" data-day-clear>Clear</button>
        </div>` : ''}
      </article>`;
    }).join('');
    $('#week').innerHTML = head + days;
  }

  $('#week').addEventListener('click', (e) => {
    const d = state.data;
    const btn = e.target.closest('button');
    if (!btn) return;
    const dayEl = btn.closest('[data-day]');
    const dayKey = dayEl && dayEl.dataset.day;
    const undoable = (msg) => {
      const previous = clone(d.week);
      return () => toast(msg, { label: 'Undo', run: () => { d.week = previous; save(); renderWeek(); } });
    };
    if (btn.dataset.wkFill) {
      openSlotPicker(dayKey, btn.dataset.wkFill);
    } else if (btn.dataset.wkRemove) {
      const done = undoable(`${slotLabel(btn.dataset.wkRemove)} removed from ${W.dayLabel(dayKey)}`);
      d.week[dayKey][btn.dataset.wkRemove] = null;
      save(); renderWeek(); done();
    } else if (btn.hasAttribute('data-day-clear')) {
      const done = undoable(`${W.dayLabel(dayKey)} cleared`);
      d.week[dayKey] = W.emptyDay();
      save(); renderWeek(); done();
    } else if (btn.hasAttribute('data-week-clear')) {
      const done = undoable('Week cleared');
      d.week = W.emptyWeek();
      save(); renderWeek(); done();
    } else if (btn.hasAttribute('data-day-cart')) {
      addToCart(W.dayMeals(d.week, dayKey));
    } else if (btn.hasAttribute('data-week-cart')) {
      addToCart(W.weekMeals(d.week));
    } else if (btn.hasAttribute('data-day-plan')) {
      // Load this day's meals into the Plan view; empty slots keep the plan's meal.
      const previous = clone(d.plan);
      SLOTS.forEach((s) => { if (d.week[dayKey][s.key]) d.plan.meals[s.key] = clone(d.week[dayKey][s.key]); });
      d.plan.history = {};
      save();
      renderPlan();
      show('plan');
      toast(`${W.dayLabel(dayKey)} opened in Plan`, { label: 'Undo', run: () => { d.plan = previous; save(); renderPlan(); } });
    }
  });

  // ---------- Shopping ----------
  const money = (n) => n.toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });

  function addToCart(meals) {
    const cart = state.data.cart;
    let entry = null;
    meals.forEach((m) => { entry = S.addMeal(cart, m); });
    save();
    updateShopBadge();
    const msg = meals.length > 1
      ? `${meals.length} meals added to cart`
      : `${P.recipeById(entry.recipeId).name} added${entry.times > 1 ? ` (×${entry.times})` : ''}`;
    toast(msg, { label: 'View', run: () => show('shop') });
  }

  function updateShopBadge() {
    const n = S.mealCount(state.data.cart);
    const el = $('#shop-badge');
    el.textContent = n;
    el.hidden = n === 0;
  }

  function groupRows(items, rowHtml) {
    let last = null;
    return items.map((it) => {
      const g = S.GROUP_OF[it.food].group;
      const head = g !== last ? `<h3 class="food-group">${g}</h3>` : '';
      last = g;
      return head + rowHtml(it);
    }).join('');
  }

  const buyText = (it) => `Buy ${it.packs} × ${S.PACKS[it.food].label} · need ${S.formatQty(it.food, it.need)}`;

  // Batch snacks are bought and cooked as whole batches that last several days.
  function batchNote(cart) {
    const plan = S.batchPlan(cart);
    if (!plan.length) return '';
    return `<div class="batch-note">${plan.map((b) => {
      const r = P.recipeById(b.recipeId);
      return `<p><b>${esc(r.name)}:</b> make ${b.batches} batch${b.batches > 1 ? 'es' : ''} (${b.batches * b.makes} ${esc(r.batch.many)}) for the ${esc(piecesText(r.batch, b.pieces))} you'll eat.</p>`;
    }).join('')}</div>`;
  }

  function renderCartBuilder() {
    const cart = state.data.cart;
    if (!cart.entries.length) {
      return `<div class="card empty">
        <p class="empty-icon">${ICONS.cart}</p>
        <p>Your cart is empty. Tap the cart icon on a meal, or <b>Add whole day to cart</b> on your plan.</p>
      </div>`;
    }
    const all = S.aggregate(cart);
    const buy = all.filter((it) => !cart.have.includes(it.food));
    const home = all.filter((it) => cart.have.includes(it.food));
    const entries = cart.entries.map((e) => {
      const r = P.recipeById(e.recipeId);
      const portion = e.pieces && r.batch ? `${esc(piecesText(r.batch, e.pieces))} each time · ${e.kcal} kcal` : `${e.kcal} kcal per serve`;
      return `<div class="cart-row">
        <div class="fav-main">
          <p class="fav-name">${esc(r.name)}</p>
          <p class="fav-meta">${slotLabel(r.slot)} · ${portion}</p>
        </div>
        <div class="stepper" role="group" aria-label="Times to eat ${esc(r.name)}">
          <button type="button" data-dec="${e.key}" aria-label="One fewer">${ICONS.minus}</button>
          <span>${e.times}×</span>
          <button type="button" data-inc="${e.key}" aria-label="One more">${ICONS.plus}</button>
        </div>
        <button class="icon-btn" type="button" data-remove="${e.key}" aria-label="Remove ${esc(r.name)}">${ICONS.close}</button>
      </div>`;
    }).join('');
    const listRow = (it) => {
      const have = cart.have.includes(it.food);
      return `<div class="check-row${have ? ' done' : ''}">
        <div class="check-main">
          <span class="check-name">${esc(FOODS[it.food].name)}</span>
          <span class="check-meta">${buyText(it)}</span>
        </div>
        <button class="have-btn" type="button" data-have="${it.food}" aria-pressed="${have}">${have ? '✓ At home' : 'Have it?'}</button>
      </div>`;
    };
    return `<div class="card">
        <div class="card-head"><h2>Meals</h2><button class="btn btn-link btn-sm" type="button" data-act="clear">Clear</button></div>
        <p class="hint">How many times will you eat each meal? Quantities below multiply automatically.</p>
        ${entries}
        ${batchNote(cart)}
      </div>
      <div class="card">
        <div class="card-head"><h2>Shopping list</h2><span class="hint">${buy.length} to buy · ${home.length} at home</span></div>
        <p class="hint">Tap <b>Have it?</b> for anything you already have at home.</p>
        ${groupRows(buy, listRow)}
        ${home.length ? `<h3 class="food-group">Already at home</h3>${home.map(listRow).join('')}` : ''}
      </div>
      <button class="btn btn-primary btn-block" type="button" data-act="finalise"${buy.length ? '' : ' disabled'}>
        Finalise shopping list (${buy.length} item${buy.length === 1 ? '' : 's'})
      </button>`;
  }

  function priceCell(food, store) {
    const v = (state.data.prices[food] || {})[store.key] || {};
    const age = S.daysOld(v.updated);
    return `<div class="price-cell">
      <div class="price-head">
        <span>${store.label}</span>
        <a href="${S.STORES.find((s) => s.key === store.key).search(S.PACKS[food].search)}" target="_blank" rel="noopener" data-search-food="${food}" data-store="${store.key}">Search ↗</a>
      </div>
      ${v.product ? `<span class="price-product">${v.url ? `<a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.product)} ↗</a>` : esc(v.product)}</span>` : ''}
      <div class="price-input">
        <span>$</span>
        <input type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00"
          data-price="${food}" data-store="${store.key}" value="${v.price > 0 ? v.price : ''}" aria-label="${store.label} price per pack">
      </div>
      <label class="sale"><input type="checkbox" data-special="${food}" data-store="${store.key}"${v.special ? ' checked' : ''}> On special</label>
      ${age !== null && age >= S.STALE_DAYS ? `<span class="stale">Price is ${age} days old</span>` : ''}
    </div>`;
  }

  function renderCompareSummary() {
    const items = state.data.cart.final.items;
    const res = S.compare(items, state.data.prices);
    const [w, c] = S.STORES;
    const complete = res[w.key].missing === 0 && res[c.key].missing === 0;
    const cheapest = complete && res[w.key].total !== res[c.key].total
      ? (res[w.key].total < res[c.key].total ? w : c) : null;
    const tile = (store) => {
      const r = res[store.key];
      const meta = [r.missing ? `${r.missing} missing` : 'All priced', r.specials ? `${r.specials} on special` : ''].filter(Boolean).join(' · ');
      return `<div class="tile${cheapest === store ? ' best' : ''}">
        <span class="tile-label">${store.label}</span>
        <strong>${r.total ? money(r.total) : '–'}</strong>
        <span class="tile-meta">${meta}</span>
      </div>`;
    };
    let verdict;
    const unpriced = items.filter((it) => {
      const p = state.data.prices[it.food] || {};
      return !(p[w.key] && p[w.key].price > 0) || !(p[c.key] && p[c.key].price > 0);
    }).length;
    if (complete) {
      const lower = Math.min(res[w.key].total, res[c.key].total);
      const saveSplit = lower - res.split.total;
      verdict = cheapest
        ? `<b>${cheapest.label}</b> is ${money(Math.abs(res[w.key].total - res[c.key].total))} cheaper for this list.`
        : 'Both stores cost the same for this list.';
      if (saveSplit >= 0.5) verdict += ` Splitting the shop saves another ${money(saveSplit)}.`;
    } else {
      verdict = `Enter both prices for ${unpriced} more item${unpriced === 1 ? '' : 's'} to compare the full list.`;
    }
    return `<h2>Compare prices</h2>
      <div class="tiles">
        ${tile(w)}${tile(c)}
        <div class="tile">
          <span class="tile-label">Best of both</span>
          <strong>${res.split.total ? money(res.split.total) : '–'}</strong>
          <span class="tile-meta">${res.split.picks[w.key]} at ${w.short} · ${res.split.picks[c.key]} at ${c.short}</span>
        </div>
      </div>
      <p class="verdict">${verdict}</p>
      <p class="hint">Enter the shelf price per pack. Prices are saved for next time, and specials change every Wednesday.
        <a href="${w.specials}" target="_blank" rel="noopener">Woolworths specials ↗</a> ·
        <a href="${c.specials}" target="_blank" rel="noopener">Coles specials ↗</a></p>`;
  }

  function bestBadge(food) {
    const s = S.cheaperStore(food, state.data.prices);
    return s ? `Cheaper at ${S.STORES.find((x) => x.key === s).label}` : '';
  }

  function renderFinal() {
    const cart = state.data.cart;
    const items = cart.final.items;
    const got = items.filter((it) => it.got).length;
    const created = new Date(cart.final.createdAt).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    const row = (it) => `<div class="buy-row${it.got ? ' done' : ''}">
      <label class="buy-top">
        <input type="checkbox" data-got="${it.food}"${it.got ? ' checked' : ''}>
        <span class="check-main">
          <span class="check-name">${esc(FOODS[it.food].name)}</span>
          <span class="check-meta">${buyText(it)}</span>
        </span>
      </label>
      <span class="best-badge" data-best-for="${it.food}">${bestBadge(it.food)}</span>
      <div class="price-grid">${S.STORES.map((s) => priceCell(it.food, s)).join('')}</div>
    </div>`;
    return `${S.finalOutOfDate(cart) ? `<div class="notice">
          Your cart has changed since you finalised this list.
          <button class="btn btn-ghost btn-sm" type="button" data-act="refinalise">Update list</button>
        </div>` : ''}
      <div class="card">
        <div class="card-head"><h2>Shopping list</h2><span class="hint">${got} of ${items.length} in trolley</span></div>
        <p class="hint">Finalised ${created}. Tick items off as you shop.</p>
        <button class="btn btn-ghost btn-block" type="button" data-act="edit">Edit list</button>
      </div>
      <div class="card" id="compare-summary">${renderCompareSummary()}</div>
      ${renderCaptureSetup()}
      <div class="card">${groupRows(items, row)}</div>
      <button class="btn btn-link btn-block" type="button" data-act="clear">Clear cart &amp; start again</button>`;
  }

  function renderShop() {
    const cart = state.data.cart;
    $('#shop').innerHTML = cart.final && !cart.editing ? renderFinal() : renderCartBuilder();
    updateShopBadge();
  }

  $('#shop').addEventListener('click', (e) => {
    const cart = state.data.cart;
    const t = e.target;
    const btn = (attr) => t.closest('[' + attr + ']');
    const entry = (key) => cart.entries.find((x) => x.key === key);
    let b;
    if ((b = btn('data-search-food'))) {
      // Lets the capture screen preselect this item when the user comes back.
      local.set('mm.lastSearch', { food: b.dataset.searchFood, store: b.dataset.store, at: Date.now() });
      return;
    }
    if (btn('data-capture-link')) {
      e.preventDefault();
      toast('Drag this button to your bookmarks bar instead of clicking it');
      return;
    }
    if (btn('data-capture-copy')) {
      copyBookmarklet();
      return;
    }
    if ((b = btn('data-inc'))) {
      entry(b.dataset.inc).times++;
    } else if ((b = btn('data-dec'))) {
      const en = entry(b.dataset.dec);
      if (en.times > 1) en.times--;
      else cart.entries = cart.entries.filter((x) => x !== en);
    } else if ((b = btn('data-remove'))) {
      cart.entries = cart.entries.filter((x) => x.key !== b.dataset.remove);
    } else if ((b = btn('data-have'))) {
      const f = b.dataset.have;
      cart.have = cart.have.includes(f) ? cart.have.filter((x) => x !== f) : cart.have.concat(f);
    } else if ((b = btn('data-act'))) {
      const act = b.dataset.act;
      if (act === 'finalise' || act === 'refinalise') {
        S.finalize(cart);
        window.scrollTo(0, 0);
      } else if (act === 'edit') {
        cart.editing = true;
      } else if (act === 'clear') {
        const previous = clone(cart);
        state.data.cart = S.emptyCart();
        save();
        renderShop();
        toast('Cart cleared', { label: 'Undo', run: () => { state.data.cart = previous; save(); renderShop(); } });
        return;
      }
    } else {
      return;
    }
    save();
    renderShop();
  });

  $('#shop').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.got) {
      const it = state.data.cart.final.items.find((x) => x.food === t.dataset.got);
      it.got = t.checked;
      save();
      renderShop();
    } else if (t.dataset.special) {
      setPrice(t.dataset.special, t.dataset.store, { special: t.checked });
    }
  });

  // Prices update in place so typing isn't interrupted by a re-render.
  $('#shop').addEventListener('input', (e) => {
    const t = e.target;
    if (!t.dataset.price) return;
    const v = parseFloat(t.value);
    setPrice(t.dataset.price, t.dataset.store, { price: v > 0 ? Math.round(v * 100) / 100 : null });
  });

  function setPrice(food, store, change) {
    const prices = state.data.prices;
    prices[food] = prices[food] || {};
    const cur = prices[food][store] || { price: null, special: false };
    prices[food][store] = Object.assign({}, cur, change, { updated: new Date().toISOString() });
    save();
    const summary = $('#compare-summary');
    if (summary) summary.innerHTML = renderCompareSummary();
    const badge = document.querySelector(`[data-best-for="${food}"]`);
    if (badge) badge.textContent = bestBadge(food);
  }

  // ---------- One-tap price capture ----------
  const CAPTURE_KEY = 'mm.pendingCapture';
  const LAST_SEARCH_MAX_AGE = 30 * 60 * 1000;
  const session = {
    get() { try { return sessionStorage.getItem(CAPTURE_KEY); } catch (e) { return null; } },
    set(v) { try { sessionStorage.setItem(CAPTURE_KEY, v); } catch (e) { /* ignore */ } },
    clear() { try { sessionStorage.removeItem(CAPTURE_KEY); } catch (e) { /* ignore */ } },
  };
  const bookmarkletUrl = () => C.bookmarklet(location.origin + location.pathname);

  function renderCaptureSetup() {
    return `<details class="card calc capture-setup">
      <summary>Set up one-tap price capture</summary>
      <p class="hint">Save prices from a product page you have open, without typing them. Works best in a computer browser.</p>
      <ol class="steps">
        <li>Show your bookmarks bar (Ctrl+Shift+B), then drag this button onto it: <a class="btn btn-ghost btn-sm" data-capture-link href="${esc(bookmarkletUrl())}">Save price to My Mac-ro's</a></li>
        <li>Tap <b>Search ↗</b> on an item below and open the product you buy.</li>
        <li>Tap the bookmark, check the details and save.</li>
      </ol>
      <button class="btn btn-link btn-sm" type="button" data-capture-copy>Can't drag? Copy the bookmark code</button>
    </details>`;
  }

  async function copyBookmarklet() {
    try {
      await navigator.clipboard.writeText(bookmarkletUrl());
      toast('Copied. Create a bookmark and paste this as its URL');
    } catch (e) {
      toast("Couldn't copy on this device");
    }
  }

  function listFoods() {
    const cart = state.data.cart;
    return (cart.final && !cart.editing ? cart.final.items : S.toBuy(cart)).map((it) => it.food);
  }

  function preselectFood(cap, onList) {
    const last = local.get('mm.lastSearch');
    if (last && last.store === cap.store && FOODS[last.food] && Date.now() - last.at < LAST_SEARCH_MAX_AGE) return last.food;
    return C.guessFood(cap.name, onList);
  }

  function packHint(food) {
    return food ? `The list assumes ${S.PACKS[food].label}. Check this product is a similar size.` : '';
  }

  // Waits here until a session exists, so a signed-out user can sign in first.
  function openPendingCapture() {
    if (recovering) return;
    // A second session start (cached, then confirmed) re-renders an open capture.
    const raw = session.get() || (sheet.open && sheet.dataset.capture) || null;
    if (!raw) return;
    session.clear();
    const cap = C.parse(raw);
    if (!cap) {
      toast("That page couldn't be read. Enter the price by hand");
      return;
    }
    const store = S.STORES.find((s) => s.key === cap.store);
    const onList = listFoods();
    const chosen = preselectFood(cap, onList);
    const option = (k) => `<option value="${k}"${k === chosen ? ' selected' : ''}>${esc(FOODS[k].name)}</option>`;
    const others = Object.keys(FOODS).filter((k) => !onList.includes(k)).sort((a, b) => FOODS[a].name.localeCompare(FOODS[b].name));
    $('#sheet-title').textContent = `Save ${store.label} price`;
    $('#sheet-body').innerHTML = `<form id="capture-form" class="capture-form" novalidate>
      <p class="fav-name">${esc(cap.name || 'Unnamed product')}</p>
      ${cap.price ? '' : '<p class="hint warn">Couldn\'t read the price from that page. Please type it in.</p>'}
      <label class="field"><span>Price per pack</span>
        <div class="price-input"><span>$</span><input type="number" inputmode="decimal" step="0.01" min="0" name="price" value="${cap.price || ''}"></div>
      </label>
      <label class="sale"><input type="checkbox" name="special"${cap.special ? ' checked' : ''}> On special</label>
      <label class="field"><span>Shopping list item</span>
        <select name="food">
          <option value=""${chosen ? '' : ' selected'}>Choose an item…</option>
          ${onList.length ? `<optgroup label="On your list">${onList.map(option).join('')}</optgroup>` : ''}
          <optgroup label="All ingredients">${others.map(option).join('')}</optgroup>
        </select>
      </label>
      <p class="hint" id="capture-pack">${esc(packHint(chosen))}</p>
      <button class="btn btn-primary btn-block" type="submit">Save price</button>
    </form>`;
    sheet.dataset.capture = raw;
    if (!sheet.open) sheet.showModal();
  }

  $('#sheet-body').addEventListener('change', (e) => {
    if (e.target.name === 'food' && e.target.closest('#capture-form')) $('#capture-pack').textContent = packHint(e.target.value);
  });

  $('#sheet-body').addEventListener('submit', (e) => {
    if (e.target.id !== 'capture-form') return;
    e.preventDefault();
    const f = e.target.elements;
    const price = parseFloat(f.price.value);
    if (!(price > 0)) return toast('Enter the price');
    if (!f.food.value) return toast('Choose a shopping list item');
    const cap = C.parse(sheet.dataset.capture);
    setPrice(f.food.value, cap.store, { price: Math.round(price * 100) / 100, special: f.special.checked, product: cap.name, url: cap.url });
    const label = S.STORES.find((s) => s.key === cap.store).label;
    sheet.close();
    if (state.data.cart.final) show('shop');
    toast(`${label} price saved for ${FOODS[f.food.value].name}`);
  });

  sheet.addEventListener('close', () => { delete sheet.dataset.capture; });

  // ---------- Me: account & preferences ----------
  function renderAccount() {
    const el = $('#account');
    const u = state.user;
    if (!Cloud.enabled) {
      el.innerHTML = `<h2>Account</h2>
        <p class="hint">You're using My Mac-ro's on this device only. Accounts haven't been set up for this app yet (see the README).</p>`;
    } else if (u) {
      el.innerHTML = `<div class="account-row">
          <div class="avatar avatar-lg">${esc((u.displayName || u.email || '?')[0].toUpperCase())}</div>
          <div class="account-info">
            <p class="fav-name">${esc(u.displayName || 'Signed in')}</p>
            <p class="fav-meta">${esc(u.email || '')}${u.offline ? ' · offline' : ''}</p>
          </div>
        </div>
        <p class="hint">Your targets, favourites, preferences and shopping list are saved to your account.</p>
        <details class="calc" id="pw-change">
          <summary>Change password</summary>
          <form id="pw-form" novalidate>
            <label class="field"><span>New password (at least 8 characters)</span><input type="password" name="pw1" autocomplete="new-password"></label>
            <label class="field"><span>Confirm new password</span><input type="password" name="pw2" autocomplete="new-password"></label>
            <button class="btn btn-ghost btn-block" type="submit">Update password</button>
          </form>
        </details>
        <button class="btn btn-ghost btn-block" type="button" id="btn-signout">Sign out</button>`;
    } else {
      el.innerHTML = `<h2>Account</h2>
        <p class="hint">You're not signed in, so your data is saved on this device only.</p>
        <button class="btn btn-primary btn-block" type="button" id="btn-signin-me">Sign in or create an account</button>`;
    }
  }

  function renderPrefs() {
    const prefs = state.data.prefs;
    document.querySelectorAll('[data-diet]').forEach((inp) => { inp.checked = !!prefs.diet[inp.dataset.diet]; });
    $('#allergy-pills').innerHTML = P.ALLERGENS.map((a) =>
      `<label class="pill"><input type="checkbox" data-allergy="${a.key}"${prefs.allergies.includes(a.key) ? ' checked' : ''}><span>${a.label}</span></label>`
    ).join('');
    $('#cuisine-pills').innerHTML = P.CUISINES.map((c) =>
      `<label class="pill"><input type="checkbox" data-cuisine="${esc(c.name)}"${prefs.cuisines.includes(c.name) ? ' checked' : ''}><span>${esc(c.name)} <small>${c.count}</small></span></label>`
    ).join('');
    renderFoods();
  }

  function renderFoods() {
    const prefs = state.data.prefs;
    const q = $('#food-search').value.trim().toLowerCase();
    $('#food-count').textContent = `${prefs.likes.length} liked · ${prefs.dislikes.length} disliked`;
    const html = window.FOOD_GROUPS.map(([group, keys]) => {
      const rows = keys.filter((k) => !q || FOODS[k].name.toLowerCase().includes(q)).map((k) => {
        const liked = prefs.likes.includes(k);
        const disliked = prefs.dislikes.includes(k);
        return `<div class="food-row">
          <span>${esc(FOODS[k].name)}</span>
          <div class="seg">
            <button type="button" data-like="${k}" aria-pressed="${liked}" aria-label="Like ${esc(FOODS[k].name)}">👍</button>
            <button type="button" data-dislike="${k}" aria-pressed="${disliked}" aria-label="Dislike ${esc(FOODS[k].name)}">👎</button>
          </div>
        </div>`;
      }).join('');
      return rows ? `<h3 class="food-group">${group}</h3>${rows}` : '';
    }).join('');
    $('#food-list').innerHTML = html || '<p class="hint">No foods match your search.</p>';
  }

  function renderMe() {
    renderAccount();
    renderPrefs();
    renderReports();
  }

  function prefsUpdated() {
    state.prefsChanged = true;
    save();
  }

  $('#view-me').addEventListener('change', (e) => {
    const prefs = state.data.prefs;
    const t = e.target;
    if (t.dataset.diet) {
      prefs.diet[t.dataset.diet] = t.checked;
      // Vegan implies vegetarian; un-ticking vegetarian removes vegan.
      if (t.dataset.diet === 'vegan' && t.checked) prefs.diet.vegetarian = true;
      if (t.dataset.diet === 'vegetarian' && !t.checked) prefs.diet.vegan = false;
      document.querySelectorAll('[data-diet]').forEach((inp) => { inp.checked = !!prefs.diet[inp.dataset.diet]; });
      prefsUpdated();
    } else if (t.dataset.allergy) {
      const a = t.dataset.allergy;
      prefs.allergies = t.checked ? prefs.allergies.concat(a) : prefs.allergies.filter((x) => x !== a);
      prefsUpdated();
    } else if (t.dataset.cuisine) {
      const c = t.dataset.cuisine;
      prefs.cuisines = t.checked ? prefs.cuisines.concat(c) : prefs.cuisines.filter((x) => x !== c);
      prefsUpdated();
    }
  });

  $('#view-me').addEventListener('click', async (e) => {
    const prefs = state.data.prefs;
    const like = e.target.closest('[data-like]');
    const dislike = e.target.closest('[data-dislike]');
    if (like || dislike) {
      const food = (like || dislike).dataset[like ? 'like' : 'dislike'];
      const [list, other] = like ? ['likes', 'dislikes'] : ['dislikes', 'likes'];
      const on = prefs[list].includes(food);
      prefs[list] = on ? prefs[list].filter((f) => f !== food) : prefs[list].concat(food);
      if (!on) prefs[other] = prefs[other].filter((f) => f !== food);
      prefsUpdated();
      renderFoods();
    } else if (e.target.closest('#btn-signout')) {
      // Don't leave this user's data behind on a shared device.
      const uid = state.user && state.user.uid;
      await Cloud.signOut();
      if (uid) local.remove('mm.data.' + uid);
    } else if (e.target.closest('#btn-signin-me')) {
      showSignin('');
    }
  });

  $('#view-me').addEventListener('submit', async (e) => {
    if (e.target.id !== 'pw-form') return;
    e.preventDefault();
    const f = e.target.elements;
    if (f.pw1.value.length < 8) return toast('Password must be at least 8 characters');
    if (f.pw1.value !== f.pw2.value) return toast("Passwords don't match");
    try {
      await Cloud.updatePassword(f.pw1.value);
      e.target.reset();
      $('#pw-change').open = false;
      toast('Password updated');
    } catch (ex) {
      toast(ex.message);
    }
  });

  $('#food-search').addEventListener('input', renderFoods);

  // ---------- Sign-in ----------
  const authForm = $('#auth-form');
  const AUTH_TEXT = {
    signin: { title: 'Welcome back', sub: 'Sign in to see your meal plans, favourites and shopping list.', submit: 'Sign in', pw: 'Password', ac: 'current-password' },
    signup: { title: 'Create your account', sub: 'Save your macros, preferences and favourites, and use them on any device.', submit: 'Create account', pw: 'Password (at least 8 characters)', ac: 'new-password' },
    forgot: { title: 'Reset your password', sub: "Enter your email and we'll send you a link to set a new password.", submit: 'Send reset link' },
    recover: { title: 'Set a new password', sub: 'Choose a new password for your account.', submit: 'Save new password', pw: 'New password (at least 8 characters)', ac: 'new-password' },
  };
  let authMode = 'signin';
  let recovering = false;

  function setAuthMode(mode) {
    authMode = mode;
    const t = AUTH_TEXT[mode];
    $('#auth-title').textContent = t.title;
    $('#auth-sub').textContent = t.sub;
    $('#auth-submit').textContent = t.submit;
    if (t.pw) {
      $('#pw-label').textContent = t.pw;
      authForm.elements.password.autocomplete = t.ac;
    }
    document.querySelectorAll('#view-signin [data-for]').forEach((el) => {
      el.hidden = !el.dataset.for.split(' ').includes(mode) || (el.hasAttribute('data-signup-only') && !Cloud.allowSignup);
    });
    $('#btn-guest').hidden = !Cloud.allowGuest || mode === 'recover';
    $('#auth-error').textContent = '';
  }

  $('#view-signin').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    setAuthMode(b.dataset.mode);
    $('#signin-status').textContent = '';
  });

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = authForm.elements;
    const email = f.email.value.trim();
    const password = f.password.value;
    const err = (m) => { $('#auth-error').textContent = m; };
    if (authMode !== 'recover' && !/^\S+@\S+\.\S+$/.test(email)) return err('Enter a valid email address.');
    if ((authMode === 'signup' || authMode === 'recover') && password.length < 8) return err('Password must be at least 8 characters.');
    if (authMode === 'signin' && !password) return err('Enter your password.');
    const btn = $('#auth-submit');
    btn.disabled = true;
    err('');
    $('#signin-status').textContent = '';
    try {
      if (authMode === 'signin') {
        await Cloud.signIn(email, password);
      } else if (authMode === 'signup') {
        const r = await Cloud.signUp(email, password, f.name.value.trim());
        if (r.needsConfirmation) {
          setAuthMode('signin');
          $('#signin-status').textContent = `We've sent a confirmation link to ${email}. Open it, then sign in.`;
        }
      } else if (authMode === 'forgot') {
        await Cloud.resetPassword(email);
        setAuthMode('signin');
        $('#signin-status').textContent = `If ${email} has an account, a reset link is on its way.`;
      } else if (authMode === 'recover') {
        await Cloud.updatePassword(password);
        recovering = false;
        f.password.value = '';
        toast('Password updated');
        show(state.data.targets ? 'plan' : 'targets');
      }
    } catch (ex) {
      err(ex.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('#btn-guest').addEventListener('click', () => {
    local.set('mm.guestChosen', true);
    startSession(null);
  });

  // Switch the app to a user's data (or guest data when user is null).
  function startSession(user, data) {
    state.user = user;
    state.ns = user ? user.uid : 'guest';
    state.data = data || loadLocal(state.ns);
    MR.register(state.data);
    state.prefsChanged = false;
    if (data) save();
    fillForm();
    renderAvatar();
    renderPlan();
    updateShopBadge();
    if (recovering) {
      setAuthMode('recover');
      show('signin');
    } else {
      show(state.data.targets ? 'plan' : 'targets');
    }
    openPendingCapture();
  }

  // Shown on the sign-in screen after we sign someone out (e.g. a disabled account).
  let signOutMessage = '';

  async function onAuthChanged(user) {
    if (!user) {
      local.set('mm.lastUser', null);
      if (Cloud.allowGuest && local.get('mm.guestChosen')) startSession(null);
      else showSignin(signOutMessage);
      signOutMessage = '';
      return;
    }
    let data = null;
    try {
      const prof = await Cloud.profile(user.uid);
      if (prof && prof.disabled) {
        signOutMessage = 'This account has been disabled. Contact the app administrator.';
        await Cloud.signOut();
        return;
      }
      if (prof && prof.display_name) user.displayName = prof.display_name;
      const cloud = await Cloud.load(user.uid);
      // A phone still on an older version saves without these; keep this device's copy.
      const cached = local.get('mm.data.' + user.uid);
      if (cloud && !cloud.myRecipes && cached && cached.myRecipes) {
        cloud.myRecipes = cached.myRecipes;
        cloud.myFoods = cached.myFoods;
      }
      if (cloud) data = sanitize(cloud);
    } catch (e) {
      console.warn('Cloud load failed', e);
    }
    local.set('mm.lastUser', user);
    // New account: start fresh, or carry over guest data where guest mode is allowed.
    if (!data) {
      if (local.get('mm.data.' + user.uid)) data = loadLocal(user.uid);
      else data = Cloud.allowGuest ? loadLocal('guest') : sanitize(null);
    }
    startSession(user, data);
  }

  function showSignin(status) {
    $('#signin-actions').hidden = false;
    setAuthMode('signin');
    $('#signin-status').textContent = status;
    show('signin');
  }

  // ---------- Boot ----------
  const captureParam = new URLSearchParams(location.search).get('capture');
  if (captureParam) {
    session.set(captureParam);
    history.replaceState(null, '', location.pathname);
  }
  if (!Cloud.enabled) {
    startSession(null);
  } else {
    // Start with whatever is cached so the app is usable immediately, then let auth confirm.
    const last = local.get('mm.lastUser');
    if (last) startSession(last);
    else if (Cloud.allowGuest && local.get('mm.guestChosen')) startSession(null);
    else { $('#signin-actions').hidden = true; $('#signin-status').textContent = 'Loading…'; show('signin'); }

    Cloud.init(onAuthChanged, () => { recovering = true; }).catch((e) => {
      console.warn('Accounts unavailable', e);
      if (last) {
        state.user = Object.assign({}, last, { offline: true });
        renderAccount();
      } else {
        showSignin("Can't reach the server right now. Check your connection and try again.");
      }
    });
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
    // When a new version takes over, reload once so the whole app runs the new files.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
  }
})();
