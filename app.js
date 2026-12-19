// ===========================================================
// One Less — app logic
// Vanilla JS, no build step, no dependencies, NO BACKEND.
// Everything lives in localStorage under the "ol-data" key.
// There is no fetch() anywhere in this file, on purpose.
//
// Organized: constants -> date helpers -> data layer -> stats ->
// screens/render -> calendar -> day editor -> settings -> share ->
// event wiring -> init.
// ===========================================================

const LS_DATA_KEY = "ol-data";
const APP_SHARE_URL = "https://heee.github.io/one-less/";

const DRINK_TYPES = [
  { id: "wine", label: "Wine", hint: "Red, white, rosé, orange", color: "#8E5A62" },
  { id: "beer", label: "Beer", hint: "Lager, IPA, stout, etc.", color: "#B58A43" },
  { id: "cocktail", label: "Cocktail", hint: "Mixed drinks, regardless of base spirit", color: "#C87854" },
  { id: "spirits", label: "Spirits", hint: "Neat, rocks, shot, highball", color: "#756B88" },
  { id: "sparkling", label: "Sparkling", hint: "Champagne, Prosecco, Cava, sparkling wine", color: "#6F9196" },
  { id: "cider", label: "Cider", hint: "", color: "#A66B2E" },
  { id: "seltzer", label: "Seltzer / RTD", hint: "Hard seltzers, canned cocktails, hard lemonade, alcopops", color: "#4F8578" },
  { id: "other", label: "Other", hint: "Sake, soju, mead, fortified wine, unusual drinks", color: "#737B70" },
];

// The three ways Home's goal card can measure progress. `field` is the
// settings key holding the target number; each type keeps its own field so
// switching types in Settings never loses the other types' targets.
const GOAL_TYPES = {
  dryDays: { field: "weeklyGoal", label: "Alcohol-free days goal / week", pickerLabel: "Dry days", min: 1, max: 7, default: 5 },
  drinkBudget: { field: "weeklyDrinkBudget", label: "Weekly drink budget", pickerLabel: "Drink budget", min: 1, max: 30, default: 7 },
  streak: { field: "streakGoal", label: "Dry-streak target (days)", pickerLabel: "Streak", min: 3, max: 90, default: 30 },
};

const state = {
  screen: "screen-welcome",
  viewYear: 0,
  viewMonth: 0, // 0-indexed
  editorDate: null,
  catchupQueue: [],
  reviewNamesDismissedThisSession: false,
  reviewItems: [],
  lastShareMessage: null,
  deleteAllArmed: false,
  statsPeriod: "all",
  drinksView: 0,
  openDrinkSlot: null,
  openPicker: null,
};

// ------------------- small helpers -------------------

function $(id) { return document.getElementById(id); }

function toast(msg, ms = 2600) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add("hidden"), ms);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ------------------- date helpers (ALWAYS local date parts, never toISOString) -------------------

function todayStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dateFromStr(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(dateStr, days) {
  const dt = dateFromStr(dateStr);
  dt.setDate(dt.getDate() + days);
  return todayStr(dt);
}

function yearOf(dateStr) { return Number(dateStr.slice(0, 4)); }
function monthOf(dateStr) { return Number(dateStr.slice(5, 7)); } // 1-indexed
function dayOfMonthOf(dateStr) { return Number(dateStr.slice(8, 10)); }

function daysInMonth(year, month1) { return new Date(year, month1, 0).getDate(); } // month1 = 1-indexed

function pad2(n) { return String(n).padStart(2, "0"); }
function ymd(year, month1, day) { return `${year}-${pad2(month1)}-${pad2(day)}`; }

// Monday-first day-of-week index: 0=Mon .. 6=Sun.
function mondayDow(dateStr) {
  const jsDow = dateFromStr(dateStr).getDay(); // 0=Sun..6=Sat
  return jsDow === 0 ? 6 : jsDow - 1;
}

function startOfWeekMonday(dateStr) {
  return addDays(dateStr, -mondayDow(dateStr));
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

function compareDateStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// ------------------- data layer -------------------

function defaultData() {
  const today = todayStr();
  return {
    v: 2, startedOn: today, onboarded: false, days: {}, catchupDismissed: [],
    settings: { goalType: "dryDays", weeklyGoal: 5, weeklyDrinkBudget: 7, streakGoal: 30, shareIncludeUrl: true },
  };
}

// Splits a legacy free-text drink name into a best-guess {brand, drink}
// pair: first word becomes the brand, the rest becomes the drink. A
// single-word name can't be split, so it's kept as the drink with no
// brand guessed. This is only ever a starting guess — surfaced to the
// user via the pending-review banner so they can correct it centrally.
function splitLegacyDrinkName(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return { brand: "", drink: "" };
  const spaceIndex = trimmed.indexOf(" ");
  if (spaceIndex === -1) return { brand: "", drink: trimmed };
  return { brand: trimmed.slice(0, spaceIndex).trim(), drink: trimmed.slice(spaceIndex + 1).trim() };
}

// Old builds tracked a weekly drink *budget*; the redesign tracked a weekly
// alcohol-free-days *goal* instead — a different metric, not a rename, so
// there's no sensible numeric conversion. Anything missing the new field
// just gets the new default. Later, goal-type selection reintroduced a
// drink budget alongside a streak target as alternatives, not a replacement
// — each type keeps its own field, defaulted independently if missing.
function migrateData(obj) {
  if (obj && obj.settings && typeof obj.settings.weeklyGoal !== "number") {
    delete obj.settings.weeklyBudget;
    obj.settings.weeklyGoal = 5;
  }
  if (obj && obj.settings) {
    if (!GOAL_TYPES[obj.settings.goalType]) obj.settings.goalType = "dryDays";
    if (typeof obj.settings.weeklyDrinkBudget !== "number") obj.settings.weeklyDrinkBudget = 7;
    if (typeof obj.settings.streakGoal !== "number") obj.settings.streakGoal = 30;
  }
  if (obj && obj.days && typeof obj.days === "object") {
    for (const entry of Object.values(obj.days)) {
      if (!entry || !Array.isArray(entry.drinks)) continue;
      entry.drinks = entry.drinks.map((drink) => {
        if (!drink || typeof drink !== "object") return drink;
        if (!Number.isInteger(drink.count) || drink.count < 1 || drink.count > 1000) return drink;
        // "Bubbles" was renamed to "Sparkling" — same category, new label.
        const type = drink.type === "bubbles" ? "sparkling" : drink.type;

        if (Array.isArray(drink.entries)) {
          // Already on the brand/drink schema — just make sure the array
          // length tracks count (e.g. after a count bump elsewhere).
          const entries = Array.from({ length: drink.count }, (_, index) => {
            const e = drink.entries[index];
            if (!e || typeof e !== "object") return { brand: "", drink: "" };
            const out = { brand: typeof e.brand === "string" ? e.brand : "", drink: typeof e.drink === "string" ? e.drink : "" };
            if (typeof e._raw === "string") out._raw = e._raw;
            if (e.rating === "up" || e.rating === "down") out.rating = e.rating;
            return out;
          });
          return { type, count: drink.count, entries };
        }

        // Legacy single-name schema: split each name into a best-guess
        // {brand, drink} pair, tagged with `_raw` so the pending-review
        // banner can find it and let the user correct the guess.
        const previousNames = Array.isArray(drink.names) ? drink.names : [];
        const entries = Array.from({ length: drink.count }, (_, index) => {
          const rawName = index === 0 && !previousNames[index] && typeof drink.name === "string"
            ? drink.name
            : previousNames[index];
          const raw = (typeof rawName === "string" ? rawName : "").trim();
          if (!raw) return { brand: "", drink: "" };
          const guess = splitLegacyDrinkName(raw);
          return { ...guess, _raw: raw };
        });
        return { type, count: drink.count, entries };
      });
    }
  }
  // Days the user dismissed from the "N days need logging" banner. Older
  // data predates this field; drop anything that isn't a date string.
  if (obj && typeof obj === "object") {
    obj.catchupDismissed = Array.isArray(obj.catchupDismissed)
      ? obj.catchupDismissed.filter((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
      : [];
  }
  if (obj) obj.v = 2;
  return obj;
}

// Every {brand, drink} entry still carrying `_raw` came from an
// auto-split legacy name and hasn't been confirmed by the user yet.
// Deduped by type + original raw string so the review sheet shows one
// row per distinct legacy name, however many times it was logged.
function getPendingReviewItems(data) {
  const items = new Map();
  for (const entry of Object.values(data.days)) {
    for (const drink of entry.drinks) {
      for (const e of drink.entries || []) {
        if (!e._raw) continue;
        const key = `${drink.type}|${e._raw.toLocaleLowerCase()}`;
        if (!items.has(key)) items.set(key, { typeId: drink.type, raw: e._raw, brand: e.brand, drink: e.drink });
      }
    }
  }
  return [...items.values()];
}

// Applies user-corrected {brand, drink} values from the review sheet to
// every entry sharing the same type + original raw name, then clears the
// `_raw` tag so those entries drop out of the pending-review list.
function applyNameReview(corrections) {
  const data = getData();
  const byKey = new Map(corrections.map((c) => [`${c.typeId}|${c.raw.toLocaleLowerCase()}`, c]));
  for (const entry of Object.values(data.days)) {
    for (const drink of entry.drinks) {
      if (!Array.isArray(drink.entries)) continue;
      drink.entries = drink.entries.map((e) => {
        if (!e._raw) return e;
        const key = `${drink.type}|${e._raw.toLocaleLowerCase()}`;
        const c = byKey.get(key);
        if (!c) return e.rating ? { brand: e.brand, drink: e.drink, rating: e.rating } : { brand: e.brand, drink: e.drink };
        return e.rating
          ? { brand: c.brand.trim().slice(0, 60), drink: c.drink.trim().slice(0, 60), rating: e.rating }
          : { brand: c.brand.trim().slice(0, 60), drink: c.drink.trim().slice(0, 60) };
      });
    }
  }
  setData(data);
}

function isValidDataShape(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (obj.v !== 2) return false;
  if (typeof obj.startedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(obj.startedOn)) return false;
  if (typeof obj.onboarded !== "boolean") return false;
  if (!obj.days || typeof obj.days !== "object") return false;
  for (const [key, entry] of Object.entries(obj.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.drinks)) return false;
    for (const d of entry.drinks) {
      if (!d || typeof d !== "object" || typeof d.type !== "string" || !Number.isInteger(d.count) || d.count < 1 || d.count > 1000) return false;
      if (!Array.isArray(d.entries) || d.entries.length !== d.count) return false;
      for (const e of d.entries) {
        if (!e || typeof e !== "object" || typeof e.brand !== "string" || typeof e.drink !== "string") return false;
        if (e._raw !== undefined && typeof e._raw !== "string") return false;
      }
    }
  }
  if (!Array.isArray(obj.catchupDismissed) || obj.catchupDismissed.some((d) => typeof d !== "string")) return false;
  if (!obj.settings || typeof obj.settings !== "object") return false;
  if (typeof obj.settings.weeklyGoal !== "number") return false;
  if (!GOAL_TYPES[obj.settings.goalType]) return false;
  if (typeof obj.settings.weeklyDrinkBudget !== "number") return false;
  if (typeof obj.settings.streakGoal !== "number") return false;
  if (typeof obj.settings.shareIncludeUrl !== "boolean") return false;
  return true;
}

function getData() {
  try {
    const raw = localStorage.getItem(LS_DATA_KEY);
    if (!raw) return defaultData();
    const parsed = migrateData(JSON.parse(raw));
    if (!isValidDataShape(parsed)) return defaultData();
    return parsed;
  } catch (e) {
    return defaultData();
  }
}

function setData(data) {
  localStorage.setItem(LS_DATA_KEY, JSON.stringify(data));
}

// Saved brand or drink names for a type, most-used first, with how many
// times each was logged. Drink names follow the chosen brand when there is
// one; with no brand, every drink name for the type is offered.
function getNameUsage(data, typeId, field, brand) {
  const brandKey = (brand || "").trim().toLocaleLowerCase();
  const names = new Map();
  for (const entry of Object.values(data.days)) {
    for (const drink of entry.drinks) {
      if (drink.type !== typeId) continue;
      for (const e of drink.entries || []) {
        const name = (e[field] || "").trim();
        if (!name) continue;
        if (field === "drink" && brandKey && (e.brand || "").trim().toLocaleLowerCase() !== brandKey) continue;
        const key = name.toLocaleLowerCase();
        const item = names.get(key);
        if (item) item.count++;
        else names.set(key, { name, count: 1 });
      }
    }
  }
  return [...names.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The brand a drink name is most often logged under for this type (ties go
// to the most recently used), or "" if it's never had a brand.
function getLikelyBrandForDrink(data, typeId, drinkName) {
  const drinkKey = drinkName.trim().toLocaleLowerCase();
  const brands = new Map();
  for (const [dateStr, entry] of Object.entries(data.days)) {
    for (const drink of entry.drinks) {
      if (drink.type !== typeId) continue;
      for (const e of drink.entries || []) {
        const brand = (e.brand || "").trim();
        if (!brand || (e.drink || "").trim().toLocaleLowerCase() !== drinkKey) continue;
        const key = brand.toLocaleLowerCase();
        const item = brands.get(key) || { name: brand, count: 0, last: "" };
        item.count++;
        if (compareDateStr(dateStr, item.last) > 0) item.last = dateStr;
        brands.set(key, item);
      }
    }
  }
  let best = null;
  for (const item of brands.values()) {
    if (!best || item.count > best.count || (item.count === best.count && compareDateStr(item.last, best.last) > 0)) best = item;
  }
  return best ? best.name : "";
}

// Total drinks poured on a given day entry (undefined-safe).
function dayTotal(entry) {
  if (!entry) return 0;
  return entry.drinks.reduce((sum, d) => sum + d.count, 0);
}

// ------------------- stats: exact definitions per spec -------------------

// Dry streak: walk backwards from today. If today is unlogged, it's "in
// progress" — start from yesterday and don't break. Count consecutive days
// with an explicit empty drinks array; stop at the first day that either
// has >=1 drink logged or is unlogged entirely.
function computeDryStreak(data, today) {
  let cursor;
  if (!(today in data.days)) {
    cursor = addDays(today, -1);
  } else if (dayTotal(data.days[today]) > 0) {
    return 0;
  } else {
    cursor = today;
  }
  let streak = 0;
  while (true) {
    const entry = data.days[cursor];
    if (entry && entry.drinks.length === 0) {
      streak++;
      cursor = addDays(cursor, -1);
    } else {
      break;
    }
  }
  return streak;
}

// Longest streak ever, applying the same rule across all of history, merged
// with the (possibly still in-progress) current streak.
function computeLongestStreakEver(data, today) {
  let longest = 0;
  let run = 0;
  const yesterday = addDays(today, -1);
  let cursor = data.startedOn;
  // Guard against a pathological/huge startedOn->today span.
  let guard = 0;
  while (compareDateStr(cursor, yesterday) <= 0 && guard < 20000) {
    const entry = data.days[cursor];
    if (entry && entry.drinks.length === 0) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
    cursor = addDays(cursor, 1);
    guard++;
  }
  const current = computeDryStreak(data, today);
  return Math.max(longest, current);
}

// Alcohol-free days within the current Monday-start week, counting only
// days up to and including today (future days in the week haven't happened
// yet, so they can't count toward the goal).
// Also reports whether the goal is still mathematically reachable this
// week, and whether `met` is currently at or above the pace needed to hit
// it by Sunday — both drive the message on Home, so e.g. a Sunday with
// nothing logged reads as "the goal's behind" rather than the flatly wrong
// "on pace."
function computeWeekGoalProgress(data, today) {
  const weekStart = startOfWeekMonday(today);
  let met = 0;
  let cursor = weekStart;
  while (compareDateStr(cursor, today) <= 0) {
    const entry = data.days[cursor];
    if (entry && entry.drinks.length === 0) met++;
    cursor = addDays(cursor, 1);
  }
  const goal = data.settings.weeklyGoal;
  const remaining = Math.max(0, goal - met);
  const fraction = goal > 0 ? Math.min(1, met / goal) : 0;

  const daysElapsed = mondayDow(today) + 1; // 1 (Mon) .. 7 (Sun)
  const todayUndecided = !(today in data.days);
  // Days with a settled outcome so far — excludes today while it's still
  // unlogged, since it could yet turn out either way.
  const decidedDaysSoFar = daysElapsed - (todayUndecided ? 1 : 0);
  // Best case: every remaining day, including an undecided today, comes up dry.
  const remainingOpportunities = (7 - daysElapsed) + (todayUndecided ? 1 : 0);
  const maxPossibleMet = met + remainingOpportunities;

  return { met, goal, remaining, fraction, decidedDaysSoFar, remainingOpportunities, maxPossibleMet };
}

// Same Monday-start week window as computeWeekGoalProgress, but for a
// "stay under N drinks" budget instead of a dry-days count. Unlike the
// dry-days goal, going over is unrecoverable within the week — no later day
// can undo drinks already logged — so pace only matters while still under.
function computeWeekBudgetProgress(data, today) {
  const weekStart = startOfWeekMonday(today);
  let used = 0;
  let cursor = weekStart;
  while (compareDateStr(cursor, today) <= 0) {
    used += dayTotal(data.days[cursor]);
    cursor = addDays(cursor, 1);
  }
  const budget = data.settings.weeklyDrinkBudget;
  const remaining = Math.max(0, budget - used);
  const fraction = budget > 0 ? Math.min(1, used / budget) : 0;

  const daysElapsed = mondayDow(today) + 1; // 1 (Mon) .. 7 (Sun)
  const todayUndecided = !(today in data.days);
  const decidedDaysSoFar = daysElapsed - (todayUndecided ? 1 : 0);
  const remainingOpportunities = (7 - daysElapsed) + (todayUndecided ? 1 : 0);
  const overBudget = used > budget;
  const weekSettled = daysElapsed === 7 && !todayUndecided;
  // On pace: spend so far is at or under the even daily rate for the days
  // that have actually settled (mirrors the dry-days pace check, inverted).
  const onPace = decidedDaysSoFar === 0 || used * 7 <= budget * decidedDaysSoFar;

  return { used, budget, remaining, fraction, decidedDaysSoFar, remainingOpportunities, overBudget, weekSettled, onPace };
}

// Progress toward a target dry-streak length. Unlike the other two goal
// types this has no weekly reset — the streak either keeps growing or
// breaks to zero on a logged drinking day.
function computeStreakGoalProgress(data, today) {
  const streak = computeDryStreak(data, today);
  const target = data.settings.streakGoal;
  const remaining = Math.max(0, target - streak);
  const fraction = target > 0 ? Math.min(1, streak / target) : 0;
  return { streak, target, remaining, fraction };
}

// Total drinks from day 1 through `uptoDay` (inclusive) of the given
// year/month.
function monthWindowTotal(data, year, month1, uptoDay) {
  let total = 0;
  for (let d = 1; d <= uptoDay; d++) {
    total += dayTotal(data.days[ymd(year, month1, d)]);
  }
  return total;
}

function computeMonthTotal(data, today) {
  return monthWindowTotal(data, yearOf(today), monthOf(today), dayOfMonthOf(today));
}

// Count of explicit `drinks: []` days within [fromDate, toDate] inclusive.
function countDryDaysInRange(data, fromDate, toDate) {
  let count = 0;
  let cursor = fromDate;
  let guard = 0;
  while (compareDateStr(cursor, toDate) <= 0 && guard < 400) {
    const entry = data.days[cursor];
    if (entry && entry.drinks.length === 0) count++;
    cursor = addDays(cursor, 1);
    guard++;
  }
  return count;
}

// First day the user's data covers: their start date, or an earlier day if
// they back-filled one before it.
function trackingStart(data) {
  let start = data.startedOn;
  for (const d of Object.keys(data.days)) if (compareDateStr(d, start) < 0) start = d;
  return start;
}

// Dry days and percentage for the window [periodStart, today]. The
// denominator only counts days since tracking began (so a mid-year start
// isn't judged against January), and counts today only once it's logged —
// an undecided today shouldn't drag the percentage down.
function computeDryDaysSince(data, today, periodStart) {
  const start = trackingStart(data);
  const from = compareDateStr(start, periodStart) > 0 ? start : periodStart;
  if (compareDateStr(from, today) > 0) return { dry: 0, pct: 0 };
  const dry = countDryDaysInRange(data, from, today);
  let days = 0;
  for (let cursor = from; compareDateStr(cursor, today) < 0 && days < 400; cursor = addDays(cursor, 1)) days++;
  if (today in data.days) days++;
  return { dry, pct: days > 0 ? Math.round((dry / days) * 100) : 0 };
}

// Mon–Sun weeks that reached the dry-days goal (same rule as the calendar
// stars). Counts every full week since tracking began — a partial first
// week is skipped, since it couldn't fairly reach the goal — and the
// current week only once it's already met, so an unfinished week never
// counts against the user.
function computeWeeklyGoalRecord(data, today) {
  const goal = data.settings.weeklyGoal;
  const start = trackingStart(data);
  let weekStart = mondayDow(start) === 0 ? start : addDays(startOfWeekMonday(start), 7);
  const currentWeek = startOfWeekMonday(today);
  let met = 0, total = 0;
  while (compareDateStr(weekStart, currentWeek) <= 0 && total < 2000) {
    const ok = countDryDaysInRange(data, weekStart, addDays(weekStart, 6)) >= goal;
    if (weekStart !== currentWeek || ok) {
      total++;
      if (ok) met++;
    }
    weekStart = addDays(weekStart, 7);
  }
  return { met, total };
}

function computeDryDaysThisMonth(data, today) {
  return computeDryDaysSince(data, today, ymd(yearOf(today), monthOf(today), 1));
}

function computeDryDaysThisYear(data, today) {
  return computeDryDaysSince(data, today, ymd(yearOf(today), 1, 1));
}

// Trailing N-day (today back N-1 days) total drinks / N, one decimal.
function computeRollingAverage(data, today, days) {
  let total = 0;
  for (let i = 0; i < days; i++) total += dayTotal(data.days[addDays(today, -i)]);
  return Math.round((total / days) * 10) / 10;
}

// 30 days of daily drink totals ending `offset` days before today, oldest
// first. offset 0 is the trend chart's current window; offset 30 is the
// prior window drawn as its ghost line. `tracked` is false for days before
// the user started (and never logged), so the ghost doesn't draw a fake
// run of zeros for a period that predates the app.
function computeTrend30(data, today, offset = 0) {
  const points = [];
  for (let i = 29; i >= 0; i--) {
    const d = addDays(today, -(i + offset));
    const tracked = compareDateStr(d, data.startedOn) >= 0 || d in data.days;
    points.push({ date: d, total: dayTotal(data.days[d]), tracked });
  }
  return points;
}

// Last 6 calendar months (oldest first, current month last and partial) of
// total drinks, for the bar chart.
function computeMonthly6(data, today) {
  const months = [];
  let year = yearOf(today), month1 = monthOf(today);
  for (let i = 5; i >= 0; i--) {
    let y = year, m = month1 - i;
    while (m <= 0) { m += 12; y -= 1; }
    const isCurrent = i === 0;
    const upto = isCurrent ? dayOfMonthOf(today) : daysInMonth(y, m);
    const total = monthWindowTotal(data, y, m, upto);
    months.push({ year: y, month1: m, total, isPartial: isCurrent });
  }
  return months;
}

// Every unlogged day from startedOn through yesterday (today isn't counted
// — it's still in progress). Dismissing the catch-up banner doesn't change
// this: a dismissed day is still a day with no log.
function computeUnloggedDays(data, today) {
  const yesterday = addDays(today, -1);
  let unlogged = 0;
  let tracked = 0;
  let cursor = trackingStart(data);
  while (compareDateStr(cursor, yesterday) <= 0 && tracked < 20000) {
    if (!(cursor in data.days)) unlogged++;
    cursor = addDays(cursor, 1);
    tracked++;
  }
  return { unlogged, tracked };
}

// Unlogged days from max(startedOn, 60 days ago) through yesterday
// (today is never nagged about), minus any the user already dismissed.
function collectCatchupDays(data, today) {
  const dismissed = new Set(data.catchupDismissed);
  const sixtyDaysAgo = addDays(today, -60);
  const from = compareDateStr(data.startedOn, sixtyDaysAgo) > 0 ? data.startedOn : sixtyDaysAgo;
  const yesterday = addDays(today, -1);
  if (compareDateStr(from, yesterday) > 0) return [];
  const out = [];
  let cursor = from;
  let guard = 0;
  while (compareDateStr(cursor, yesterday) <= 0 && guard < 400) {
    if (!(cursor in data.days) && !dismissed.has(cursor)) out.push(cursor);
    cursor = addDays(cursor, 1);
    guard++;
  }
  return out;
}

// ------------------- screen routing -------------------

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(id).classList.add("active");
  state.screen = id;
  if (id === "screen-home") renderHome();
  if (id === "screen-drinks") renderDrinkInsights();
  if (id === "screen-settings") renderSettings();
}

// ------------------- home render -------------------

function renderHome() {
  const data = getData();
  const today = todayStr();

  renderGoalCard(data, today);

  const streak = computeDryStreak(data, today);
  const longest = computeLongestStreakEver(data, today);
  const monthTotal = computeMonthTotal(data, today);
  $("stat-streak").textContent = `${streak} day${streak === 1 ? "" : "s"}`;
  $("stat-streak-best").textContent = `(best ${longest})`;
  $("stat-month-total").textContent = `${monthTotal}`;

  renderCatchupBanner(data, today);
  renderReviewNamesBanner(data);
  renderCalendar(data);
  renderMoreStats(data, today);
}

const s = (n) => (n === 1 ? "" : "s");

// `offTrack` swaps the ring's sage fill for amber — used for behind-pace,
// goal-out-of-reach, above-pace and over-budget states.
function setGoalCard(fraction, ringValue, title, sub, offTrack = false) {
  const deg = fraction * 360;
  const color = offTrack ? "var(--warn)" : "var(--accent)";
  $("goal-ring").style.background = `conic-gradient(${color} 0deg ${deg}deg, var(--border) ${deg}deg 360deg)`;
  $("goal-ring-value").textContent = ringValue;
  $("goal-text-title").textContent = title;
  $("goal-text-sub").textContent = sub;
}

// Dispatches to the render for whichever goal type is active in Settings.
function renderGoalCard(data, today) {
  if (data.settings.goalType === "drinkBudget") renderGoalCardBudget(data, today);
  else if (data.settings.goalType === "streak") renderGoalCardStreak(data, today);
  else renderGoalCardDryDays(data, today);
}

// Five states, checked in order: goal already met; goal now mathematically
// impossible (not enough days left, however the rest of the week goes);
// too early in the week to judge pace at all; on pace; behind pace but
// still possible. Each gets its own honest, non-shaming message rather than
// a blanket "on pace" that's wrong for most of these.
function renderGoalCardDryDays(data, today) {
  const p = computeWeekGoalProgress(data, today);
  let title, sub, offTrack = false;

  if (p.met >= p.goal) {
    title = "Goal met this week";
    sub = `You've logged ${p.met} alcohol-free day${s(p.met)} — nice work.`;
  } else if (p.maxPossibleMet < p.goal) {
    title = "This week's goal is behind";
    offTrack = true;
    sub = `${p.met} of ${p.goal} logged this week. There's always next week.`;
  } else if (p.decidedDaysSoFar === 0) {
    title = "New week, fresh start";
    sub = `${p.remaining} alcohol-free day${s(p.remaining)} this week would hit your goal.`;
  } else if (p.met * 7 >= p.goal * p.decidedDaysSoFar) {
    title = "On pace this week";
    sub = `${p.remaining} more alcohol-free day${s(p.remaining)} to hit your goal.`;
  } else {
    title = "Behind pace, still possible";
    offTrack = true;
    sub = `Log ${p.remaining} more in the ${p.remainingOpportunities} day${s(p.remainingOpportunities)} left to hit your goal.`;
  }

  setGoalCard(p.fraction, `${p.met}/${p.goal}`, title, sub, offTrack);
}

// Four states, checked in order: already over budget (unrecoverable this
// week); week fully settled and still under; too early to judge pace; on
// pace or above pace. Ring fraction here tracks *spend*, not progress — a
// full ring means the budget is used up, not that the goal was hit.
function renderGoalCardBudget(data, today) {
  const p = computeWeekBudgetProgress(data, today);
  let title, sub, offTrack = false;

  if (p.overBudget) {
    title = "Over budget this week";
    offTrack = true;
    sub = `You've logged ${p.used} of ${p.budget} drinks — ${p.used - p.budget} over.`;
  } else if (p.weekSettled) {
    title = "Budget met this week";
    sub = `You stayed at ${p.used} of ${p.budget} drinks this week — nice work.`;
  } else if (p.decidedDaysSoFar === 0) {
    title = "New week, fresh start";
    sub = `${p.remaining} drink${s(p.remaining)} left in your ${p.budget}-drink weekly budget.`;
  } else if (p.onPace) {
    title = "On pace this week";
    sub = `${p.remaining} drink${s(p.remaining)} left in your budget, ${p.remainingOpportunities} day${s(p.remainingOpportunities)} to go.`;
  } else {
    title = "Above pace this week";
    offTrack = true;
    sub = `${p.remaining} drink${s(p.remaining)} left — pace it out over the ${p.remainingOpportunities} day${s(p.remainingOpportunities)} left.`;
  }

  setGoalCard(p.fraction, `${p.used}/${p.budget}`, title, sub, offTrack);
}

// Three states: target reached, streak still at zero, or building toward
// it. No pace logic — there's no deadline, just the running streak.
function renderGoalCardStreak(data, today) {
  const p = computeStreakGoalProgress(data, today);
  let title, sub;

  if (p.streak >= p.target) {
    title = "Streak goal reached";
    sub = `${p.streak}-day streak — past your ${p.target}-day goal.`;
  } else if (p.streak === 0) {
    title = "Start your streak";
    sub = `${p.target} alcohol-free day${s(p.target)} in a row would hit your goal.`;
  } else {
    title = "Building your streak";
    sub = `${p.remaining} more day${s(p.remaining)} to reach your ${p.target}-day goal.`;
  }

  setGoalCard(p.fraction, `${p.streak}/${p.target}`, title, sub);
}

function renderCatchupBanner(data, today) {
  const banner = $("catchup-banner");
  const days = collectCatchupDays(data, today);
  state.catchupQueue = days;
  if (days.length === 0) { banner.classList.add("hidden"); return; }
  banner.classList.remove("hidden");
  $("catchup-text").textContent = `${days.length} day${days.length === 1 ? "" : "s"} need${days.length === 1 ? "s" : ""} logging`;
}

function renderReviewNamesBanner(data) {
  const banner = $("review-names-banner");
  if (state.reviewNamesDismissedThisSession) { banner.classList.add("hidden"); return; }
  const items = getPendingReviewItems(data);
  if (items.length === 0) { banner.classList.add("hidden"); return; }
  banner.classList.remove("hidden");
  $("review-names-text").textContent = `${items.length} drink name${items.length === 1 ? "" : "s"} to review`;
}

// ------------------- calendar -------------------

function renderCalendar(data) {
  const today = todayStr();
  if (!state.viewYear) { state.viewYear = yearOf(today); state.viewMonth = monthOf(today); }

  $("calendar-month-label").textContent = `${MONTH_NAMES[state.viewMonth - 1]} ${state.viewYear}`;

  const isCurrentMonth = state.viewYear === yearOf(today) && state.viewMonth === monthOf(today);
  $("btn-month-next").disabled = isCurrentMonth;

  const grid = $("calendar-grid");
  grid.innerHTML = "";

  const firstOfMonth = ymd(state.viewYear, state.viewMonth, 1);
  const leadingBlanks = mondayDow(firstOfMonth);
  const totalDays = daysInMonth(state.viewYear, state.viewMonth);

  // Blank leading cells (days outside the month): fully transparent, no
  // border, not interactive.
  for (let i = 0; i < leadingBlanks; i++) {
    const blank = document.createElement("div");
    blank.className = "cal-cell";
    grid.appendChild(blank);
  }

  // Dry-days goal only: a Mon–Sun week that reached the weekly goal stars
  // each of its alcohol-free days. Judged against the current goal setting
  // (past goals aren't stored), and a week can span two months.
  const goalMetByWeek = new Map();
  const weekGoalMet = data.settings.goalType === "dryDays"
    ? (dateStr) => {
      const weekStart = startOfWeekMonday(dateStr);
      if (!goalMetByWeek.has(weekStart)) {
        goalMetByWeek.set(weekStart, countDryDaysInRange(data, weekStart, addDays(weekStart, 6)) >= data.settings.weeklyGoal);
      }
      return goalMetByWeek.get(weekStart);
    }
    : () => false;

  for (let day = 1; day <= totalDays; day++) {
    const dateStr = ymd(state.viewYear, state.viewMonth, day);
    grid.appendChild(buildCalTile(data, dateStr, today, day, weekGoalMet));
  }
}

// Gold star: gradient body + darker rim for a bezel edge, and a smaller
// inner star with a white-to-clear sheen for the raised highlight. The
// gradients live once in index.html (#ol-star-gold / #ol-star-sheen).
const STAR_PATH = "M12 2.8l2.8 5.7 6.3.9-4.55 4.43 1.07 6.27L12 17.14 6.38 20.1l1.07-6.27L2.9 9.4l6.3-.9z";
const STAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path class="star-body" d="${STAR_PATH}"/>
  <path class="star-sheen" d="${STAR_PATH}" transform="translate(12 11.6) scale(0.62) translate(-12 -11.6)"/>
</svg>`;

function buildCalTile(data, dateStr, today, dayNum, weekGoalMet) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = "cal-tile";
  tile.textContent = String(dayNum);

  const isFuture = compareDateStr(dateStr, today) > 0;
  const isToday = dateStr === today;
  const entry = data.days[dateStr];

  if (isFuture) {
    tile.classList.add("is-future");
    tile.disabled = true;
    return tile;
  }

  if (isToday) tile.classList.add("is-today");

  if (entry && entry.drinks.length === 0) {
    tile.classList.add("is-dry");
    if (weekGoalMet(dateStr)) {
      const star = document.createElement("span");
      star.className = "cal-tile-star";
      star.innerHTML = STAR_SVG;
      tile.appendChild(star);
      tile.setAttribute("aria-label", `${dayNum}, alcohol-free, weekly goal met`);
    }
  } else if (entry) {
    tile.classList.add("is-drink");
    const badge = document.createElement("span");
    badge.className = "cal-tile-badge";
    badge.textContent = String(dayTotal(entry));
    tile.appendChild(badge);
  }

  // Every tap opens the day-detail sheet, pre-populated with whatever's
  // already logged (or blank) — there's no separate one-tap dry toggle.
  tile.addEventListener("click", () => openDayEditor(dateStr));

  return tile;
}

// ---- calendar month navigation (arrows + swipe) ----

function goToMonth(delta) {
  const today = todayStr();
  let y = state.viewYear, m = state.viewMonth + delta;
  while (m > 12) { m -= 12; y += 1; }
  while (m < 1) { m += 12; y -= 1; }
  // Forward stops at the current month; back navigation is unlimited.
  if (y > yearOf(today) || (y === yearOf(today) && m > monthOf(today))) return;
  state.viewYear = y;
  state.viewMonth = m;
  renderCalendar(getData());
}

$("btn-month-prev").addEventListener("click", () => goToMonth(-1));
$("btn-month-next").addEventListener("click", () => goToMonth(1));

(function setupCalendarSwipe() {
  const grid = $("calendar-grid");
  let startX = 0, startY = 0, tracking = false, decided = false, horizontal = false;

  grid.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    tracking = true;
    decided = false;
    horizontal = false;
  }, { passive: true });

  grid.addEventListener("touchmove", (e) => {
    if (!tracking) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!decided && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      decided = true;
      horizontal = Math.abs(dx) > Math.abs(dy);
    }
    if (horizontal) e.preventDefault(); // only steal the gesture once horizontal intent is clear
  }, { passive: false });

  grid.addEventListener("touchend", (e) => {
    if (!tracking) return;
    tracking = false;
    if (!horizontal) return;
    const dx = e.changedTouches[0].clientX - startX;
    const THRESHOLD = 40;
    if (dx <= -THRESHOLD) goToMonth(1);
    else if (dx >= THRESHOLD) goToMonth(-1);
  });
})();

// ------------------- more stats: percentages, trend, 6-month bars -------------------

function renderMoreStats(data, today) {
  const dryMonth = computeDryDaysThisMonth(data, today);
  const dryYear = computeDryDaysThisYear(data, today);
  $("stat-dry-month").textContent = String(dryMonth.dry);
  $("stat-dry-month-pct").textContent = `(${dryMonth.pct}%)`;
  $("stat-dry-year").textContent = String(dryYear.dry);
  $("stat-dry-year-pct").textContent = `(${dryYear.pct}%)`;

  const goalRow = $("stat-goal-weeks-row");
  if (data.settings.goalType === "dryDays") {
    const { met, total } = computeWeeklyGoalRecord(data, today);
    $("stat-goal-weeks").textContent = total > 0 ? `${met} of ${total} week${total === 1 ? "" : "s"}` : "—";
    $("stat-goal-weeks-pct").textContent = total > 0 ? `(${Math.round((met / total) * 100)}%)` : "";
    goalRow.classList.remove("hidden");
  } else {
    goalRow.classList.add("hidden");
  }

  renderAverageWithTrend(data, today, 7, "stat-avg7", "stat-avg7-trend");
  renderAverageWithTrend(data, today, 30, "stat-avg30", "stat-avg30-trend");

  const { unlogged, tracked } = computeUnloggedDays(data, today);
  const note = $("stat-unlogged-note");
  if (unlogged > 0) {
    const pct = tracked > 0 ? Math.round((unlogged / tracked) * 100) : 0;
    note.textContent = `${unlogged} day${unlogged === 1 ? "" : "s"} not logged (${pct}%) — counted as not alcohol-free and as zero drinks.`;
    note.classList.remove("hidden");
  } else {
    note.classList.add("hidden");
  }

  renderTrendChart(computeTrend30(data, today), computeTrend30(data, today, 30));
  renderBarChart(computeMonthly6(data, today));
}

// Rolling N-day average plus an arrow vs the N days before it — shown only
// once that whole prior window is tracked, so a partial period isn't
// compared as if its pre-start days were all zero.
function renderAverageWithTrend(data, today, days, valueId, trendId) {
  const avg = computeRollingAverage(data, today, days);
  $(valueId).textContent = avg.toFixed(1);
  const trend = $(trendId);
  const priorEnd = addDays(today, -days);
  if (compareDateStr(addDays(priorEnd, -(days - 1)), trackingStart(data)) < 0) {
    trend.classList.add("hidden");
    return;
  }
  const prior = computeRollingAverage(data, priorEnd, days);
  // Percent change from unrounded window totals (equal-length windows, so
  // totals compare the same as averages). From a zero prior there's no
  // meaningful percentage, so it just reads "up from 0".
  let currentTotal = 0, priorTotal = 0;
  for (let i = 0; i < days; i++) {
    currentTotal += dayTotal(data.days[addDays(today, -i)]);
    priorTotal += dayTotal(data.days[addDays(priorEnd, -i)]);
  }
  const dir = currentTotal > priorTotal ? "up" : currentTotal < priorTotal ? "down" : "same";
  const pct = priorTotal > 0 ? Math.round((Math.abs(currentTotal - priorTotal) / priorTotal) * 100) : null;
  trend.textContent = dir === "same" ? "no change"
    : pct === null ? "↑ from 0"
    : `${dir === "up" ? "↑" : "↓"} ${pct}%`;
  trend.className = `stat-row-trend is-${dir}`;
  trend.title = `vs prior ${days} days: ${prior.toFixed(1)} / day`;
}

// Catmull-Rom-to-Bezier smoothing, with control points clamped to the plot's
// vertical bounds so the curve can't overshoot above/below the chart area.
function smoothSvgPath(pts, yMin, yMax) {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;

  const clampY = (y) => Math.min(yMax, Math.max(yMin, y));
  let d = `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = clampY(p1[1] + (p2[1] - p0[1]) / 6);
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = clampY(p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

// `prior` is the 30 days before `points`, drawn index-aligned behind the
// current line as a faint ghost so the two periods compare day-for-day.
// Only the tracked tail of the prior window is drawn.
function renderTrendChart(points, prior) {
  const values = points.map((point) => point.total);
  const firstTracked = prior.findIndex((point) => point.tracked);
  const ghostValues = firstTracked === -1 ? [] : prior.slice(firstTracked).map((point) => point.total);
  const max = Math.max(1, ...values, ...ghostValues);
  const w = 320, h = 104;
  const topPad = 12, bottomPad = 25;
  const plotH = h - topPad - bottomPad;
  const stepX = w / (points.length - 1 || 1);

  const yFor = (v) => max > 0 ? topPad + plotH - (v / max) * plotH : h - bottomPad;
  const linePoints = values.map((v, i) => [i * stepX, yFor(v)]);
  const smoothPath = smoothSvgPath(linePoints, topPad, h - bottomPad);
  const ghostPath = ghostValues.length > 1
    ? smoothSvgPath(ghostValues.map((v, i) => [(i + firstTracked) * stepX, yFor(v)]), topPad, h - bottomPad)
    : "";

  const lastIdx = values.length - 1;
  const isPeak = (i) => {
    const v = values[i];
    if (v <= 0) return false;
    const left = i > 0 ? values[i - 1] : -Infinity;
    const right = i < lastIdx ? values[i + 1] : -Infinity;
    return v >= left && v >= right && (v > left || v > right);
  };

  let markers = "";
  let todayNeedsDot = true;
  for (let i = 0; i < values.length; i++) {
    if (!isPeak(i)) continue;
    if (i === lastIdx) todayNeedsDot = false;
    const cx = i * stepX, cy = yFor(values[i]);
    const badgeY = cy < 20 ? cy + 14 : cy - 14;
    markers += `<g class="trend-peak-badge">
      <circle cx="${cx.toFixed(1)}" cy="${badgeY.toFixed(1)}" r="9" />
      <text x="${cx.toFixed(1)}" y="${badgeY.toFixed(1)}">${values[i]}</text>
    </g>`;
  }
  if (todayNeedsDot) {
    const cx = lastIdx * stepX, cy = yFor(values[lastIdx]);
    markers += `<circle class="trend-today-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.5" />`;
  }

  const labelIndexes = [];
  for (let i = 0; i <= lastIdx; i += 7) labelIndexes.push(i);
  const dateLabels = labelIndexes.map((idx, position) => {
    const label = dateFromStr(points[idx].date).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const anchor = position === 0 ? "start" : idx === lastIdx ? "end" : "middle";
    return `<text class="trend-date-label" x="${(idx * stepX).toFixed(1)}" y="${h - 3}" text-anchor="${anchor}">${label}</text>`;
  }).join("");
  const sum = (arr) => arr.reduce((total, v) => total + v, 0);

  $("trend-chart").innerHTML = `
    <div class="trend-legend">
      <span><i class="legend-line daily"></i>Current (${sum(values)})</span>
      ${ghostPath ? `<span><i class="legend-line ghost"></i>Prior 30 days (${sum(ghostValues)})</span>` : ""}
    </div>
    <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-label="Daily drinks, last 30 days vs. the prior 30 days">
      <line x1="0" y1="${h - bottomPad}" x2="${w}" y2="${h - bottomPad}" stroke="var(--divider)" stroke-width="1" />
      ${ghostPath ? `<path class="trend-ghost" d="${ghostPath}" />` : ""}
      <path d="${smoothPath}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
      ${markers}
      ${dateLabels}
    </svg>`;
}

function renderBarChart(months) {
  const max = Math.max(1, ...months.map((m) => m.total));
  const container = $("bar-chart");
  container.innerHTML = "";
  for (const m of months) {
    const col = document.createElement("div");
    col.className = "bar-col";

    const track = document.createElement("div");
    track.className = "bar-track";
    const barHeight = Math.max(2, (m.total / max) * 100);
    track.style.setProperty("--bar-height", `${barHeight}%`);
    const fill = document.createElement("div");
    fill.className = "bar-fill" + (m.isPartial ? " is-current" : "");
    fill.style.height = `${barHeight}%`;
    track.appendChild(fill);
    if (m.total > 0) {
      const value = document.createElement("div");
      value.className = "bar-value";
      value.textContent = String(m.total);
      track.appendChild(value);
    }
    col.appendChild(track);

    const label = document.createElement("div");
    label.className = "bar-label";
    label.textContent = MONTH_NAMES[m.month1 - 1].slice(0, 3);
    col.appendChild(label);

    container.appendChild(col);
  }
}

// ------------------- day editor (bottom sheet) -------------------

function openDayEditor(dateStr) {
  state.editorDate = dateStr;
  state.openDrinkSlot = null;
  state.openPicker = null;
  renderDayEditor();
  $("sheet-backdrop").classList.remove("hidden");
  $("day-editor").classList.remove("hidden");
}

// `cancelCatchup` distinguishes "I decided this day, move on" (Done, No
// drinks, Clear — advances the queue) from "let me out" (X, tapping the
// backdrop, swiping down — stops the auto-advance so the sheet doesn't just
// pop back open for the next overdue day). The banner still reflects the
// true count of unlogged days either way, since it's recomputed from data.
function closeDayEditor(cancelCatchup) {
  $("sheet-backdrop").classList.add("hidden");
  $("day-editor").classList.add("hidden");
  state.editorDate = null;
  state.openPicker = null;
  renderHome();
  if (cancelCatchup) { state.catchupQueue = []; return; }
  advanceCatchupQueue();
}

// If a catch-up flow is in progress, open the next unlogged day; otherwise
// no-op. Called whenever the editor closes, regardless of how.
function advanceCatchupQueue() {
  if (state.catchupQueue.length === 0) return;
  const next = state.catchupQueue.shift();
  // The day may have been logged in the meantime by some other path — skip
  // straight through anything no longer unlogged.
  const data = getData();
  if (next in data.days) { advanceCatchupQueue(); return; }
  openDayEditor(next);
}

function renderDayEditor() {
  const dateStr = state.editorDate;
  if (!dateStr) return;
  const data = getData();
  const entry = data.days[dateStr] || { drinks: [] };

  const dt = dateFromStr(dateStr);
  const weekday = dt.toLocaleDateString(undefined, { weekday: "long" });
  $("day-editor-date").textContent = `${weekday}, ${MONTH_NAMES[dt.getMonth()]} ${dt.getDate()}`;

  // One card per type: an inactive "+" affordance at count 0, a stepper once
  // it's been tapped. No emoji — label only, per the redesign.
  const grid = $("day-editor-types");
  grid.innerHTML = "";
  for (const type of DRINK_TYPES) {
    const d = entry.drinks.find((x) => x.type === type.id);
    const count = d ? d.count : 0;

    const card = document.createElement("div");
    card.className = "type-card" + (count > 0 ? " is-active" : "");
    if (type.hint) card.title = `${type.label} — ${type.hint}`;

    const label = document.createElement("span");
    label.className = "type-card-label";
    label.textContent = type.label;
    card.appendChild(label);

    if (count === 0) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "type-card-add";
      add.textContent = "+";
      add.setAttribute("aria-label", `Add ${type.label}`);
      add.addEventListener("click", () => adjustDrink(dateStr, type.id, 1));
      card.appendChild(add);
    } else {
      const stepper = document.createElement("div");
      stepper.className = "type-stepper";
      stepper.innerHTML = `
        <button type="button" class="type-stepper-btn" data-action="dec">−</button>
        <span class="type-stepper-count">${count}</span>
        <button type="button" class="type-stepper-btn" data-action="inc">+</button>`;
      stepper.querySelector('[data-action="dec"]').addEventListener("click", () => adjustDrink(dateStr, type.id, -1));
      stepper.querySelector('[data-action="inc"]').addEventListener("click", () => adjustDrink(dateStr, type.id, 1));
      card.appendChild(stepper);
    }
    grid.appendChild(card);
  }

  renderDrinkDetails(data, entry, dateStr);
  const total = dayTotal(entry);
  const totalEl = $("day-editor-total");
  totalEl.innerHTML = `<strong>${total}</strong> drink${total === 1 ? "" : "s"}`;
  totalEl.classList.toggle("is-zero", total === 0);
}

// One compact line per logged drink ("Cocktail 2 · Negroni"), listed in
// the order the drinks were added and sitting above the type grid, so the
// list grows upward as drinks are added. Tapping a line opens its brand /
// drink / rating fields; only one line is open at a time.
function renderDrinkDetails(data, entry, dateStr) {
  const container = $("day-editor-details");
  container.innerHTML = "";
  const slots = [];
  for (const drink of entry.drinks) {
    const type = DRINK_TYPES.find((t) => t.id === drink.type);
    if (!type || drink.count < 1) continue;
    for (let index = 0; index < drink.count; index++) slots.push({ type, drink, index });
  }
  container.classList.toggle("hidden", slots.length === 0);

  for (const { type, drink, index } of slots) {
    const current = (drink.entries && drink.entries[index]) || { brand: "", drink: "" };
    const slotId = `${type.id}|${index}`;
    const isOpen = state.openDrinkSlot === slotId;
    const label = drink.count > 1 ? `${type.label} ${index + 1}` : type.label;
    const name = [current.brand, current.drink].map((v) => (v || "").trim()).filter(Boolean).join(" ");

    const row = document.createElement("div");
    row.className = "drink-slot" + (isOpen ? " is-open" : "");

    const head = document.createElement("button");
    head.type = "button";
    head.className = "drink-slot-head";
    head.setAttribute("aria-expanded", String(isOpen));
    const ratingIcon = current.rating
      ? `<span class="drink-slot-rating is-${current.rating}"><svg viewBox="0 0 24 24"><path d="${current.rating === "up" ? THUMB_UP_PATH : THUMB_DOWN_PATH}"/></svg></span>`
      : "";
    head.innerHTML = `
      <span class="split-swatch" style="--category-color:${type.color}"></span>
      <span class="drink-slot-label">${escapeHtml(label)}</span>
      <span class="drink-slot-name${name ? "" : " is-empty"}">${name ? escapeHtml(name) : "Add details"}</span>
      ${ratingIcon}
      <span class="drink-slot-chevron" aria-hidden="true"></span>`;
    head.addEventListener("click", () => {
      state.openDrinkSlot = isOpen ? null : slotId;
      state.openPicker = null;
      renderDayEditor();
    });
    row.appendChild(head);

    if (isOpen) {
      const body = document.createElement("div");
      body.className = "drink-slot-body";
      const fieldPair = document.createElement("div");
      fieldPair.className = "drink-field-pair";
      const fields = [
        { field: "brand", placeholder: "Brand", value: current.brand },
        { field: "drink", placeholder: "Drink", value: current.drink },
      ];
      for (const f of fields) {
        const pickerId = `${slotId}|${f.field}`;
        const pickOpen = state.openPicker === pickerId;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "drink-pick" + (pickOpen ? " is-open" : "");
        btn.setAttribute("aria-label", `${label} ${f.field}`);
        btn.setAttribute("aria-expanded", String(pickOpen));
        btn.innerHTML = `<span class="drink-pick-value${f.value ? "" : " is-placeholder"}">${escapeHtml(f.value || f.placeholder)}</span><span class="drink-pick-chevron" aria-hidden="true"></span>`;
        btn.addEventListener("click", () => {
          state.openPicker = pickOpen ? null : pickerId;
          renderDayEditor();
        });
        fieldPair.appendChild(btn);
      }
      body.appendChild(fieldPair);
      body.appendChild(buildRatingButtons(dateStr, type, index, current.rating));
      row.appendChild(body);

      const openField = fields.find((f) => state.openPicker === `${slotId}|${f.field}`);
      if (openField) {
        row.appendChild(buildNamePicker({
          field: openField.field,
          options: getNameUsage(data, type.id, openField.field, openField.field === "drink" ? current.brand : ""),
          current: openField.value,
          onPick: (value) => {
            setDrinkEntryField(dateStr, type.id, index, openField.field, value);
            // Picking a drink with no brand set fills in its most likely
            // brand (the one it's most often logged under).
            if (openField.field === "drink" && value && !current.brand) {
              const brand = getLikelyBrandForDrink(data, type.id, value);
              if (brand) setDrinkEntryField(dateStr, type.id, index, "brand", brand);
            }
            state.openPicker = null;
            renderDayEditor();
          },
        }));
      }
    }
    container.appendChild(row);
  }
}

const THUMB_UP_PATH = "M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3";
const THUMB_DOWN_PATH = "M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17";

// Subtle, greyed-out thumbs up/down counts for a named drink in the "By
// drink" list — omitted entirely when neither count is present.
function ratingTally(item) {
  if (!item || (!item.up && !item.down)) return "";
  const part = (path, count) => count > 0
    ? `<span class="rating-tally"><svg viewBox="0 0 24 24"><path d="${path}"/></svg>${count}</span>`
    : "";
  return `<span class="rating-tally-group">${part(THUMB_UP_PATH, item.up)}${part(THUMB_DOWN_PATH, item.down)}</span>`;
}

// Two stroke-only toggle buttons — thumbs up/down — that go solid once
// tapped. Tapping an already-active one clears the rating back to unset;
// tapping the other swaps it, so at most one is ever active per drink.
function buildRatingButtons(dateStr, type, index, rating) {
  const group = document.createElement("div");
  group.className = "drink-rating";

  const makeButton = (kind, path, label) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = rating === kind;
    btn.className = `rating-btn rating-${kind}` + (isActive ? " is-active" : "");
    btn.setAttribute("aria-label", `Mark ${type.label} drink ${index + 1} as ${label}`);
    btn.setAttribute("aria-pressed", String(isActive));
    btn.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
    btn.addEventListener("click", () => {
      setDrinkEntryRating(dateStr, type.id, index, isActive ? null : kind);
      renderDayEditor();
    });
    return btn;
  };

  group.appendChild(makeButton("up", THUMB_UP_PATH, "liked"));
  group.appendChild(makeButton("down", THUMB_DOWN_PATH, "disliked"));
  return group;
}

function setDrinkEntryRating(dateStr, typeId, index, rating) {
  const data = getData();
  const entry = data.days[dateStr];
  if (!entry) return;
  const drinkIndex = entry.drinks.findIndex((drink) => drink.type === typeId);
  if (drinkIndex === -1 || index >= entry.drinks[drinkIndex].count) return;
  const drink = entry.drinks[drinkIndex];
  const entries = Array.isArray(drink.entries) ? drink.entries.slice(0, drink.count) : [];
  while (entries.length < drink.count) entries.push({ brand: "", drink: "" });
  const current = entries[index] || { brand: "", drink: "" };
  entries[index] = { ...current, rating };
  entry.drinks[drinkIndex] = { ...drink, entries };
  setData(data);
}

// In-app picker for a brand or drink name, replacing the iOS select
// wheel: saved names most-used first with counts, a search box that also
// adds new names ("+ Add “…”" or Enter), and a way to clear the value.
// Filtering happens in place so typing never re-renders (and blurs) it.
function buildNamePicker({ field, options, current, onPick }) {
  const noun = field === "brand" ? "brand" : "drink";
  const picker = document.createElement("div");
  picker.className = "drink-picker";

  const search = document.createElement("input");
  search.type = "text";
  search.className = "drink-picker-search";
  search.placeholder = options.length ? `Search or add a ${noun}` : `Type a new ${noun}`;
  search.maxLength = 60;
  search.setAttribute("aria-label", search.placeholder);
  picker.appendChild(search);

  const list = document.createElement("div");
  list.className = "drink-picker-list";
  const currentKey = (current || "").trim().toLocaleLowerCase();

  const makeOption = (text, onClick, extraClass, count) => {
    const opt = document.createElement("button");
    opt.type = "button";
    opt.className = `drink-picker-opt${extraClass ? " " + extraClass : ""}`;
    opt.innerHTML = `<span>${escapeHtml(text)}</span>${count ? `<small>${count}×</small>` : ""}`;
    opt.addEventListener("click", onClick);
    return opt;
  };

  const optionEls = options.map((o) => {
    const el = makeOption(o.name, () => onPick(o.name), o.name.toLocaleLowerCase() === currentKey ? "is-selected" : "", o.count);
    el.dataset.key = o.name.toLocaleLowerCase();
    el.dataset.name = o.name;
    list.appendChild(el);
    return el;
  });

  // Reads its value from the search box at tap time.
  const add = makeOption("", () => onPick(search.value.trim()), "is-add");
  add.hidden = true;
  list.appendChild(add);

  if (current) list.appendChild(makeOption(field === "brand" ? "No brand" : "No drink name", () => onPick(""), "is-none"));
  picker.appendChild(list);

  const refresh = () => {
    const q = search.value.trim();
    const key = q.toLocaleLowerCase();
    let visible = 0, exact = false;
    for (const el of optionEls) {
      const show = !key || el.dataset.key.includes(key);
      el.hidden = !show;
      if (show) visible++;
      if (el.dataset.key === key) exact = true;
    }
    add.hidden = !q || exact;
    if (q) add.querySelector("span").textContent = `+ Add “${q}”`;
    return { q, visible, exact };
  };
  search.addEventListener("input", refresh);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const { q, visible, exact } = refresh();
    if (!q) return;
    // Enter takes an exact or single remaining match, else adds what's typed.
    if (exact) onPick(optionEls.find((el) => el.dataset.key === q.toLocaleLowerCase()).dataset.name);
    else if (visible === 1) onPick(optionEls.find((el) => !el.hidden).dataset.name);
    else onPick(q);
  });

  // Nothing saved yet: go straight to typing.
  requestAnimationFrame(() => {
    picker.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (!options.length) search.focus();
  });
  return picker;
}

function setDrinkEntryField(dateStr, typeId, index, field, value) {
  const data = getData();
  const entry = data.days[dateStr];
  if (!entry) return;
  const drinkIndex = entry.drinks.findIndex((drink) => drink.type === typeId);
  if (drinkIndex === -1 || index >= entry.drinks[drinkIndex].count) return;
  const drink = entry.drinks[drinkIndex];
  const entries = Array.isArray(drink.entries) ? drink.entries.slice(0, drink.count) : [];
  while (entries.length < drink.count) entries.push({ brand: "", drink: "" });
  const current = entries[index] || { brand: "", drink: "" };
  entries[index] = {
    brand: field === "brand" ? value.slice(0, 60) : current.brand,
    drink: field === "drink" ? value.slice(0, 60) : current.drink,
    ...(current.rating ? { rating: current.rating } : {}),
  };
  entry.drinks[drinkIndex] = { ...drink, entries };
  setData(data);
  renderHome();
}

// Adds/removes one drink of `typeId` for `dateStr`, writing straight
// through to localStorage so Home stays live behind the sheet.
function adjustDrink(dateStr, typeId, delta) {
  const data = getData();
  const entry = data.days[dateStr] || { drinks: [] };
  const drinks = entry.drinks.slice();
  const idx = drinks.findIndex((d) => d.type === typeId);
  if (idx === -1) {
    if (delta > 0) {
      drinks.push({ type: typeId, count: 1, entries: [{ brand: "", drink: "" }] });
      state.openDrinkSlot = `${typeId}|0`;
    }
  } else {
    const newCount = drinks[idx].count + delta;
    if (newCount <= 0) drinks.splice(idx, 1);
    else {
      // Another of the same type is usually the same drink, so it starts
      // as a copy of the previous one's brand/drink (never its rating).
      const entries = (drinks[idx].entries || []).slice(0, newCount);
      while (entries.length < newCount) {
        const prev = entries[entries.length - 1] || { brand: "", drink: "" };
        entries.push({ brand: prev.brand || "", drink: prev.drink || "" });
      }
      drinks[idx] = { ...drinks[idx], count: newCount, entries };
      if (delta > 0) state.openDrinkSlot = `${typeId}|${newCount - 1}`;
    }
  }
  state.openPicker = null;
  if (state.openDrinkSlot) {
    const [openType, openIndex] = state.openDrinkSlot.split("|");
    const d = drinks.find((x) => x.type === openType);
    if (!d || Number(openIndex) >= d.count) state.openDrinkSlot = null;
  }
  data.days[dateStr] = { drinks };
  setData(data);
  renderDayEditor();
  renderHome();
}

// Mutually exclusive with logging drinks: marking a day alcohol-free clears
// any counts for it, and logging a drink implicitly un-marks it (drinks.length
// becomes > 0, which is exactly what "alcohol-free" checks against).
$("btn-mark-dry").addEventListener("click", () => {
  const data = getData();
  data.days[state.editorDate] = { drinks: [] };
  setData(data);
  closeDayEditor();
});

$("btn-clear-day").addEventListener("click", () => {
  const data = getData();
  delete data.days[state.editorDate];
  setData(data);
  closeDayEditor();
});

$("btn-day-done").addEventListener("click", () => closeDayEditor());

$("btn-day-editor-close").addEventListener("click", () => closeDayEditor(true));

$("sheet-backdrop").addEventListener("click", () => {
  if (!$("name-review-editor").classList.contains("hidden")) { closeNameReviewSheet(); return; }
  closeDayEditor(true);
});

(function setupSheetSwipeDown() {
  const sheet = $("day-editor");
  let startY = 0, currentDy = 0, tracking = false;
  sheet.addEventListener("touchstart", (e) => {
    // Only start the close-swipe from the handle area to avoid hijacking
    // scrolling within the sheet's content.
    if (!e.target.closest(".sheet-handle")) return;
    startY = e.touches[0].clientY;
    tracking = true;
    currentDy = 0;
  }, { passive: true });
  sheet.addEventListener("touchmove", (e) => {
    if (!tracking) return;
    currentDy = Math.max(0, e.touches[0].clientY - startY);
    sheet.style.transform = `translateY(${currentDy}px)`;
  }, { passive: true });
  sheet.addEventListener("touchend", () => {
    if (!tracking) return;
    tracking = false;
    sheet.style.transform = "";
    if (currentDy > 80) closeDayEditor(true);
  });
})();

$("btn-catchup-log").addEventListener("click", () => {
  if (state.catchupQueue.length === 0) return;
  const sorted = state.catchupQueue.slice().sort(compareDateStr);
  state.catchupQueue = sorted.slice(1);
  openDayEditor(sorted[0]);
});

// Dismissal is remembered per day, so those days never re-trigger the
// banner; a newly missed day later on brings it back for just that day.
// Entries older than the 60-day catch-up window can never show again, so
// they're pruned to keep the list bounded.
$("btn-catchup-dismiss").addEventListener("click", () => {
  const data = getData();
  const today = todayStr();
  const cutoff = addDays(today, -60);
  const merged = new Set(data.catchupDismissed.filter((d) => compareDateStr(d, cutoff) >= 0));
  for (const d of collectCatchupDays(data, today)) merged.add(d);
  data.catchupDismissed = [...merged].sort(compareDateStr);
  setData(data);
  state.catchupQueue = [];
  $("catchup-banner").classList.add("hidden");
});

$("btn-review-names").addEventListener("click", () => openNameReviewSheet());

$("btn-review-names-dismiss").addEventListener("click", () => {
  state.reviewNamesDismissedThisSession = true;
  $("review-names-banner").classList.add("hidden");
});

function openNameReviewSheet() {
  const items = getPendingReviewItems(getData());
  state.reviewItems = items;
  const list = $("name-review-list");
  list.innerHTML = "";
  items.forEach((item, index) => {
    const typeLabel = (DRINK_TYPES.find((t) => t.id === item.typeId) || {}).label || item.typeId;
    const row = document.createElement("div");
    row.className = "name-review-row";
    row.innerHTML = `
      <div class="name-review-heading"><span>${escapeHtml(typeLabel)}</span><span class="name-review-raw">"${escapeHtml(item.raw)}"</span></div>
      <label class="drink-field">
        <span class="drink-field-label">Brand</span>
        <input type="text" class="drink-name-input" data-review-field="brand" data-review-index="${index}" value="${escapeHtml(item.brand)}" maxlength="60">
      </label>
      <label class="drink-field">
        <span class="drink-field-label">Drink</span>
        <input type="text" class="drink-name-input" data-review-field="drink" data-review-index="${index}" value="${escapeHtml(item.drink)}" maxlength="60">
      </label>`;
    list.appendChild(row);
  });
  $("sheet-backdrop").classList.remove("hidden");
  $("name-review-editor").classList.remove("hidden");
}

function closeNameReviewSheet() {
  $("sheet-backdrop").classList.add("hidden");
  $("name-review-editor").classList.add("hidden");
}

$("btn-name-review-close").addEventListener("click", closeNameReviewSheet);

$("btn-name-review-save").addEventListener("click", () => {
  const corrections = (state.reviewItems || []).map((item, index) => {
    const brandInput = document.querySelector(`[data-review-field="brand"][data-review-index="${index}"]`);
    const drinkInput = document.querySelector(`[data-review-field="drink"][data-review-index="${index}"]`);
    return { typeId: item.typeId, raw: item.raw, brand: brandInput ? brandInput.value : item.brand, drink: drinkInput ? drinkInput.value : item.drink };
  });
  applyNameReview(corrections);
  state.reviewItems = [];
  closeNameReviewSheet();
  renderHome();
  toast("Drink names updated");
});

// ------------------- welcome / onboarding -------------------

// iOS has no API to trigger its own "Add to Home Screen" sheet — Apple never
// exposed one, deliberately, so a page can't spam the prompt the way some
// Android browsers' beforeinstallprompt gets abused. The closest honest
// substitute: detect Safari-on-iOS running as a plain tab (not already
// installed) and show a clearer two-step picture plus a nudge toward the
// browser's own Share button, rather than a paragraph of instructions.
function isIOSDevice() {
  const isIOSUA = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isIPadOS13Plus = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return isIOSUA || isIPadOS13Plus;
}

function isStandaloneDisplay() {
  return window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

(function setupAddToHomeScreenHint() {
  if (isStandaloneDisplay()) {
    // Already installed — telling someone to add it again is just noise.
    $("welcome-callout").classList.add("hidden");
    return;
  }
  if (isIOSDevice()) {
    $("ios-add-steps").classList.remove("hidden");
    $("ios-bounce-hint").classList.remove("hidden");
  }
})();

$("btn-get-started").addEventListener("click", () => {
  const data = getData();
  data.onboarded = true;
  setData(data);
  showScreen("screen-home");
});

// ------------------- drink insights -------------------

const STATS_PERIODS = {
  all: { days: null, label: "All time" },
  week: { days: 7, label: "Last 7 days" },
  month: { days: 30, label: "Last 30 days" },
  quarter: { days: 90, label: "Last 3 months" },
  year: { days: 365, label: "Last year" },
};

function computeDrinkInsights(data, today, days) {
  const dateKeys = Object.keys(data.days);
  const from = days == null
    ? dateKeys.reduce((min, d) => (min === null || compareDateStr(d, min) < 0 ? d : min), null) || today
    : addDays(today, -(days - 1));
  const categories = new Map(DRINK_TYPES.map((type) => [type.id, {
    type,
    total: 0,
    named: 0,
    brands: new Map(),
    drinkNames: new Map(),
  }]));

  for (const [dateStr, entry] of Object.entries(data.days)) {
    if (compareDateStr(dateStr, from) < 0 || compareDateStr(dateStr, today) > 0) continue;
    for (const drink of entry.drinks) {
      const category = categories.get(drink.type);
      if (!category) continue;
      category.total += drink.count;
      for (const e of drink.entries || []) {
        const brand = (e.brand || "").trim();
        const drinkName = (e.drink || "").trim();
        if (drinkName) category.named++;
        if (brand) {
          const key = brand.toLocaleLowerCase();
          const existing = category.brands.get(key);
          if (existing) existing.count++;
          else category.brands.set(key, { name: brand, count: 1 });
        }
        if (drinkName) {
          const key = drinkName.toLocaleLowerCase();
          const existing = category.drinkNames.get(key);
          if (existing) {
            existing.count++;
            if (e.rating === "up") existing.up++;
            else if (e.rating === "down") existing.down++;
          } else {
            category.drinkNames.set(key, {
              name: drinkName,
              count: 1,
              up: e.rating === "up" ? 1 : 0,
              down: e.rating === "down" ? 1 : 0,
            });
          }
        }
      }
    }
  }

  const list = [...categories.values()];
  const total = list.reduce((sum, category) => sum + category.total, 0);
  const named = list.reduce((sum, category) => sum + category.named, 0);
  const distinct = list.reduce((sum, category) => sum + category.drinkNames.size, 0);
  const max = Math.max(0, ...list.map((category) => category.total));
  const leader = max > 0 ? list.find((category) => category.total === max) : null;
  return { from, today, list, total, named, distinct, max, leader };
}

function shortRangeDate(dateStr) {
  return dateFromStr(dateStr).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function jumpToCategoryCard(categoryId) {
  const card = $(`category-card-${categoryId}`);
  if (!card) return;
  setCategoryCardOpen(card, true);
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  card.classList.add("is-jump-target");
  window.setTimeout(() => card.classList.remove("is-jump-target"), 1200);
}

// Which category cards are expanded on the Your drinks screen (per device).
const LS_OPEN_CATEGORIES_KEY = "ol-open-categories";

function loadOpenCategories() {
  try {
    return new Set(JSON.parse(localStorage.getItem(LS_OPEN_CATEGORIES_KEY)) || []);
  } catch {
    return new Set();
  }
}

function setCategoryCardOpen(card, open) {
  card.classList.toggle("is-open", open);
  card.querySelector(".category-card-toggle").setAttribute("aria-expanded", String(open));
  const openIds = loadOpenCategories();
  if (open) openIds.add(card.dataset.categoryId);
  else openIds.delete(card.dataset.categoryId);
  try {
    localStorage.setItem(LS_OPEN_CATEGORIES_KEY, JSON.stringify([...openIds]));
  } catch {
    // Storage unavailable: the toggle still works for this visit.
  }
}

function renderCategorySplit(stats) {
  const container = $("drink-category-split");
  const withDrinks = [...stats.list].filter((category) => category.total > 0).sort((a, b) => b.total - a.total);

  if (withDrinks.length === 0) {
    container.innerHTML = "";
    return;
  }

  const segments = withDrinks.map((category) => {
    const pct = (category.total / stats.total) * 100;
    return `<button type="button" class="split-segment" data-category-id="${category.type.id}" style="width:${pct.toFixed(2)}%;--category-color:${category.type.color}" title="${escapeHtml(category.type.label)}: ${category.total} (${Math.round(pct)}%)" aria-label="Jump to ${escapeHtml(category.type.label)} details"></button>`;
  }).join("");

  const legend = withDrinks.map((category) => {
    const pct = Math.round((category.total / stats.total) * 100);
    return `
      <button type="button" class="split-legend-item" data-category-id="${category.type.id}" aria-label="Jump to ${escapeHtml(category.type.label)} details">
        <span class="split-swatch" style="--category-color:${category.type.color}"></span>
        <span class="split-legend-label">${escapeHtml(category.type.label)}</span>
        <span class="split-legend-pct">${pct}%</span>
      </button>`;
  }).join("");

  container.innerHTML = `
    <div class="split-bar">${segments}</div>
    <div class="split-legend">${legend}</div>`;

  container.querySelectorAll("[data-category-id]").forEach((el) => {
    el.addEventListener("click", () => jumpToCategoryCard(el.dataset.categoryId));
  });
  fitSplitLegend(container.querySelector(".split-legend"));
}

// Keeps the legend on one line: the smallest categories fold into a
// "+N more" item that scrolls to the category list.
function fitSplitLegend(legend) {
  if (!legend.clientWidth) return;
  const items = [...legend.querySelectorAll(".split-legend-item")];
  let hidden = 0;
  while (legend.scrollWidth > legend.clientWidth && hidden < items.length - 1) {
    hidden++;
    items[items.length - hidden].hidden = true;
    let more = legend.querySelector(".split-legend-more");
    if (!more) {
      more = document.createElement("button");
      more.type = "button";
      more.className = "split-legend-item split-legend-more";
      more.addEventListener("click", () => {
        $("drink-category-stats").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      legend.appendChild(more);
    }
    more.textContent = `+${hidden} more`;
  }
}

// Expanded category lists show this many rows, then one "Other" line.
const CATEGORY_TOP_N = 5;

function otherRow(rest) {
  if (rest.length === 0) return "";
  const count = rest.reduce((sum, item) => sum + item.count, 0);
  return `
      <div class="brand-stat-row is-unnamed">
        <span>Other (${rest.length} more)</span>
        <strong>${count}</strong>
      </div>`;
}

function renderDrinkInsights() {
  const period = STATS_PERIODS[state.statsPeriod];
  const stats = computeDrinkInsights(getData(), todayStr(), period.days);
  document.querySelectorAll(".period-option").forEach((button) => {
    const active = button.dataset.period === state.statsPeriod;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  });

  $("drinks-period-label").textContent = `${period.label} · ${shortRangeDate(stats.from)}–${shortRangeDate(stats.today)}`;
  $("drinks-total").textContent = String(stats.total);
  $("drinks-named-total").textContent = String(stats.named);
  $("drinks-distinct-total").textContent = String(stats.distinct);
  $("drinks-named-percent").textContent = stats.total ? `${Math.round((stats.named / stats.total) * 100)}%` : "0%";

  renderCategorySplit(stats);
  renderDrinkViews(getData(), stats.from, stats.today);
  renderDrinkCompares(getData(), stats.today, period.days);
  $("period-trigger-label").textContent = PERIOD_TRIGGER_LABELS[state.statsPeriod];

  const container = $("drink-category-stats");
  container.innerHTML = "";
  const openIds = loadOpenCategories();
  const sortedList = [...stats.list].filter((category) => category.total > 0).sort((a, b) => b.total - a.total);
  for (const category of sortedList) {
    const isLeader = category === stats.leader;
    const fillPercent = category.total > 0 ? Math.max(4, (category.total / stats.max) * 100) : 0;
    const isOpen = openIds.has(category.type.id);
    const brands = [...category.brands.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const drinkNames = [...category.drinkNames.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const unnamed = category.total - category.named;

    const card = document.createElement("article");
    card.id = `category-card-${category.type.id}`;
    card.className = "drink-category-card" + (isLeader ? " is-leader" : "") + (isOpen ? " is-open" : "");
    card.dataset.categoryId = category.type.id;
    card.style.setProperty("--category-color", category.type.color);

    const statRows = (items) => items.slice(0, CATEGORY_TOP_N).map((item) => `
      <div class="brand-stat-row">
        <span>${escapeHtml(item.name)}</span>
        <span class="brand-stat-right">${ratingTally(item)}<strong>${item.count}</strong></span>
      </div>`).join("") + otherRow(items.slice(CATEGORY_TOP_N));
    const brandRows = brands.length > 0 ? `
      <p class="name-list-subhead">By brand</p>
      ${statRows(brands)}` : "";
    const unnamedRow = unnamed > 0 ? `
      <div class="brand-stat-row is-unnamed">
        <span>Not specified</span>
        <strong>${unnamed}</strong>
      </div>` : "";
    const drinkRows = (drinkNames.length > 0 || unnamedRow) ? `
      <p class="name-list-subhead">By drink</p>
      ${statRows(drinkNames)}${unnamedRow}` : "";
    const emptyRow = category.total === 0 ? `<p class="category-empty">Nothing logged in this period.</p>` : "";

    card.innerHTML = `
      <button type="button" class="category-card-toggle" aria-expanded="${isOpen}" aria-controls="category-list-${category.type.id}">
        <div class="category-card-heading">
          <div class="category-title-line">
            <h3>${category.type.label}</h3>
            ${isLeader ? '<span class="leader-chip">Leader</span>' : ""}
          </div>
          <p><strong>${category.total}</strong> drink${s(category.total)} · <strong>${category.drinkNames.size}</strong> named option${s(category.drinkNames.size)}</p>
        </div>
        <span class="category-card-total">${category.total}</span>
        <span class="category-card-chevron" aria-hidden="true"></span>
      </button>
      <div class="category-meter" aria-hidden="true"><span style="width:${fillPercent.toFixed(1)}%"></span></div>
      <div id="category-list-${category.type.id}" class="category-name-list">${brandRows}${drinkRows}${emptyRow}</div>`;
    card.querySelector(".category-card-toggle").addEventListener("click", () => {
      setCategoryCardOpen(card, !card.classList.contains("is-open"));
    });
    container.appendChild(card);
  }
  showDrinkView(state.drinksView);
}

// ------------------- drink insight views (swipeable) -------------------
// "Your drinks" has several swipeable views over the same period: the
// Overview above, plus four charts that each answer one question. All of
// them follow the A/W/M/Q/Y period picker.

const DRINK_VIEWS = ["overview", "rhythm", "heavy", "mix", "enjoyment"];
const WEEKDAY_SHORT = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAY_PLURAL = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function drinkTypeById(id) { return DRINK_TYPES.find((t) => t.id === id); }

function forEachDayInRange(from, to, fn) {
  let guard = 0;
  for (let d = from; compareDateStr(d, to) <= 0 && guard < 20000; d = addDays(d, 1), guard++) fn(d);
}

// Legend of only the types that appear in `byType` totals, biggest first.
function renderTypeLegend(el, byType) {
  const present = DRINK_TYPES.filter((t) => byType[t.id] > 0).sort((a, b) => byType[b.id] - byType[a.id]);
  el.innerHTML = present.map((t) => `
    <span class="view-legend-item"><span class="split-swatch" style="--category-color:${t.color}"></span>${escapeHtml(t.label)}</span>`).join("");
}

// Stacked segments (bottom-up in DRINK_TYPES order) for one column.
function stackSegments(byType, scale) {
  return DRINK_TYPES.filter((t) => byType[t.id] > 0).map((t) =>
    `<span class="stack-seg" style="height:${(byType[t.id] * scale).toFixed(2)}%;background:${t.color}" title="${escapeHtml(t.label)}: ${byType[t.id]}"></span>`
  ).join("");
}

function leadingType(byType) {
  let best = null;
  for (const t of DRINK_TYPES) if (byType[t.id] > 0 && (!best || byType[t.id] > byType[best.id])) best = t;
  return best;
}

// --- Week rhythm: average drinks per weekday, split by type, plus how often
// each weekday is alcohol-free. Only logged days count, so an unlogged
// Friday doesn't read as a dry one.
function computeWeekRhythm(data, from, today) {
  const rows = Array.from({ length: 7 }, () => ({ logged: 0, dry: 0, total: 0, byType: {} }));
  forEachDayInRange(from, today, (d) => {
    const entry = data.days[d];
    if (!entry) return;
    const row = rows[mondayDow(d)];
    row.logged++;
    if (entry.drinks.length === 0) row.dry++;
    for (const x of entry.drinks) {
      row.total += x.count;
      row.byType[x.type] = (row.byType[x.type] || 0) + x.count;
    }
  });
  return rows;
}

function renderWeekRhythm(data, from, today) {
  const rows = computeWeekRhythm(data, from, today);
  const avgs = rows.map((r) => (r.logged ? r.total / r.logged : 0));
  const maxAvg = Math.max(...avgs);
  const allTypes = {};
  rows.forEach((r) => { for (const [k, v] of Object.entries(r.byType)) allTypes[k] = (allTypes[k] || 0) + v; });

  const cols = rows.map((r, i) => {
    const avg = avgs[i];
    // Column height is the weekday's average vs the tallest; segments
    // split that column by each type's share of the weekday's drinks.
    return `
      <div class="vcol">
        <div class="vcol-track">
          <div class="vcol-stack" style="height:${maxAvg > 0 ? ((avg / maxAvg) * 100).toFixed(2) : 0}%">
            <span class="vcol-value">${r.logged ? avg.toFixed(1) : "–"}</span>
            <div class="vcol-bars">${r.total ? stackSegments(r.byType, 100 / r.total) : ""}</div>
          </div>
        </div>
        <span class="vcol-label">${WEEKDAY_SHORT[i]}</span>
      </div>`;
  }).join("");

  const dryRow = rows.map((r) => `<span>${r.logged ? `${Math.round((r.dry / r.logged) * 100)}%` : "–"}</span>`).join("");

  $("rhythm-chart").innerHTML = `
    <div class="vcols">${cols}</div>
    <p class="rhythm-dry-caption">Alcohol-free</p>
    <div class="rhythm-dry-row">${dryRow}</div>`;
  renderTypeLegend($("rhythm-legend"), allTypes);

  const sentences = [];
  if (maxAvg > 0) {
    const top = avgs.indexOf(maxAvg);
    const lead = leadingType(rows[top].byType);
    const leadPct = lead ? Math.round((rows[top].byType[lead.id] / rows[top].total) * 100) : 0;
    sentences.push(`${WEEKDAY_PLURAL[top]} average ${maxAvg.toFixed(1)} drinks${lead ? `, mostly ${lead.label.toLocaleLowerCase()} (${leadPct}%)` : ""}.`);
  }
  const dryRates = rows.map((r) => (r.logged ? r.dry / r.logged : -1));
  const bestDry = Math.max(...dryRates);
  if (bestDry > 0) {
    // Name every weekday tied for most alcohol-free, not just the first.
    const tied = WEEKDAY_PLURAL.filter((_, i) => dryRates[i] === bestDry);
    const names = tied.length > 1 ? `${tied.slice(0, -1).join(", ")} and ${tied[tied.length - 1]}` : tied[0];
    sentences.push(bestDry === 1
      ? `${names} ${tied.length > 1 ? "have" : "has"} always been alcohol-free.`.replace(/^(\w+days) has/, "$1 have")
      : `${names} are alcohol-free ${Math.round(bestDry * 100)}% of the time.`);
  }
  $("rhythm-takeaway").textContent = sentences.join(" ") || "Nothing logged in this period yet.";
}

// --- Heavy days: how many drinks on the days you drink.
const HEAVY_BUCKETS = [
  { label: "1 drink", min: 1, max: 1, color: "#A9BFAF" },
  { label: "2 drinks", min: 2, max: 2, color: "var(--accent)" },
  { label: "3 drinks", min: 3, max: 3, color: "var(--warn)" },
  { label: "4+ drinks", min: 4, max: Infinity, color: "var(--danger)" },
];

function renderHeavyDays(data, from, today) {
  const counts = HEAVY_BUCKETS.map(() => 0);
  let drinkingDays = 0, dryDays = 0, heaviest = null;
  forEachDayInRange(from, today, (d) => {
    const entry = data.days[d];
    if (!entry) return;
    const total = dayTotal(entry);
    if (total === 0) { dryDays++; return; }
    drinkingDays++;
    counts[HEAVY_BUCKETS.findIndex((b) => total >= b.min && total <= b.max)]++;
    if (!heaviest || total > heaviest.total) heaviest = { date: d, total };
  });
  const maxCount = Math.max(1, ...counts);

  $("heavy-chart").innerHTML = HEAVY_BUCKETS.map((b, i) => {
    const pct = drinkingDays ? Math.round((counts[i] / drinkingDays) * 100) : 0;
    return `
      <div class="hbar-row">
        <span class="hbar-label">${b.label}</span>
        <span class="hbar-track"><span class="hbar-fill" style="width:${counts[i] ? Math.max(3, (counts[i] / maxCount) * 100).toFixed(1) : 0}%;background:${b.color}"></span></span>
        <span class="hbar-value"><strong>${counts[i]}</strong> <span>${pct}%</span></span>
      </div>`;
  }).join("") + `<p class="heavy-meta">${drinkingDays} drinking day${s(drinkingDays)} · ${dryDays} alcohol-free</p>`;

  if (drinkingDays === 0) {
    $("heavy-takeaway").textContent = dryDays ? "No drinking days in this period." : "Nothing logged in this period yet.";
    return;
  }
  const heavy = counts[2] + counts[3];
  const heavyPct = Math.round((heavy / drinkingDays) * 100);
  const dt = dateFromStr(heaviest.date);
  const when = dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  $("heavy-takeaway").textContent = `${heavyPct}% of drinking days were 3+ (${heavy} of ${drinkingDays}). Heaviest: ${heaviest.total} on ${when}.`;
}

// --- Mix over time: per-bucket share of drink types (100% stacked), with
// the bucket's total on top. Bucket size follows the period's span: days
// for a week, weeks up to ~4 months, months beyond.
function mixBuckets(from, today) {
  let span = 0;
  forEachDayInRange(from, today, () => { span++; });
  const buckets = [];
  if (span <= 7) {
    forEachDayInRange(from, today, (d) => buckets.push({ start: d, end: d, label: WEEKDAY_SHORT[mondayDow(d)] }));
  } else if (span <= 120) {
    for (let w = startOfWeekMonday(from); compareDateStr(w, today) <= 0; w = addDays(w, 7)) {
      const start = compareDateStr(w, from) < 0 ? from : w;
      const end = compareDateStr(addDays(w, 6), today) > 0 ? today : addDays(w, 6);
      buckets.push({ start, end, label: shortRangeDate(w) });
    }
  } else {
    let y = yearOf(from), m = monthOf(from);
    while (ymd(y, m, 1) <= today) {
      const first = ymd(y, m, 1), last = ymd(y, m, daysInMonth(y, m));
      buckets.push({
        start: compareDateStr(first, from) < 0 ? from : first,
        end: compareDateStr(last, today) > 0 ? today : last,
        label: m === 1 ? `${MONTH_SHORT[0]} ’${String(y).slice(2)}` : MONTH_SHORT[m - 1],
      });
      m++; if (m > 12) { m = 1; y++; }
    }
  }
  return buckets;
}

function renderMixOverTime(data, from, today) {
  const buckets = mixBuckets(from, today).map((b) => {
    const byType = {};
    let total = 0;
    forEachDayInRange(b.start, b.end, (d) => {
      for (const x of (data.days[d] || { drinks: [] }).drinks) {
        byType[x.type] = (byType[x.type] || 0) + x.count;
        total += x.count;
      }
    });
    return { ...b, byType, total };
  });
  const allTypes = {};
  buckets.forEach((b) => { for (const [k, v] of Object.entries(b.byType)) allTypes[k] = (allTypes[k] || 0) + v; });
  const thin = buckets.length > 8;

  $("mix-chart").innerHTML = `<div class="vcols">${buckets.map((b, i) => `
    <div class="vcol">
      <div class="vcol-track">
        <div class="vcol-stack" style="height:${b.total ? 100 : 0}%">
          <span class="vcol-value">${b.total}</span>
          <div class="vcol-bars">${b.total ? stackSegments(b.byType, 100 / b.total) : ""}</div>
        </div>
      </div>
      <span class="vcol-label">${thin && i % 2 ? "" : escapeHtml(b.label)}</span>
    </div>`).join("")}</div>`;
  renderTypeLegend($("mix-legend"), allTypes);

  // Takeaway: the biggest change in a type's share between the first and
  // second half of the period, if it moved by 10+ points.
  const withDrinks = buckets.filter((b) => b.total > 0);
  // Needs a few columns with drinks before a shift means anything.
  let text = withDrinks.length ? "" : "Nothing logged in this period yet.";
  if (withDrinks.length >= 4) {
    const half = Math.floor(withDrinks.length / 2);
    const share = (list) => {
      const byType = {}; let total = 0;
      list.forEach((b) => { total += b.total; for (const [k, v] of Object.entries(b.byType)) byType[k] = (byType[k] || 0) + v; });
      return (id) => (total ? ((byType[id] || 0) / total) * 100 : 0);
    };
    const early = share(withDrinks.slice(0, half)), late = share(withDrinks.slice(withDrinks.length - half));
    let best = null;
    for (const t of DRINK_TYPES) {
      const delta = late(t.id) - early(t.id);
      if (!best || Math.abs(delta) > Math.abs(best.delta)) best = { t, delta, from: early(t.id), to: late(t.id) };
    }
    text = best && Math.abs(best.delta) >= 10
      ? `${best.t.label} went from ${Math.round(best.from)}% to ${Math.round(best.to)}% of your drinks.`
      : "Your mix has stayed fairly steady.";
  }
  $("mix-takeaway").textContent = text;
}

// --- Enjoyment: most-logged named drinks with their rating split. A drink
// you have often but tend to rate down is flagged as an easy one to cut.
function renderEnjoyment(data, from, today) {
  const items = new Map();
  let rated = 0, named = 0;
  forEachDayInRange(from, today, (d) => {
    for (const x of (data.days[d] || { drinks: [] }).drinks) {
      for (const e of x.entries || []) {
        const brand = (e.brand || "").trim(), drink = (e.drink || "").trim();
        if (!brand && !drink) continue;
        named++;
        if (e.rating) rated++;
        const key = `${x.type}|${brand.toLocaleLowerCase()}|${drink.toLocaleLowerCase()}`;
        let item = items.get(key);
        if (!item) items.set(key, item = { type: drinkTypeById(x.type), name: [brand, drink].filter(Boolean).join(" "), count: 0, up: 0, down: 0 });
        item.count++;
        if (e.rating === "up") item.up++;
        else if (e.rating === "down") item.down++;
      }
    }
  });
  const list = [...items.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 8);

  $("enjoy-list").innerHTML = list.map((item) => {
    const unrated = item.count - item.up - item.down;
    const w = (n) => ((n / item.count) * 100).toFixed(1);
    return `
      <div class="enjoy-row">
        <div class="enjoy-head">
          <span class="split-swatch" style="--category-color:${item.type ? item.type.color : "var(--accent)"}"></span>
          <span class="enjoy-name">${escapeHtml(item.name)}</span>
          <span class="brand-stat-right">${ratingTally(item)}<strong>${item.count}</strong></span>
        </div>
        <div class="enjoy-bar" title="${item.up} up · ${item.down} down · ${unrated} unrated">
          <span class="is-up" style="width:${w(item.up)}%"></span><span class="is-down" style="width:${w(item.down)}%"></span><span class="is-unrated" style="width:${w(unrated)}%"></span>
        </div>
      </div>`;
  }).join("") + (list.length ? `<div class="view-legend enjoy-legend">
      <span class="view-legend-item"><span class="split-swatch" style="--category-color:var(--accent)"></span>Liked</span>
      <span class="view-legend-item"><span class="split-swatch" style="--category-color:var(--warn)"></span>Not liked</span>
      <span class="view-legend-item"><span class="split-swatch" style="--category-color:var(--divider)"></span>Not rated</span>
    </div>` : "");

  let text;
  if (!named) text = "Name your drinks when logging to see what you enjoy.";
  else {
    const cut = list.filter((i) => i.count >= 2 && i.down > i.up).sort((a, b) => b.count - a.count)[0];
    const fav = list.filter((i) => i.up > 0).sort((a, b) => b.up - a.up || b.count - a.count)[0];
    text = cut ? `You often have ${cut.name} but rate it down — an easy one to cut.`
      : fav ? `Your favourite: ${fav.name} (${fav.up} thumbs up).`
      : "None of these are rated yet.";
    text += ` ${rated} of ${named} named drinks rated.`;
  }
  $("enjoy-takeaway").textContent = text;
}

function renderDrinkViews(data, periodFrom, today) {
  // Charts start where tracking did, so a long period doesn't open with a
  // run of empty pre-app weeks or months.
  const start = trackingStart(data);
  const from = compareDateStr(start, periodFrom) > 0 && compareDateStr(start, today) <= 0 ? start : periodFrom;
  renderWeekRhythm(data, from, today);
  renderHeavyDays(data, from, today);
  renderMixOverTime(data, from, today);
  renderEnjoyment(data, from, today);
}

// Shows the current view, updates title/dots. `direction` (+1/-1) picks
// which side the new view slides in from; 0 means no animation.
function showDrinkView(index, direction = 0) {
  state.drinksView = (index + DRINK_VIEWS.length) % DRINK_VIEWS.length;
  const views = document.querySelectorAll(".drinks-view");
  views.forEach((v, i) => {
    const active = i === state.drinksView;
    v.hidden = !active;
    v.classList.remove("slide-from-left", "slide-from-right");
    if (active && direction) {
      void v.offsetWidth; // restart the animation
      v.classList.add(direction > 0 ? "slide-from-right" : "slide-from-left");
    }
  });
  const active = views[state.drinksView];
  $("drinks-view-title").textContent = active.dataset.title;
  $("drinks-view-range").textContent = state.drinksView === 0 ? "" : $("drinks-period-label").textContent;
  $("drinks-view-dots").querySelectorAll("button").forEach((b, i) => {
    b.classList.toggle("is-active", i === state.drinksView);
    b.setAttribute("aria-selected", String(i === state.drinksView));
  });
}

(function setupDrinkViews() {
  const dots = $("drinks-view-dots");
  document.querySelectorAll(".drinks-view").forEach((v, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "drinks-view-dot";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-label", v.dataset.title);
    b.addEventListener("click", () => showDrinkView(i, Math.sign(i - state.drinksView)));
    dots.appendChild(b);
  });

  // Same horizontal-intent detection as the calendar swipe, so vertical
  // scrolling through a view is never hijacked.
  const area = $("drinks-views");
  let startX = 0, startY = 0, tracking = false, decided = false, horizontal = false;
  area.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    tracking = true; decided = false; horizontal = false;
  }, { passive: true });
  area.addEventListener("touchmove", (e) => {
    if (!tracking) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!decided && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      decided = true;
      horizontal = Math.abs(dx) > Math.abs(dy);
    }
    if (horizontal) e.preventDefault();
  }, { passive: false });
  area.addEventListener("touchend", (e) => {
    if (!tracking) return;
    tracking = false;
    if (!horizontal) return;
    const dx = e.changedTouches[0].clientX - startX;
    if (dx <= -40) showDrinkView(state.drinksView + 1, 1);
    else if (dx >= 40) showDrinkView(state.drinksView - 1, -1);
  });
})();

$("btn-open-drinks").addEventListener("click", () => showScreen("screen-drinks"));
$("btn-drinks-back").addEventListener("click", () => showScreen("screen-home"));
// ------------------- earlier-period comparisons -------------------
// Under each chart view (not for "All time"): the same measure for the
// current window and up to three equal windows before it, newest first,
// skipping windows from before tracking began.

const COMPARE_WINDOWS = 4;

function comparisonWindows(data, today, days) {
  if (!days) return [];
  const start = trackingStart(data);
  const out = [];
  for (let k = 0; k < COMPARE_WINDOWS; k++) {
    const to = addDays(today, -k * days);
    const from = addDays(to, -(days - 1));
    if (compareDateStr(to, start) < 0) break;
    out.push({
      from: compareDateStr(from, start) < 0 ? start : from,
      to,
      // Full ranges fit for 7-day rows; longer windows use the compact
      // label so rows don't truncate.
      label: days <= 7 ? windowLabel(from, to, days) : windowShortLabel(from, to, days),
      short: windowShortLabel(from, to, days),
      current: k === 0,
    });
  }
  return out.length >= 2 ? out : [];
}

function windowLabel(from, to, days) {
  const f = dateFromStr(from), t = dateFromStr(to);
  const mon = (d) => MONTH_SHORT[d.getMonth()];
  if (days >= 365) return `${mon(f)} ’${String(f.getFullYear()).slice(2)}–${mon(t)} ’${String(t.getFullYear()).slice(2)}`;
  if (days >= 90) return `${mon(f)}–${mon(t)}`;
  return f.getMonth() === t.getMonth() ? `${mon(f)} ${f.getDate()}–${t.getDate()}` : `${mon(f)} ${f.getDate()}–${mon(t)} ${t.getDate()}`;
}

function windowShortLabel(from, to, days) {
  const f = dateFromStr(from), t = dateFromStr(to);
  if (days >= 365) return `${MONTH_SHORT[f.getMonth()]} ’${String(f.getFullYear()).slice(2)}`;
  if (days >= 90) return `${MONTH_SHORT[f.getMonth()]}–${MONTH_SHORT[t.getMonth()]}`;
  return `${MONTH_SHORT[f.getMonth()]} ${f.getDate()}`;
}

function compareHeader(days) {
  const unit = days === 7 ? "7-day" : days === 30 ? "30-day" : days === 90 ? "3-month" : "1-year";
  const byStart = days === 30 || days === 365 ? ", labelled by start date" : "";
  return `<p class="compare-title">Earlier periods</p><p class="compare-sub">Same view for each ${unit} stretch, newest first${byStart}.</p>`;
}

function showCompare(el, html) {
  el.classList.toggle("hidden", !html);
  el.innerHTML = html || "";
}

// Warm tint that deepens with more drinks; a soft sage for a dry 0.
function drinkCellStyle(value, max) {
  if (value === null) return "";
  if (value === 0) return "background:var(--dry-tile-bg);color:var(--accent)";
  const pct = Math.round(12 + 48 * Math.min(1, value / max));
  return `background:color-mix(in srgb, var(--clay-text) ${pct}%, white);color:${pct > 40 ? "var(--surface-white)" : "var(--ink)"}`;
}

function renderRhythmCompare(data, today, days) {
  const windows = comparisonWindows(data, today, days);
  if (!windows.length) return showCompare($("rhythm-compare"), "");
  const rows = windows.map((w) => {
    const r = computeWeekRhythm(data, w.from, w.to);
    const logged = r.reduce((n, x) => n + x.logged, 0);
    const total = r.reduce((n, x) => n + x.total, 0);
    return { w, cells: r.map((x) => (x.logged ? x.total / x.logged : null)), avg: logged ? total / logged : null };
  });
  const max = Math.max(0.1, ...rows.flatMap((r) => r.cells.filter((v) => v !== null)));
  const fmt = (v) => (v === null ? "–" : days === 7 ? String(Math.round(v)) : v.toFixed(1));
  showCompare($("rhythm-compare"), `${compareHeader(days)}
    <div class="cmp-grid" style="grid-template-columns: 4.9rem repeat(7, 1fr) 2.2rem">
      <span></span>${WEEKDAY_SHORT.map((d) => `<span class="cmp-head">${d}</span>`).join("")}<span class="cmp-head">Avg</span>
      ${rows.map((r) => `
        <span class="cmp-label${r.w.current ? " is-current" : ""}">${r.w.label}</span>
        ${r.cells.map((v) => `<span class="cmp-cell" style="${drinkCellStyle(v, max)}">${fmt(v)}</span>`).join("")}
        <span class="cmp-avg">${r.avg === null ? "–" : r.avg.toFixed(1)}</span>`).join("")}
    </div>`);
}

function renderHeavyCompare(data, today, days) {
  const windows = comparisonWindows(data, today, days);
  if (!windows.length) return showCompare($("heavy-compare"), "");
  const colors = ["#D5E0D2", ...HEAVY_BUCKETS.map((b) => b.color)];
  const rows = windows.map((w) => {
    const counts = [0, 0, 0, 0, 0]; // dry, 1, 2, 3, 4+
    forEachDayInRange(w.from, w.to, (d) => {
      const entry = data.days[d];
      if (!entry) return;
      const t = dayTotal(entry);
      counts[t === 0 ? 0 : Math.min(4, t)]++;
    });
    const logged = counts.reduce((a, b) => a + b, 0);
    const drinking = logged - counts[0];
    const heavyPct = drinking ? Math.round(((counts[3] + counts[4]) / drinking) * 100) : null;
    const bar = logged
      ? counts.map((c, i) => (c ? `<span style="width:${((c / logged) * 100).toFixed(1)}%;background:${colors[i]}"></span>` : "")).join("")
      : "";
    return `<div class="cmp-row">
      <span class="cmp-label${w.current ? " is-current" : ""}">${w.label}</span>
      <span class="cmp-bar">${bar}</span>
      <span class="cmp-value">${heavyPct === null ? "–" : `${heavyPct}%`}<small>3+</small></span>
    </div>`;
  }).join("");
  const legend = ["Dry", "1", "2", "3", "4+"].map((l, i) =>
    `<span class="view-legend-item"><span class="split-swatch" style="--category-color:${colors[i]}"></span>${l}</span>`).join("");
  showCompare($("heavy-compare"), `${compareHeader(days)}${rows}<div class="view-legend">${legend}</div>`);
}

function renderMixCompare(data, today, days) {
  const windows = comparisonWindows(data, today, days);
  if (!windows.length) return showCompare($("mix-compare"), "");
  const rows = windows.map((w) => {
    const byType = {};
    let total = 0;
    forEachDayInRange(w.from, w.to, (d) => {
      for (const x of (data.days[d] || { drinks: [] }).drinks) {
        byType[x.type] = (byType[x.type] || 0) + x.count;
        total += x.count;
      }
    });
    const bar = total
      ? DRINK_TYPES.filter((t) => byType[t.id]).map((t) =>
        `<span style="width:${((byType[t.id] / total) * 100).toFixed(1)}%;background:${t.color}" title="${escapeHtml(t.label)}: ${byType[t.id]}"></span>`).join("")
      : "";
    return `<div class="cmp-row">
      <span class="cmp-label${w.current ? " is-current" : ""}">${w.label}</span>
      <span class="cmp-bar">${bar}</span>
      <span class="cmp-value">${total}<small>drinks</small></span>
    </div>`;
  }).join("");
  showCompare($("mix-compare"), `${compareHeader(days)}${rows}`);
}

function renderEnjoymentCompare(data, today, days) {
  const windows = comparisonWindows(data, today, days);
  if (!windows.length) return showCompare($("enjoyment-compare"), "");
  // Counts per named drink per window; columns run oldest → newest.
  const cols = windows.slice().reverse();
  const items = new Map();
  cols.forEach((w, ci) => {
    forEachDayInRange(w.from, w.to, (d) => {
      for (const x of (data.days[d] || { drinks: [] }).drinks) {
        for (const e of x.entries || []) {
          const brand = (e.brand || "").trim(), drink = (e.drink || "").trim();
          if (!brand && !drink) continue;
          const key = `${x.type}|${brand.toLocaleLowerCase()}|${drink.toLocaleLowerCase()}`;
          let item = items.get(key);
          if (!item) items.set(key, item = { type: drinkTypeById(x.type), name: [brand, drink].filter(Boolean).join(" "), counts: cols.map(() => 0) });
          item.counts[ci]++;
        }
      }
    });
  });
  const last = cols.length - 1;
  const top = [...items.values()]
    .sort((a, b) => b.counts[last] - a.counts[last] || b.counts.reduce((x, y) => x + y) - a.counts.reduce((x, y) => x + y))
    .slice(0, 5);
  if (!top.length) return showCompare($("enjoyment-compare"), "");
  const max = Math.max(1, ...top.flatMap((i) => i.counts));
  showCompare($("enjoyment-compare"), `<p class="compare-title">Earlier periods</p><p class="compare-sub">How often you had your top drinks, oldest to newest.</p>
    <div class="cmp-grid" style="grid-template-columns: minmax(0, 1fr) repeat(${cols.length}, 3rem)">
      <span></span>${cols.map((w) => `<span class="cmp-head${w.current ? " is-current" : ""}">${w.short}</span>`).join("")}
      ${top.map((i) => `
        <span class="cmp-name"><span class="split-swatch" style="--category-color:${i.type ? i.type.color : "var(--accent)"}"></span><span>${escapeHtml(i.name)}</span></span>
        ${i.counts.map((c) => `<span class="cmp-cell" style="${c ? drinkCellStyle(c, max) : ""}">${c || "–"}</span>`).join("")}`).join("")}
    </div>`);
}

function renderDrinkCompares(data, today, days) {
  renderRhythmCompare(data, today, days);
  renderHeavyCompare(data, today, days);
  renderMixCompare(data, today, days);
  renderEnjoymentCompare(data, today, days);
}

// ---- period dropdown ----
const PERIOD_TRIGGER_LABELS = { all: "All time", week: "7 days", month: "30 days", quarter: "3 months", year: "1 year" };

function setPeriodMenuOpen(open) {
  $("period-menu").classList.toggle("hidden", !open);
  $("btn-period").setAttribute("aria-expanded", String(open));
  $("btn-period").classList.toggle("is-open", open);
}

$("btn-period").addEventListener("click", (e) => {
  e.stopPropagation();
  setPeriodMenuOpen($("period-menu").classList.contains("hidden"));
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".period-picker")) setPeriodMenuOpen(false);
});

document.querySelectorAll(".period-option").forEach((button) => {
  button.addEventListener("click", () => {
    state.statsPeriod = button.dataset.period;
    setPeriodMenuOpen(false);
    renderDrinkInsights();
  });
});

// ------------------- settings -------------------

function renderSettings() {
  const data = getData();
  const type = GOAL_TYPES[data.settings.goalType];
  document.querySelectorAll(".goal-type-option").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.goalType === data.settings.goalType);
  });
  $("settings-goal-label").textContent = type.label;
  $("settings-goal-value").textContent = String(data.settings[type.field]);
  $("settings-share-url").checked = data.settings.shareIncludeUrl;
  $("confirm-delete-all").classList.add("hidden");
  state.deleteAllArmed = false;
}

