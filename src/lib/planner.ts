// src/lib/planner.ts

/* ===================== TYPES ===================== */
export type Task = {
  id: string;
  text: string;
  done: boolean;
  minutes?: number;
  lockedByUser?: boolean;
};

export type DayPlan = {
  dateISO: string; // YYYY-MM-DD
  tasks: Task[];
};

/* ===================== CONSTANTS ===================== */
export const DEFAULT_MINUTES_PER_STUDY_DAY = 60;
export const DEFAULT_REST_DAYS_PER_WEEK: 0 | 1 | 2 | 3 = 1;

/* ===================== DATE UTILS (LOCAL SAFE) ===================== */
function pad2(n: number) {
  return String(n).padStart(2, "0");
}

export function toISODateLocal(d: Date) {
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  return `${y}-${m}-${day}`;
}

export function fromISODateLocal(iso: string) {
  const [y, m, d] = iso.split("-").map((x) => Number(x));
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}

export function addDaysLocal(iso: string, days: number) {
  const d = fromISODateLocal(iso);
  d.setDate(d.getDate() + days);
  return toISODateLocal(d);
}

export function startOfWeekMonday(iso: string) {
  const d = fromISODateLocal(iso);
  const day = d.getDay(); // 0=Sun..6=Sat
  const diffToMonday = (day + 6) % 7;
  d.setDate(d.getDate() - diffToMonday);
  return toISODateLocal(d);
}

export function isISOInRange(iso: string, startISO: string, endISO: string) {
  const x = fromISODateLocal(iso).getTime();
  const a = fromISODateLocal(startISO).getTime();
  const b = fromISODateLocal(endISO).getTime();
  return x >= a && x <= b;
}

export function clampExamDate(todayISO: string, examISO: string) {
  if (!examISO) return todayISO;
  const a = fromISODateLocal(todayISO).getTime();
  const b = fromISODateLocal(examISO).getTime();
  return b < a ? todayISO : examISO;
}

export function diffDaysInclusive(startISO: string, endISO: string) {
  const a = fromISODateLocal(startISO).getTime();
  const b = fromISODateLocal(endISO).getTime();
  const one = 24 * 60 * 60 * 1000;
  return Math.floor((b - a) / one) + 1;
}

export function isBeforeISO(aISO: string, bISO: string) {
  return fromISODateLocal(aISO).getTime() < fromISODateLocal(bISO).getTime();
}

export function getWeekday(iso: string) {
  return fromISODateLocal(iso).getDay();
}

export function formatSwedishDayShort(iso: string) {
  const d = fromISODateLocal(iso);
  const weekday = new Intl.DateTimeFormat("sv-SE", { weekday: "short" }).format(d);
  const day = new Intl.DateTimeFormat("sv-SE", { day: "2-digit" }).format(d);
  return `${weekday} ${day}`;
}

export function weekLabel(weekStartISO: string) {
  const start = fromISODateLocal(weekStartISO);
  const endISO = addDaysLocal(weekStartISO, 6);
  const end = fromISODateLocal(endISO);

  const tmp = new Date(start.getTime());
  tmp.setHours(0, 0, 0, 0);
  tmp.setDate(tmp.getDate() + 3 - ((tmp.getDay() + 6) % 7));
  const week1 = new Date(tmp.getFullYear(), 0, 4);
  const weekNo =
    1 +
    Math.round(
      ((tmp.getTime() - week1.getTime()) / (24 * 60 * 60 * 1000) - 3 + ((week1.getDay() + 6) % 7)) / 7
    );

  const startStr = new Intl.DateTimeFormat("sv-SE", { day: "2-digit", month: "short" }).format(start);
  const endStr = new Intl.DateTimeFormat("sv-SE", { day: "2-digit", month: "short" }).format(end);
  return `v.${weekNo} • ${startStr} – ${endStr}`;
}

/* ===================== ID ===================== */
export function uid() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/* ===================== REST DAYS ===================== */
export function isRestDay(iso: string, restDaysPerWeek: 0 | 1 | 2 | 3) {
  const wd = getWeekday(iso); // 0=Sun..6=Sat
  if (restDaysPerWeek === 0) return false;
  if (restDaysPerWeek === 1) return wd === 0;
  if (restDaysPerWeek === 2) return wd === 0 || wd === 6;
  return wd === 0 || wd === 6 || wd === 3;
}

/**
 * Sista studiedagen = sista dag före provet som inte är vilodag.
 */
export function getLastStudyISO(plan: DayPlan[], restDaysPerWeek: 0 | 1 | 2 | 3, examISO: string): string | null {
  const examIdx = plan.findIndex((d) => d.dateISO === examISO);
  const maxIdx = examIdx === -1 ? plan.length - 1 : examIdx - 1;

  for (let i = Math.min(maxIdx, plan.length - 1); i >= 0; i--) {
    const iso = plan[i].dateISO;
    if (!isRestDay(iso, restDaysPerWeek)) return iso;
  }
  return null;
}

