// Weekly calendar: meals pinned to days of the week (Mon–Sun), one per meal slot.
// Pure functions over plain data so the week saves and syncs with the rest of the user's data.
//
// week = { mon: { breakfast: meal|null, lunch, snack, dinner }, tue: {...}, ... }
// meal = a fitted meal from the planner ({ id, items, macros, pieces?, makes?, ... }).
(function () {
  const P = window.Planner;
  const { SLOTS } = P;

  const DAYS = [
    { key: 'mon', label: 'Monday', short: 'Mon' },
    { key: 'tue', label: 'Tuesday', short: 'Tue' },
    { key: 'wed', label: 'Wednesday', short: 'Wed' },
    { key: 'thu', label: 'Thursday', short: 'Thu' },
    { key: 'fri', label: 'Friday', short: 'Fri' },
    { key: 'sat', label: 'Saturday', short: 'Sat' },
    { key: 'sun', label: 'Sunday', short: 'Sun' },
  ];

  const emptyDay = () => SLOTS.reduce((d, s) => Object.assign(d, { [s.key]: null }), {});
  const emptyWeek = () => DAYS.reduce((w, d) => Object.assign(w, { [d.key]: emptyDay() }), {});

  // Date.getDay() is 0 = Sunday; the week starts on Monday.
  const todayKey = (date) => DAYS[((date || new Date()).getDay() + 6) % 7].key;
  const dayLabel = (key) => DAYS.find((d) => d.key === key).label;

  // Keeps meals that pass `okMeal`; `refit(meal, dayMeals)` replaces meals that need re-fitting.
  function sanitizeWeek(w, okMeal, refit) {
    const out = emptyWeek();
    if (!w || typeof w !== 'object') return out;
    DAYS.forEach((d) => {
      const day = w[d.key] || {};
      SLOTS.forEach((s) => {
        let m = day[s.key];
        if (m && refit) m = refit(m, day) || m;
        if (m && m.id && P.recipeById(m.id) && P.recipeById(m.id).slot === s.key && okMeal(m)) out[d.key][s.key] = m;
      });
    });
    return out;
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));

  // Puts a meal on a day in its recipe's slot; returns the meal it replaced (or null).
  function assign(week, dayKey, meal) {
    const slot = P.recipeById(meal.id).slot;
    const prev = week[dayKey][slot];
    week[dayKey][slot] = clone(meal);
    return prev;
  }

  // Fits a recipe for a day, balanced against the meals already on that day.
  function fitForDay(week, dayKey, recipeId, targets) {
    return P.fitFor(recipeId, targets, { meals: week[dayKey] });
  }

  const dayMeals = (week, dayKey) => SLOTS.map((s) => week[dayKey][s.key]).filter(Boolean);
  const weekMeals = (week) => DAYS.reduce((all, d) => all.concat(dayMeals(week, d.key)), []);
  const dayTotals = (week, dayKey) => P.dayTotals({ meals: week[dayKey] });
  const isFull = (week, dayKey) => SLOTS.every((s) => week[dayKey][s.key]);

  // Re-fits every meal for new targets, slot by slot so each day stays balanced.
  function refitWeek(week, targets) {
    DAYS.forEach((d) => {
      const day = week[d.key];
      const fresh = emptyDay();
      SLOTS.forEach((s) => { if (day[s.key]) fresh[s.key] = P.fitFor(day[s.key].id, targets, { meals: fresh }); });
      week[d.key] = fresh;
    });
    return week;
  }

  window.Week = {
    DAYS, emptyDay, emptyWeek, todayKey, dayLabel, sanitizeWeek,
    assign, fitForDay, dayMeals, weekMeals, dayTotals, isFull, refitWeek,
  };
})();