$("btn-open-settings").addEventListener("click", () => showScreen("screen-settings"));
$("btn-settings-back").addEventListener("click", () => showScreen("screen-home"));

document.querySelectorAll(".goal-type-option").forEach((btn) => {
  btn.addEventListener("click", () => {
    const data = getData();
    data.settings.goalType = btn.dataset.goalType;
    setData(data);
    renderSettings();
  });
});

function adjustGoalValue(delta) {
  const data = getData();
  const type = GOAL_TYPES[data.settings.goalType];
  const next = Math.min(type.max, Math.max(type.min, data.settings[type.field] + delta));
  data.settings[type.field] = next;
  setData(data);
  $("settings-goal-value").textContent = String(next);
}
$("btn-goal-dec").addEventListener("click", () => adjustGoalValue(-1));
$("btn-goal-inc").addEventListener("click", () => adjustGoalValue(1));

$("settings-share-url").addEventListener("change", (e) => {
  const data = getData();
  data.settings.shareIncludeUrl = e.target.checked;
  setData(data);
});

$("btn-show-about").addEventListener("click", () => showScreen("screen-welcome"));

// ---- backup / restore / email ----

function buildBackupFile() {
  const data = getData();
  const json = JSON.stringify(data);
  const filename = `one-less-backup-${todayStr()}.json`;
  return { json, filename };
}