/* ===================== GOALS + MINUTES ===================== */
export function parseGoals(text: string) {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => s.replace(/^[-•]\s*/, "")); // snäll: tar bort bullet
}

export function estimateMinutes(text: string): number {
  const s = text.trim();
  if (s.startsWith("Plugga:")) return 25;
  if (s.startsWith("Repetera:")) return 15;
  if (s.startsWith("Mini-quiz:")) return 10;
  if (s.startsWith("Sammanfattning:")) return 20;
  if (s.startsWith("Snabbtest:")) return 15;
  if (s.startsWith("Svagheter:")) return 15;
  if (s.startsWith("OBS:")) return 0;
  return 15;
}

export function withMinutes(task: Task): Task {
  return { ...task, minutes: typeof task.minutes === "number" ? task.minutes : estimateMinutes(task.text) };
}

export function computeMinutesForTasks(tasks: Task[]) {
  const norm = tasks.map(withMinutes);
  const total = norm.reduce((sum, t) => sum + (t.minutes || 0), 0);
  const done = norm.reduce((sum, t) => sum + (t.done ? (t.minutes || 0) : 0), 0);
  return { total, done, remaining: total - done };
}

export function computeMinutesForPlan(plan: DayPlan[]) {
  let total = 0;
  let done = 0;
  for (const d of plan) {
    for (const t of d.tasks) {
      const minutes = withMinutes(t).minutes || 0;
      total += minutes;
      if (t.done) done += minutes;
    }
  }
  return { total, done, remaining: total - done };
}

/* ===================== PLAN / NORMALIZER ===================== */
function taskKind(text: string): "focus" | "rep" | "extra" | "protected" {
  const s = text.trim();
  if (s.startsWith("Plugga:")) return "focus";
  if (s.startsWith("Repetera:")) return "rep";
  if (s.startsWith("Sammanfattning") || s.startsWith("Snabbtest") || s.startsWith("Svagheter:") || s.startsWith("OBS:"))
    return "protected";
  return "extra";
}

function dayTotalMinutes(day: DayPlan) {
  return day.tasks.reduce((sum, t) => sum + (withMinutes(t).minutes || 0), 0);
}

function removeObsNotes(plan: DayPlan[]) {
  return plan.map((d) => ({
    ...d,
    tasks: d.tasks.filter((t) => !t.text.trim().startsWith("OBS:")).map(withMinutes),
  }));
}

export function normalizePlan(opts: {
  plan: DayPlan[];
  examISO: string;
  restDaysPerWeek: 0 | 1 | 2 | 3;
}): DayPlan[] {
  const { examISO, restDaysPerWeek } = opts;
  let p = opts.plan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));

  // vilodagar tomma
  p = p.map((d) => (isRestDay(d.dateISO, restDaysPerWeek) ? { ...d, tasks: [] } : d));

  // provdagen tom
  const examDay = p.find((d) => d.dateISO === examISO);
  if (examDay) examDay.tasks = [];

  // max 1 mini-quiz per dag
  for (const d of p) {
    let seenQuiz = false;
    d.tasks = d.tasks.filter((t) => {
      if (!t.text.trim().startsWith("Mini-quiz:")) return true;
      if (!seenQuiz) {
        seenQuiz = true;
        return true;
      }
      return false;
    });
  }

  // sista studiedagen lätt (låst)
  const lastStudyISO = getLastStudyISO(p, restDaysPerWeek, examISO);
  if (lastStudyISO) {
    const last = p.find((d) => d.dateISO === lastStudyISO);
    if (last) {
      last.tasks = [
        withMinutes({ id: uid(), text: "Sammanfattning: skriv ner allt (kort + tydligt)", done: false }),
        withMinutes({ id: uid(), text: "Snabbtest: gör egna frågor på hela området", done: false }),
        withMinutes({ id: uid(), text: "Svagheter: fokusera på det som inte är avbockat", done: false }),
      ];
    }
  }

  // sortering
  for (const d of p) {
    d.tasks = d.tasks
      .map(withMinutes)
      .sort((a, b) => {
        const ka = taskKind(a.text);
        const kb = taskKind(b.text);
        const order = (k: ReturnType<typeof taskKind>) => (k === "focus" ? 0 : k === "rep" ? 1 : k === "extra" ? 2 : 3);
        return order(ka) - order(kb);
      });
  }

  return p;
}