function downloadBackup(json, filename) {
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

$("btn-backup").addEventListener("click", () => {
  const { json, filename } = buildBackupFile();
  downloadBackup(json, filename);
  toast("Backup downloaded");
});

$("btn-restore").addEventListener("click", () => $("input-restore-file").click());

$("input-restore-file").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = ""; // allow re-selecting the same file later
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try {
      parsed = migrateData(JSON.parse(reader.result));
    } catch (err) {
      toast("That file isn't valid JSON — nothing was changed.", 4000);
      return;
    }
    if (!isValidDataShape(parsed)) {
      toast("That file doesn't look like a One Less backup — nothing was changed.", 4000);
      return;
    }
    const ok = confirm("Restore this backup? It will replace everything currently on this device.");
    if (!ok) return;
    setData(parsed);
    location.reload();
  };
  reader.onerror = () => toast("Couldn't read that file — nothing was changed.", 4000);
  reader.readAsText(file);
});

// "Email" is a human-readable export, distinct from "Back up": a day-by-day
// plain-text listing in the email body, not the JSON file. Sorted oldest to
// newest so it reads like a log.
function formatDayLine(dateStr, entry) {
  const weekday = dateFromStr(dateStr).toLocaleDateString(undefined, { weekday: "short" });
  if (entry.drinks.length === 0) return `${dateStr} (${weekday}): Alcohol-free`;
  const parts = DRINK_TYPES
    .map((type) => {
      const d = entry.drinks.find((x) => x.type === type.id);
      if (!d) return null;
      const names = [...new Set((d.entries || []).map((e) => [e.brand, e.drink].map((part) => part.trim()).filter(Boolean).join(" ")).filter(Boolean))];
      return `${type.label} x${d.count}${names.length ? ` (${names.join(", ")})` : ""}`;
    })
    .filter(Boolean);
  const total = dayTotal(entry);
  return `${dateStr} (${weekday}): ${parts.join(", ")} — ${total} drink${total === 1 ? "" : "s"} total`;
}