export function buildPlan(opts: {
  todayISO: string;
  examISO: string;
  goals: string[];
  capMinutesPerStudyDay: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
}): DayPlan[] {
  const { todayISO, goals, capMinutesPerStudyDay, restDaysPerWeek } = opts;
  const safeExam = clampExamDate(todayISO, opts.examISO);

  const totalDays = diffDaysInclusive(todayISO, safeExam);
  const days: DayPlan[] = Array.from({ length: totalDays }, (_, i) => ({
    dateISO: addDaysLocal(todayISO, i),
    tasks: [],
  }));

  const push = (dayIndex: number, text: string) => {
    days[dayIndex].tasks.push(withMinutes({ id: uid(), text, done: false }));
  };

  const examIdx = days.findIndex((d) => d.dateISO === safeExam);
  const lastStudyISO = getLastStudyISO(days, restDaysPerWeek, safeExam);
  const lastStudyIdx = lastStudyISO ? days.findIndex((d) => d.dateISO === lastStudyISO) : null;

  const workDayIndices: number[] = [];
  for (let i = 0; i < days.length; i++) {
    if (i === examIdx) continue;
    if (lastStudyIdx !== null && i === lastStudyIdx) continue;
    if (isRestDay(days[i].dateISO, restDaysPerWeek)) continue;
    workDayIndices.push(i);
  }

  if (goals.length === 0) {
    for (const i of workDayIndices) {
      push(i, "Plugga 20–30 min (lägg till mål för bättre plan)");
      push(i, "Mini-quiz: 5 frågor på det du pluggade");
    }
    return normalizePlan({ plan: days, examISO: safeExam, restDaysPerWeek });
  }

  // coverage först
  for (let pos = 0; pos < workDayIndices.length; pos++) {
    const dayIndex = workDayIndices[pos];
    const topic = goals[pos % goals.length];
    push(dayIndex, `Plugga: ${topic}`);

    // lägg repetition om det får plats
    const repCandidate = goals[(pos - 1 + goals.length) % goals.length];
    const repMin = estimateMinutes(`Repetera: ${repCandidate}`);
    if (dayTotalMinutes(days[dayIndex]) + repMin <= capMinutesPerStudyDay) {
      days[dayIndex].tasks.push(withMinutes({ id: uid(), text: `Repetera: ${repCandidate}`, done: false }));
    }

    // quiz varannan studiedag om plats
    if (pos % 2 === 1) {
      const qm = estimateMinutes("Mini-quiz: 5 snabba frågor (utan fusklapp)");
      if (dayTotalMinutes(days[dayIndex]) + qm <= capMinutesPerStudyDay) {
        days[dayIndex].tasks.push(
          withMinutes({ id: uid(), text: "Mini-quiz: 5 snabba frågor (utan fusklapp)", done: false, minutes: qm })
        );
      }
    }
  }

  return normalizePlan({ plan: days, examISO: safeExam, restDaysPerWeek });
}

export function enforceCapOrDrop(opts: {
  plan: DayPlan[];
  capMinutesPerStudyDay: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
}): { plan: DayPlan[]; droppedCount: number } {
  const { capMinutesPerStudyDay, restDaysPerWeek, examISO } = opts;
  const plan = removeObsNotes(opts.plan).map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));

  const lastStudyISO = getLastStudyISO(plan, restDaysPerWeek, examISO);
  const droppedKinds = (day: DayPlan) => {
    // drop rep först, sen extra (aldrig protected)
    const repIdx = day.tasks.findIndex((t) => !t.lockedByUser && taskKind(t.text) === "rep");
    if (repIdx !== -1) return repIdx;
    const extraIdx = day.tasks.findIndex((t) => !t.lockedByUser && taskKind(t.text) === "extra");
    if (extraIdx !== -1) return extraIdx;
    return -1;
  };

  let dropped = 0;

  for (const d of plan) {
    if (d.dateISO === examISO) {
      d.tasks = [];
      continue;
    }
    if (isRestDay(d.dateISO, restDaysPerWeek)) {
      d.tasks = [];
      continue;
    }
    if (lastStudyISO && d.dateISO === lastStudyISO) continue;

    let guard = 0;
    while (dayTotalMinutes(d) > capMinutesPerStudyDay && guard < 200) {
      guard++;
      const idx = droppedKinds(d);
      if (idx === -1) break;
      d.tasks.splice(idx, 1);
      dropped++;
    }
  }

  return { plan, droppedCount: dropped };
}

export function daysLeftFrom(todayISO: string, examISO: string) {
  const safe = clampExamDate(todayISO, examISO);
  const a = fromISODateLocal(todayISO).getTime();
  const b = fromISODateLocal(safe).getTime();
  const one = 24 * 60 * 60 * 1000;
  const diff = Math.ceil((b - a) / one);
  return Math.max(0, diff);
}

export function getPlanRange(plan: DayPlan[]) {
  if (plan.length === 0) return null;
  return { startISO: plan[0].dateISO, endISO: plan[plan.length - 1].dateISO };
}