// mailto: URLs have no formal length limit, but older mail clients and OSes
// start failing well before a year of daily entries would produce. If the
// listing is too long, keep the most RECENT days (drop from the oldest end)
// and say so, rather than silently truncating or failing to open Mail.
const EMAIL_BODY_CHAR_BUDGET = 4000;

function buildDataListingEmail() {
  const data = getData();
  const dates = Object.keys(data.days).sort(compareDateStr);
  const lines = dates.map((d) => formatDayLine(d, data.days[d]));

  let included = lines;
  let omitted = 0;
  while (included.join("\n").length > EMAIL_BODY_CHAR_BUDGET && included.length > 1) {
    included = included.slice(1);
    omitted++;
  }

  const bodyLines = [`One Less — logged data (${lines.length} day${lines.length === 1 ? "" : "s"} total)`];
  if (omitted > 0) {
    bodyLines.push(`Showing the most recent ${included.length} of ${lines.length} — the earliest ${omitted} were left out to keep this email a reasonable size. Settings → Back up gives you the complete file.`);
  }
  bodyLines.push("", ...included);

  return { subject: "One Less - My data", body: bodyLines.join("\n") };
}

$("btn-email-backup").addEventListener("click", () => {
  const { subject, body } = buildDataListingEmail();
  window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
});

// ---- delete all data (two-step confirm) ----

$("btn-delete-all").addEventListener("click", () => {
  $("confirm-delete-all").classList.remove("hidden");
});
$("btn-delete-all-cancel").addEventListener("click", () => {
  $("confirm-delete-all").classList.add("hidden");
});
$("btn-delete-all-confirm").addEventListener("click", () => {
  localStorage.removeItem(LS_DATA_KEY);
  location.reload();
});

// ------------------- share -------------------
// Rotating template pools, mixed and rotating, never repeating the previous
// message. A day with drinks logged, or no active streak, always gets the
// plain pool — never a punchline on a bad day.

const SHARE_MESSAGES_WARM = [
  (ctx) => `${ctx.dayText}. ${ctx.streak > 0 ? `On a ${ctx.streakText}.` : "Starting fresh today."} ${ctx.dryMonthText}.`,
  (ctx) => `Checking in — ${ctx.dayText.toLowerCase()}, ${ctx.dryMonthText.toLowerCase()} so far this month.`,
  (ctx) => `${ctx.streak > 0 ? `${ctx.streakText}.` : "No streak going right now, and that's okay."} ${ctx.dryMonthText}.`,
  (ctx) => `Just logging today: ${ctx.dayText.toLowerCase()}. ${ctx.dryMonthText}.`,
  (ctx) => `${ctx.dayText}. ${ctx.dryMonthText} — one day at a time.`,
  (ctx) => `Sharing where I'm at: ${ctx.dayText.toLowerCase()}, ${ctx.streak > 0 ? ctx.streakText : "rebuilding my streak"}.`,
  (ctx) => `${ctx.streak > 0 ? `${ctx.streakText} and counting.` : "Back at it today."} ${ctx.dryMonthText}.`,
  (ctx) => `Today: ${ctx.dayText.toLowerCase()}. This month: ${ctx.dryMonthText.toLowerCase()}.`,
  (ctx) => `${ctx.dayText}. Thanks for checking in on me — ${ctx.dryMonthText.toLowerCase()}.`,
  (ctx) => `Wanted to share: ${ctx.dayText.toLowerCase()}, ${ctx.streak > 0 ? ctx.streakText : "starting a new stretch"}.`,
  (ctx) => `${ctx.dryMonthText} so far. ${ctx.streak > 0 ? `Currently on a ${ctx.streakText}.` : "Today's a reset, and that's fine."}`,
  (ctx) => `Small update: ${ctx.dayText.toLowerCase()}. ${ctx.dryMonthText}.`,
  (ctx) => `${ctx.dayText}. ${ctx.streak > 0 ? ctx.streakText : "Not tracking a streak right now"} — appreciate you.`,
  (ctx) => `Keeping this simple: ${ctx.dayText.toLowerCase()}, ${ctx.dryMonthText.toLowerCase()}.`,
];

const SHARE_MESSAGES_HUMOR = [
  (ctx) => `${ctx.streakText} and I've become insufferable about herbal tea. Ask me how many kinds I own now.`,
  (ctx) => `${ctx.streakText}. My sleep tracker thinks I've been replaced by a new, better person.`,
  (ctx) => `${ctx.streakText} in, and my bank account has started sending me thank-you notes.`,
  (ctx) => `${ctx.streakText}. I now have opinions about sparkling water brands. This is who I am now.`,
  (ctx) => `${ctx.streakText}, and I woke up before my alarm today. Genuinely unsettling. Recommend it though.`,
  (ctx) => `${ctx.streakText}. I've started describing chamomile as "bright." Send help, or don't, I'm fine.`,
  (ctx) => `${ctx.streakText} deep and my skin looks better than my personality does, which is saying something.`,
  (ctx) => `${ctx.streakText}. I could recite the ingredients on a kombucha label from memory at this point.`,
  (ctx) => `${ctx.streakText}, and I've discovered mornings exist and can be pleasant. Wild concept.`,
  (ctx) => `${ctx.streakText}. My mocktail order has gotten so specific the bartender just nods now.`,
  (ctx) => `${ctx.streakText} and counting — I've saved enough on drinks to be smug about it, so here I am.`,
  (ctx) => `${ctx.streakText}. I've become the friend who suggests "getting coffee instead." Sorry, not sorry.`,
  (ctx) => `${ctx.streakText}, and I have never been more well-rested or more insufferable about it.`,
  (ctx) => `${ctx.streakText}. ${ctx.dryMonthText} — my liver sent a card, it just says "finally."`,
];

function buildShareContext(data, today) {
  const entry = data.days[today];
  const todayHasDrinks = !!entry && entry.drinks.length > 0;
  const todayCount = entry ? dayTotal(entry) : 0;
  const streak = computeDryStreak(data, today);
  const dryMonth = computeDryDaysThisMonth(data, today);
  return {
    todayHasDrinks,
    streak,
    dayText: todayHasDrinks ? `${todayCount} drink${todayCount === 1 ? "" : "s"} today` : "Drink-free today",
    streakText: `${streak}-day dry streak`,
    dryMonthText: `${dryMonth} dry day${dryMonth === 1 ? "" : "s"} this month`,
  };
}

function pickShareMessage(ctx) {
  const forcePlain = ctx.todayHasDrinks || ctx.streak === 0;
  const pool = forcePlain ? SHARE_MESSAGES_WARM : (Math.random() < 0.5 ? SHARE_MESSAGES_WARM : SHARE_MESSAGES_HUMOR);
  let template, guard = 0;
  do {
    template = pool[Math.floor(Math.random() * pool.length)];
  } while (template === state.lastShareMessage && pool.length > 1 && ++guard < 10);
  state.lastShareMessage = template;
  return template(ctx);
}

async function shareProgress() {
  const data = getData();
  await shareMessage(data, pickShareMessage(buildShareContext(data, todayStr())));
}

function buildDrinkStatsMessage(stats, periodLabel) {
  const range = `${periodLabel} (${shortRangeDate(stats.from)}–${shortRangeDate(stats.today)})`;
  if (stats.total === 0) return `${range}: no drinks logged.`;
  const mix = [...stats.list]
    .filter((category) => category.total > 0)
    .sort((a, b) => b.total - a.total)
    .map((category) => `${category.type.label} ${Math.round((category.total / stats.total) * 100)}%`)
    .join(", ");
  const top = stats.list
    .flatMap((category) => [...category.drinkNames.values()])
    .sort((a, b) => b.count - a.count)[0];
  const lines = [`${range}: ${stats.total} drink${s(stats.total)}.`, `Mix: ${mix}.`];
  if (top) lines.push(`Most logged: ${top.name} (${top.count}).`);
  return lines.join("\n");
}

async function shareDrinkStats() {
  const data = getData();
  const period = STATS_PERIODS[state.statsPeriod];
  const stats = computeDrinkInsights(data, todayStr(), period.days);
  await shareMessage(data, buildDrinkStatsMessage(stats, period.label));
}

async function shareMessage(data, message) {
  const shareData = { text: message };
  if (data.settings.shareIncludeUrl) shareData.url = APP_SHARE_URL;

  if (navigator.share) {
    try {
      await navigator.share(shareData);
    } catch (e) {
      // user cancelled the share sheet — not an error
    }
    return;
  }
  const clipboardText = data.settings.shareIncludeUrl ? `${message} ${APP_SHARE_URL}` : message;
  try {
    await navigator.clipboard.writeText(clipboardText);
    toast("Copied to clipboard");
  } catch (e) {
    toast("Couldn't share automatically — copy your message manually.", 4000);
  }
}

$("btn-share").addEventListener("click", shareProgress);
$("btn-share-drinks").addEventListener("click", shareDrinkStats);

// ------------------- init -------------------

function init() {
  const data = getData();
  const today = todayStr();
  state.viewYear = yearOf(today);
  state.viewMonth = monthOf(today);

  if (data.onboarded) {
    showScreen("screen-home");
  } else {
    showScreen("screen-welcome");
  }

  if ("serviceWorker" in navigator) {
    // An installed home-screen app is usually resumed rather than relaunched,
    // so also check for a new version whenever it comes back to the
    // foreground, and reload once the new worker takes over so the update
    // shows without a second launch. Every edit is already saved to
    // localStorage, so the reload loses nothing. Skipped on first install
    // (no previous controller), where there's nothing stale to replace.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    }).catch(() => { /* ignore */ });
  }
}

init();
