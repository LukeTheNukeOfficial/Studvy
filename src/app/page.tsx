"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";

/* ===================== TYPES ===================== */
type Task = {
  id: string;
  text: string;
  done: boolean;
  minutes?: number;
  lockedByUser?: boolean; // date lock (manual move)
};
type DayPlan = { dateISO: string; tasks: Task[] };

type Exam = {
  id: string;
  subject: string;
  examDateISO: string; // YYYY-MM-DD
  goalsText: string;
  plan: DayPlan[];
  baselinePlan?: DayPlan[]; // <-- NEW: last generated baseline (for reset)
  currentWeekStartISO: string; // Monday ISO
  minutesPerStudyDay: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  updatedAt: number;
};

type StoredStateV2 = {
  version: 2;
  activeExamId: string | null;
  exams: Exam[];
  updatedAt: number;
};

const STORAGE_KEY = "provraddaren.v2.state";

const DEFAULT_MINUTES_PER_STUDY_DAY = 60;
const DEFAULT_REST_DAYS_PER_WEEK: 0 | 1 | 2 | 3 = 1;

/* ===================== DATE UTILS (LOCAL SAFE) ===================== */
function pad2(n: number) {
  return String(n).padStart(2, "0");
}
function toISODateLocal(d: Date) {
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  return `${y}-${m}-${day}`;
}
function fromISODateLocal(iso: string) {
  const [y, m, d] = iso.split("-").map((x) => Number(x));
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}
function addDaysLocal(iso: string, days: number) {
  const d = fromISODateLocal(iso);
  d.setDate(d.getDate() + days);
  return toISODateLocal(d);
}
function startOfWeekMonday(iso: string) {
  const d = fromISODateLocal(iso);
  const day = d.getDay(); // 0=Sun..6=Sat
  const diffToMonday = (day + 6) % 7; // Mon->0 ... Sun->6
  d.setDate(d.getDate() - diffToMonday);
  return toISODateLocal(d);
}
function diffDaysInclusive(startISO: string, endISO: string) {
  const a = fromISODateLocal(startISO).getTime();
  const b = fromISODateLocal(endISO).getTime();
  const one = 24 * 60 * 60 * 1000;
  return Math.floor((b - a) / one) + 1;
}
function clampExamDate(todayISO: string, examISO: string) {
  if (!examISO) return todayISO;
  const a = fromISODateLocal(todayISO).getTime();
  const b = fromISODateLocal(examISO).getTime();
  return b < a ? todayISO : examISO;
}
function uid() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
function getWeekday(iso: string) {
  return fromISODateLocal(iso).getDay(); // 0=Sun..6=Sat
}
function isBeforeISO(aISO: string, bISO: string) {
  return fromISODateLocal(aISO).getTime() < fromISODateLocal(bISO).getTime();
}
function isISOInRange(iso: string, startISO: string, endISO: string) {
  const x = fromISODateLocal(iso).getTime();
  const a = fromISODateLocal(startISO).getTime();
  const b = fromISODateLocal(endISO).getTime();
  return x >= a && x <= b;
}

function formatDayShort(iso: string) {
  const d = fromISODateLocal(iso);
  return new Intl.DateTimeFormat("en-US", { weekday: "short", day: "2-digit" }).format(d);
}

function weekLabel(weekStartISO: string) {
  const start = fromISODateLocal(weekStartISO);
  const endISO = addDaysLocal(weekStartISO, 6);
  const end = fromISODateLocal(endISO);

  // ISO week number calc
  const tmp = new Date(start.getTime());
  tmp.setHours(0, 0, 0, 0);
  tmp.setDate(tmp.getDate() + 3 - ((tmp.getDay() + 6) % 7));
  const week1 = new Date(tmp.getFullYear(), 0, 4);
  const weekNo =
    1 +
    Math.round(
      ((tmp.getTime() - week1.getTime()) / (24 * 60 * 60 * 1000) - 3 + ((week1.getDay() + 6) % 7)) / 7
    );

  const startStr = new Intl.DateTimeFormat("en-US", { day: "2-digit", month: "short" }).format(start);
  const endStr = new Intl.DateTimeFormat("en-US", { day: "2-digit", month: "short" }).format(end);
  return `W${weekNo} • ${startStr} – ${endStr}`;
}

/* ===================== REST DAYS ===================== */
function isRestDay(iso: string, restDaysPerWeek: 0 | 1 | 2 | 3) {
  const wd = getWeekday(iso); // 0=Sun..6=Sat
  if (restDaysPerWeek === 0) return false;
  if (restDaysPerWeek === 1) return wd === 0; // Sun
  if (restDaysPerWeek === 2) return wd === 0 || wd === 6; // Sat+Sun
  return wd === 0 || wd === 6 || wd === 3; // Wed+Sat+Sun
}

/**
 * Last study day = last day before exam that is not a rest day.
 * If exam is today or no study day exists -> null.
 */
function getLastStudyISO(plan: DayPlan[], restDaysPerWeek: 0 | 1 | 2 | 3, examISO: string): string | null {
  const examIdx = plan.findIndex((d) => d.dateISO === examISO);
  const maxIdx = examIdx === -1 ? plan.length - 1 : examIdx - 1;

  for (let i = Math.min(maxIdx, plan.length - 1); i >= 0; i--) {
    const iso = plan[i].dateISO;
    if (!isRestDay(iso, restDaysPerWeek)) return iso;
  }
  return null;
}

function findLastStudyIndex(days: DayPlan[], restDaysPerWeek: 0 | 1 | 2 | 3, examISO: string) {
  const lastISO = getLastStudyISO(days, restDaysPerWeek, examISO);
  if (!lastISO) return null;
  return days.findIndex((d) => d.dateISO === lastISO);
}

/* ===================== GOALS + MINUTES ===================== */
function parseGoals(text: string) {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function estimateMinutes(text: string): number {
  const s = text.trim();
  if (s.startsWith("Study:")) return 25;
  if (s.startsWith("Review:")) return 15;
  if (s.startsWith("Mini-quiz:")) return 10;
  if (s.startsWith("Setup:")) return 10;
  if (s.startsWith("Summary:") || s === "Summary (1 page)") return 20;
  if (s.startsWith("Quick test:") || s === "Quick test (your own questions)") return 15;
  if (s.startsWith("Weak spots:")) return 15;
  if (s.startsWith("NOTE:")) return 0;
  return 15;
}
function withMinutes(task: Task): Task {
  return { ...task, minutes: typeof task.minutes === "number" ? task.minutes : estimateMinutes(task.text) };
}
function computeMinutesForTasks(tasks: Task[]) {
  const norm = tasks.map(withMinutes);
  const total = norm.reduce((sum, t) => sum + (t.minutes || 0), 0);
  const done = norm.reduce((sum, t) => sum + (t.done ? (t.minutes || 0) : 0), 0);
  return { total, done, remaining: total - done };
}
function computeMinutesForPlan(plan: DayPlan[]) {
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

/* ===================== WEAKNESS ===================== */
function extractTopic(text: string): string | null {
  if (text.startsWith("Study:")) return text.slice("Study:".length).trim();
  if (text.startsWith("Review:")) {
    const rest = text.slice("Review:".length).trim();
    return rest.split(" (")[0].trim();
  }
  return null;
}
function computeWeaknessFromExistingPlan(goals: string[], existingPlan: DayPlan[]) {
  const w = new Map<string, number>();
  for (const g of goals) w.set(g, 1);

  for (const day of existingPlan) {
    for (const t of day.tasks) {
      const topic = extractTopic(t.text);
      if (!topic) continue;
      if (!w.has(topic)) w.set(topic, 1);
      w.set(topic, (w.get(topic) || 1) + (t.done ? 0.5 : 2));
    }
  }

  const obj: Record<string, number> = {};
  for (const [k, v] of w.entries()) obj[k] = v;
  return obj;
}

/* ===================== TASK KIND + HELPERS ===================== */
function taskKind(text: string): "focus" | "rep" | "extra" | "protected" {
  const s = text.trim();
  if (s.startsWith("Study:")) return "focus";
  if (s.startsWith("Review:")) return "rep";
  if (s.startsWith("Summary:") || s.startsWith("Quick test:") || s.startsWith("Weak spots:") || s.startsWith("NOTE:"))
    return "protected";
  return "extra";
}

function dayTotalMinutes(day: DayPlan) {
  return day.tasks.reduce((sum, t) => sum + (withMinutes(t).minutes || 0), 0);
}
function dayLockedMinutes(day: DayPlan) {
  return day.tasks.reduce((sum, t) => sum + (t.lockedByUser ? (withMinutes(t).minutes || 0) : 0), 0);
}

function removeObsNotes(plan: DayPlan[]) {
  return plan.map((d) => ({
    ...d,
    tasks: d.tasks.filter((t) => !t.text.trim().startsWith("NOTE:")).map(withMinutes),
  }));
}

/* ===================== LOCKED TASKS (MANUAL MOVES) ===================== */
type LockedItem = { dateISO: string; task: Task };

function collectLockedTasks(oldPlan: DayPlan[]): LockedItem[] {
  const out: LockedItem[] = [];
  for (const day of oldPlan) {
    for (const t of day.tasks) {
      if (t.lockedByUser) out.push({ dateISO: day.dateISO, task: withMinutes(t) });
    }
  }

  const seen = new Set<string>();
  const uniq: LockedItem[] = [];
  for (const it of out) {
    const key = it.task.id;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(it);
  }
  return uniq;
}

function findNearestValidIndexBackward(opts: {
  plan: DayPlan[];
  startIndex: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
  lastStudyISO: string | null;
}): number | null {
  const { plan, restDaysPerWeek, examISO, lastStudyISO, startIndex } = opts;

  for (let i = startIndex; i >= 0; i--) {
    const iso = plan[i].dateISO;
    if (iso === examISO) continue;
    if (lastStudyISO && iso === lastStudyISO) continue;
    if (isRestDay(iso, restDaysPerWeek)) continue;
    return i;
  }
  return null;
}

function placeLockedTasksIntoPlan(opts: {
  basePlan: DayPlan[];
  locked: LockedItem[];
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
  lastStudyISO: string | null;
}): { plan: DayPlan[]; movedLocked: Array<{ fromISO: string; toISO: string; text: string }> } {
  const { restDaysPerWeek, examISO, lastStudyISO } = opts;
  const plan = opts.basePlan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));
  const movedLocked: Array<{ fromISO: string; toISO: string; text: string }> = [];

  const dateToIndex = new Map<string, number>();
  for (let i = 0; i < plan.length; i++) dateToIndex.set(plan[i].dateISO, i);

  for (const item of opts.locked) {
    const wantedIdx = dateToIndex.get(item.dateISO);
    if (wantedIdx === undefined) continue;

    const wantedISO = plan[wantedIdx].dateISO;
    const wantedInvalid =
      wantedISO === examISO ||
      (lastStudyISO ? wantedISO === lastStudyISO : false) ||
      isRestDay(wantedISO, restDaysPerWeek);

    let placeIdx = wantedIdx;

    if (wantedInvalid) {
      const nearest = findNearestValidIndexBackward({
        plan,
        startIndex: wantedIdx - 1,
        restDaysPerWeek,
        examISO,
        lastStudyISO,
      });
      if (nearest === null) continue;
      placeIdx = nearest;
      movedLocked.push({ fromISO: item.dateISO, toISO: plan[placeIdx].dateISO, text: item.task.text });
    }

    const day = plan[placeIdx];

    if (day.tasks.some((t) => t.id === item.task.id)) continue;

    const task: Task = withMinutes({
      ...item.task,
      id: item.task.id,
      done: item.task.done,
      lockedByUser: true,
    });

    const insertAt = (() => {
      const tasks = day.tasks;
      let k = 0;
      while (k < tasks.length) {
        const kind = taskKind(tasks[k].text);
        if (kind === "focus" || kind === "rep") k++;
        else break;
      }
      return k;
    })();

    day.tasks.splice(insertAt, 0, task);
  }

  return { plan, movedLocked };
}

/* ===================== PLAN NORMALIZER (HARD RULES) ===================== */
/**
 * Hard rules:
 * - exam day always empty
 * - last study day is light and protected
 * - rest days have no tasks
 * - max 1 mini-quiz per day
 */
function normalizePlan(opts: { plan: DayPlan[]; examISO: string; restDaysPerWeek: 0 | 1 | 2 | 3 }): DayPlan[] {
  const { examISO, restDaysPerWeek } = opts;
  const plan = opts.plan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));

  // 1) rest days empty
  for (const d of plan) {
    if (isRestDay(d.dateISO, restDaysPerWeek)) d.tasks = [];
  }

  // 2) exam day empty
  const examDay = plan.find((d) => d.dateISO === examISO);
  if (examDay) examDay.tasks = [];

  // 3) max 1 mini-quiz per day
  for (const d of plan) {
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

  // 4) last study day light
  const lastStudyISO = getLastStudyISO(plan, restDaysPerWeek, examISO);
  if (lastStudyISO) {
    const last = plan.find((d) => d.dateISO === lastStudyISO);
    if (last) {
      last.tasks = [
        withMinutes({ id: uid(), text: "Summary: write everything down (short + clear)", done: false }),
        withMinutes({ id: uid(), text: "Quick test: make your own questions for the whole topic", done: false }),
        withMinutes({ id: uid(), text: "Weak spots: focus on what’s still unchecked", done: false }),
      ];
    }
  }

  // 5) sort
  for (const d of plan) {
    d.tasks = d.tasks
      .map(withMinutes)
      .sort((a, b) => {
        const ka = taskKind(a.text);
        const kb = taskKind(b.text);
        const order = (k: ReturnType<typeof taskKind>) => {
          if (k === "focus") return 0;
          if (k === "rep") return 1;
          if (k === "extra") return 2;
          return 3;
        };
        return order(ka) - order(kb);
      });
  }

  return plan;
}

/* ===================== BALANCING (NEVER INTO LAST STUDY / NEVER INTO EXAM DAY) ===================== */
function findNextStudyDayIndex(days: DayPlan[], fromIndex: number, maxIndex: number, restDaysPerWeek: 0 | 1 | 2 | 3) {
  for (let j = fromIndex + 1; j <= maxIndex; j++) {
    if (!isRestDay(days[j].dateISO, restDaysPerWeek)) return j;
  }
  return null;
}

function balancePlanMinutes(opts: {
  plan: DayPlan[];
  capMinutes: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
}): DayPlan[] {
  const { capMinutes, restDaysPerWeek, examISO } = opts;
  const next = opts.plan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));
  const examIdx = next.findIndex((d) => d.dateISO === examISO);
  if (examIdx !== -1) next[examIdx].tasks = [];

  const lastStudyIdx = findLastStudyIndex(next, restDaysPerWeek, examISO);
  if (lastStudyIdx === null) return next;

  const maxMoveIndex = Math.max(0, lastStudyIdx - 1);
  if (next.length <= 1 || maxMoveIndex <= 0) return next;

  let movedFocus = 0;
  let movedRep = 0;

  const pickTaskToMoveBalanced = (tasks: Task[]) => {
    // never move locked tasks
    for (let idx = tasks.length - 1; idx >= 0; idx--) {
      if (tasks[idx].lockedByUser) continue;
      if (taskKind(tasks[idx].text) === "extra") return idx;
    }
    const preferFocus = movedFocus <= movedRep;
    const wanted: ("focus" | "rep")[] = preferFocus ? ["focus", "rep"] : ["rep", "focus"];
    for (const kind of wanted) {
      for (let idx = tasks.length - 1; idx >= 0; idx--) {
        if (tasks[idx].lockedByUser) continue;
        if (taskKind(tasks[idx].text) === kind) return idx;
      }
    }
    return null;
  };

  for (let i = 0; i < maxMoveIndex; i++) {
    if (isRestDay(next[i].dateISO, restDaysPerWeek)) continue;
    if (next[i].dateISO === examISO) continue;
    if (i === lastStudyIdx) continue;

    let guard = 0;
    while (dayTotalMinutes(next[i]) > capMinutes && guard < 200) {
      guard++;

      const idxToMove = pickTaskToMoveBalanced(next[i].tasks);
      if (idxToMove === null) break;

      const kind = taskKind(next[i].tasks[idxToMove].text);
      const j = findNextStudyDayIndex(next, i, maxMoveIndex, restDaysPerWeek);
      if (j === null) break;
      if (next[j].dateISO === examISO) break;

      const [moved] = next[i].tasks.splice(idxToMove, 1);
      if (kind === "focus") movedFocus++;
      if (kind === "rep") movedRep++;

      const insertAt = (() => {
        const tasks = next[j].tasks;
        let idx = 0;
        while (idx < tasks.length) {
          const k = taskKind(tasks[idx].text);
          if (k === "focus" || k === "rep") idx++;
          else break;
        }
        return idx;
      })();

      next[j].tasks.splice(insertAt, 0, moved);
    }
  }

  return next;
}

/* ===================== CAP ENFORCER (DROP REP THEN EXTRAS, NEVER TOUCH LAST STUDY, NEVER EXAM, NEVER LOCKED) ===================== */
function enforceCapOrDrop(opts: {
  plan: DayPlan[];
  capMinutesPerStudyDay: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
}): { plan: DayPlan[]; droppedCount: number } {
  const { capMinutesPerStudyDay, restDaysPerWeek, examISO } = opts;
  const plan = removeObsNotes(opts.plan).map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));

  const lastStudyIdx = findLastStudyIndex(plan, restDaysPerWeek, examISO);
  const examIdx = plan.findIndex((d) => d.dateISO === examISO);
  let dropped = 0;

  for (let i = 0; i < plan.length; i++) {
    if (i === lastStudyIdx) continue;
    if (i === examIdx) {
      plan[i].tasks = [];
      continue;
    }
    if (isRestDay(plan[i].dateISO, restDaysPerWeek)) {
      plan[i].tasks = [];
      continue;
    }

    let guard = 0;
    while (dayTotalMinutes(plan[i]) > capMinutesPerStudyDay && guard < 300) {
      guard++;

      // 1) drop review first (never locked)
      let repIdx = plan[i].tasks.findIndex(
        (t) => !t.lockedByUser && taskKind(t.text) === "rep" && !t.text.includes("(extra)")
      );
      if (repIdx === -1) repIdx = plan[i].tasks.findIndex((t) => !t.lockedByUser && taskKind(t.text) === "rep");
      if (repIdx !== -1) {
        plan[i].tasks.splice(repIdx, 1);
        dropped++;
        continue;
      }

      // 2) drop extras (never locked)
      const extraIdx = plan[i].tasks.findIndex((t) => !t.lockedByUser && taskKind(t.text) === "extra");
      if (extraIdx !== -1) {
        plan[i].tasks.splice(extraIdx, 1);
        dropped++;
        continue;
      }

      break;
    }
  }

  return { plan, droppedCount: dropped };
}

/* ===================== RECOVERY (MISSED TASKS) ===================== */
function collectBacklogTasks(oldPlan: DayPlan[], todayISO: string): Task[] {
  const out: Task[] = [];
  for (const d of oldPlan) {
    if (!isBeforeISO(d.dateISO, todayISO)) continue;
    for (const t of d.tasks) {
      if (t.done) continue;
      if (t.text.trim().startsWith("NOTE:")) continue;
      if (t.lockedByUser) continue;
      out.push(withMinutes({ ...t, done: false }));
    }
  }

  const seen = new Set<string>();
  const unique: Task[] = [];
  for (const t of out) {
    const key = t.id;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(t);
  }
  return unique;
}

function injectBacklogIntoPlan(opts: {
  plan: DayPlan[];
  backlog: Task[];
  capMinutesPerStudyDay: number;
  restDaysPerWeek: 0 | 1 | 2 | 3;
  examISO: string;
  lastStudyISO: string | null;
}): { plan: DayPlan[]; notScheduled: Task[] } {
  const { capMinutesPerStudyDay, restDaysPerWeek, examISO, lastStudyISO } = opts;
  const next = opts.plan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));
  if (opts.backlog.length === 0) return { plan: next, notScheduled: [] };

  const examIdx = next.findIndex((d) => d.dateISO === examISO);
  if (examIdx !== -1) next[examIdx].tasks = [];

  const lastStudyIdx = findLastStudyIndex(next, restDaysPerWeek, examISO);
  const maxPlaceIndex = lastStudyIdx === null ? -1 : Math.max(0, lastStudyIdx - 1);

  const studyIndices: number[] = [];
  for (let i = 0; i <= maxPlaceIndex; i++) {
    const iso = next[i].dateISO;
    if (iso === examISO) continue;
    if (lastStudyISO && iso === lastStudyISO) continue;
    if (!isRestDay(iso, restDaysPerWeek)) studyIndices.push(i);
  }

  const notScheduled: Task[] = [];

  for (const task of opts.backlog) {
    let placed = false;
    const m = withMinutes(task).minutes || 0;

    for (const idx of studyIndices) {
      const day = next[idx];
      if (day.dateISO === examISO) continue;
      if (lastStudyISO && day.dateISO === lastStudyISO) continue;

      if (day.tasks.some((t) => t.id === task.id)) {
        placed = true;
        break;
      }

      const before = dayTotalMinutes(day);
      if (before + m > capMinutesPerStudyDay) continue;

      const insertAt = (() => {
        const tasks = day.tasks;
        let k = 0;
        while (k < tasks.length) {
          const kind = taskKind(tasks[k].text);
          if (kind === "focus" || kind === "rep") k++;
          else break;
        }
        return k;
      })();

      day.tasks.splice(insertAt, 0, withMinutes({ ...task, id: uid(), done: false, lockedByUser: false }));
      placed = true;
      break;
    }

    if (!placed) notScheduled.push(task);
  }

  return { plan: next, notScheduled };
}

/* ===================== PLAN GENERATOR ===================== */
function buildPlanWithWeakness(opts: {
  todayISO: string;
  examISO: string;
  goals: string[];
  weakness?: Record<string, number>;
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

  const pushTask = (dayIndex: number, text: string) => {
    days[dayIndex].tasks.push(withMinutes({ id: uid(), text, done: false, lockedByUser: false }));
  };

  const examIdx = days.findIndex((d) => d.dateISO === safeExam);
  const lastStudyIdx = findLastStudyIndex(days, restDaysPerWeek, safeExam);

  if (goals.length === 0) {
    for (let i = 0; i < days.length; i++) {
      if (i === examIdx) continue;
      if (isRestDay(days[i].dateISO, restDaysPerWeek)) continue;
      if (lastStudyIdx !== null && i === lastStudyIdx) continue;
      pushTask(i, "Study 20–30 minutes (add goals for a better plan)");
      pushTask(i, "Mini-quiz: 5 questions on what you studied");
    }
    return normalizePlan({ plan: days, examISO: safeExam, restDaysPerWeek });
  }

  if (days.length === 1) {
    return normalizePlan({ plan: days, examISO: safeExam, restDaysPerWeek });
  }

  const weakness = opts.weakness ?? Object.fromEntries(goals.map((g) => [g, 1]));

  const workDayIndices: number[] = [];
  for (let i = 0; i < days.length; i++) {
    if (i === examIdx) continue;
    if (isRestDay(days[i].dateISO, restDaysPerWeek)) continue;
    if (lastStudyIdx !== null && i === lastStudyIdx) continue;
    if (days[i].dateISO === safeExam) continue;
    workDayIndices.push(i);
  }

  const topics = [...goals];

  const makeWeightedBag = () => {
    const bag: string[] = [];
    for (const g of topics) {
      const raw = weakness[g] ?? 1;
      const w = Math.max(1, Math.min(6, Math.round(raw)));
      for (let i = 0; i < w; i++) bag.push(g);
    }
    return bag.length ? bag : topics;
  };
  const bag = makeWeightedBag();
  let bagIdx = 0;
  const pickDrill = () => {
    const t = bag[bagIdx % bag.length];
    bagIdx++;
    return t;
  };

  // Focus: cover first, then drills
  for (let pos = 0; pos < workDayIndices.length; pos++) {
    const dayIndex = workDayIndices[pos];
    const focusTopic = pos < topics.length ? topics[pos] : pickDrill();
    pushTask(dayIndex, `Study: ${focusTopic}`);
  }

  // Review: only topics already studied (+1 and +3 workdays)
  const insertRep = (dayIndex: number, text: string) => {
    const tasks = days[dayIndex].tasks;
    let i = 0;
    while (i < tasks.length && taskKind(tasks[i].text) === "focus") i++;
    tasks.splice(i, 0, withMinutes({ id: uid(), text, done: false, lockedByUser: false }));
  };

  const focusByWorkPos: string[] = workDayIndices.map((dayIdx) => {
    const t = days[dayIdx].tasks.find((x) => x.text.startsWith("Study:"));
    return t ? t.text.slice("Study:".length).trim() : "";
  });

  for (let pos = 0; pos < workDayIndices.length; pos++) {
    const dayIndex = workDayIndices[pos];

    const candidates: string[] = [];
    if (pos >= 1 && focusByWorkPos[pos - 1]) candidates.push(focusByWorkPos[pos - 1]);
    if (pos >= 3 && focusByWorkPos[pos - 3]) candidates.push(focusByWorkPos[pos - 3]);

    const uniq: string[] = [];
    for (const c of candidates) if (!uniq.includes(c)) uniq.push(c);

    for (const topic of uniq) {
      const total = dayTotalMinutes(days[dayIndex]);
      const repMin = estimateMinutes(`Review: ${topic}`);
      if (total + repMin <= capMinutesPerStudyDay) {
        insertRep(dayIndex, `Review: ${topic}`);
      }
    }
  }

  // Extras: max 1 quiz/day
  for (let pos = 0; pos < workDayIndices.length; pos++) {
    const dayIndex = workDayIndices[pos];
    const total = dayTotalMinutes(days[dayIndex]);
    const qm = estimateMinutes("Mini-quiz: 5 quick questions (no notes)");
    const alreadyQuiz = days[dayIndex].tasks.some((t) => t.text.trim().startsWith("Mini-quiz:"));
    if (!alreadyQuiz && pos % 2 === 1 && total + qm <= capMinutesPerStudyDay) {
      days[dayIndex].tasks.push(
        withMinutes({
          id: uid(),
          text: "Mini-quiz: 5 quick questions (no notes)",
          done: false,
          minutes: qm,
          lockedByUser: false,
        })
      );
    }
  }

  let out = balancePlanMinutes({ plan: days, capMinutes: capMinutesPerStudyDay, restDaysPerWeek, examISO: safeExam });
  out = normalizePlan({ plan: out, examISO: safeExam, restDaysPerWeek });
  return out;
}

/* ===================== MERGE PROGRESS ===================== */
function mergeKeepProgress(oldPlan: DayPlan[], newPlan: DayPlan[]): DayPlan[] {
  const byId = new Map<string, boolean>();
  for (const d of oldPlan) {
    for (const t of d.tasks) byId.set(t.id, !!t.done);
  }

  return newPlan.map((d) => ({
    ...d,
    tasks: d.tasks.map((t0) => {
      const t = withMinutes(t0);
      const done = byId.get(t.id) ?? false;
      return { ...t, done };
    }),
  }));
}

function getPlanRange(plan: DayPlan[]) {
  if (plan.length === 0) return null;
  return { startISO: plan[0].dateISO, endISO: plan[plan.length - 1].dateISO };
}

function collectWeakTopics(plan: DayPlan[]) {
  const set = new Set<string>();
  for (const day of plan) {
    for (const t of day.tasks) {
      if (t.done) continue;
      const topic = extractTopic(t.text);
      if (topic) set.add(topic);
    }
  }
  return Array.from(set);
}

/* ===================== RISK ===================== */
function daysLeftFrom(todayISO: string, examISO: string) {
  const safe = clampExamDate(todayISO, examISO);
  const a = fromISODateLocal(todayISO).getTime();
  const b = fromISODateLocal(safe).getTime();
  const one = 24 * 60 * 60 * 1000;
  const diff = Math.ceil((b - a) / one);
  return Math.max(0, diff);
}
function riskLabelMinutes(daysLeft: number, remainingMinutes: number) {
  const denom = Math.max(1, daysLeft);
  const workload = remainingMinutes / denom;

  if (daysLeft <= 2 && remainingMinutes >= 90) return { label: "High", tone: "text-rose-200", chip: "bg-rose-500/15 border-rose-400/20" };
  if (workload >= 60) return { label: "High", tone: "text-rose-200", chip: "bg-rose-500/15 border-rose-400/20" };
  if (workload >= 35) return { label: "Medium", tone: "text-amber-200", chip: "bg-amber-500/15 border-amber-400/20" };
  return { label: "Low", tone: "text-emerald-200", chip: "bg-emerald-500/15 border-emerald-400/20" };
}

/* ===================== TODAY ITEMS ===================== */
type TodayItem = {
  examId: string;
  examSubject: string;
  examDateISO: string;
  dateISO: string;
  taskId: string;
  text: string;
  done: boolean;
  minutes: number;
};

/* ===================== DRAG DATA ===================== */
type DragPayload = {
  examId: string;
  fromDateISO: string;
  taskId: string;
};

function safeParseDragPayload(raw: string | null): DragPayload | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p.examId !== "string" || typeof p.fromDateISO !== "string" || typeof p.taskId !== "string") return null;
    return p as DragPayload;
  } catch {
    return null;
  }
}

/* ===================== PAGE ===================== */
export default function Page() {
  const todayISO = useMemo(() => toISODateLocal(new Date()), []);
  const defaultExamDateISO = useMemo(() => addDaysLocal(todayISO, 14), [todayISO]);

  const touchStartX = useRef<number | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;

    const deltaX = e.changedTouches[0].clientX - touchStartX.current;

    if (deltaX > 60) {
      setMobileDayIdx((i) => Math.max(0, i - 1));
    } else if (deltaX < -60) {
      setMobileDayIdx((i) => Math.min((activeWeekDays?.length ?? 1) - 1, i + 1));
    }

    touchStartX.current = null;
  };

  const { data: session, status } = useSession();
  const isAuthed = status === "authenticated";

  const [isMobile, setIsMobile] = useState(false);
  const [mobileDayIdx, setMobileDayIdx] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const mq = window.matchMedia("(max-width: 768px)");

    const apply = () => {
      const m = mq.matches;
      setIsMobile(m);
      if (m) setSidebarOpen(false);
    };

    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);

  const [activeTab, setActiveTab] = useState<"plan" | "flashcards">("plan");

  const [exams, setExams] = useState<Exam[]>([]);
  const [activeExamId, setActiveExamId] = useState<string | null>(null);

  const [newSubject, setNewSubject] = useState("");
  const [newExamDateISO, setNewExamDateISO] = useState(defaultExamDateISO);
  const [newGoalsText, setNewGoalsText] = useState("");

  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2500);
  };

  const [celebrate, setCelebrate] = useState(false);
  const prevAllDoneRef = useRef(false);

  const PREMIUM_KEY = "provraddaren.premium.v1";
  type UpgradeSource = "tab_flashcards" | "generate_ai" | "study_mode" | "manage_premium";

  const [isPremium, setIsPremium] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [upgradeSource, setUpgradeSource] = useState<UpgradeSource>("tab_flashcards");

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      let localOverride = false;
      try {
        localOverride = localStorage.getItem(PREMIUM_KEY) === "1";
      } catch {}

      if (!isAuthed) {
        setIsPremium(localOverride);
        return;
      }

      try {
        const res = await fetch("/api/me/premium", { method: "GET" });
        const data = await res.json();
        if (cancelled) return;
        setIsPremium(!!data?.premium || localOverride);
      } catch {
        if (cancelled) return;
        setIsPremium(localOverride);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [isAuthed]);

  const requirePremium = (source: UpgradeSource) => {
    if (!isAuthed) {
      showToast("Sign in to use Premium features.");
      signIn("google");
      return false;
    }

    if (isPremium) return true;

    setUpgradeSource(source);
    setShowUpgrade(true);

    try {
      localStorage.setItem(
        "provraddaren.paywall.last",
        JSON.stringify({ ts: Date.now(), source, activeExamId })
      );
    } catch {}

    return false;
  };

  type Flashcard = {
    id: string;
    front: string;
    back: string;
    topic: string;
    difficulty: 1 | 2 | 3;
  };

  const [aiCards, setAiCards] = useState<Flashcard[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const FLASHCARD_KEY = "provraddaren.v1.flashcards";

  const normalizeCards = (cards: any[]): Flashcard[] =>
    (Array.isArray(cards) ? cards : []).map((c) => ({
      id: typeof c?.id === "string" ? c.id : uid(),
      front: String(c?.front ?? ""),
      back: String(c?.back ?? ""),
      topic: String(c?.topic ?? ""),
      difficulty:
        c?.difficulty === 1 || c?.difficulty === 2 || c?.difficulty === 3 ? c.difficulty : 2,
    }));

  const [flippedCards, setFlippedCards] = useState<Set<number>>(() => new Set());

  const toggleCardFlip = (index: number) => {
    setFlippedCards((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const [flashView, setFlashView] = useState<"list" | "study">("list");
  const [studyQueue, setStudyQueue] = useState<string[]>([]);
  const [studyShowBack, setStudyShowBack] = useState(false);
  const [studyStats, setStudyStats] = useState({ right: 0, wrong: 0 });

  const shuffle = (arr: string[]) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const startStudyMode = () => {
    if (!requirePremium("study_mode")) return;

    if (aiCards.length === 0) {
      showToast("No flashcards to study yet.");
      return;
    }

    setFlashView("study");
    setStudyQueue(shuffle(aiCards.map((c) => c.id)));
    setStudyShowBack(false);
    setStudyStats({ right: 0, wrong: 0 });
  };

  const stopStudyMode = () => {
    setFlashView("list");
    setStudyShowBack(false);
  };

  const insertBackInQueue = (queue: string[], id: string, offset: number) => {
    const next = queue.filter((x) => x !== id);
    const pos = Math.min(next.length, Math.max(1, offset));
    next.splice(pos, 0, id);
    return next;
  };

  const answerStudy = (result: "right" | "wrong") => {
    setStudyQueue((q) => {
      if (q.length === 0) return q;
      const [current, ...rest] = q;
      const offset = result === "wrong" ? 3 : 12;
      return insertBackInQueue(rest, current, offset);
    });

    setStudyShowBack(false);
    setStudyStats((s) =>
      result === "right" ? { ...s, right: s.right + 1 } : { ...s, wrong: s.wrong + 1 }
    );
  };

  const currentStudyCard = useMemo(() => {
    if (studyQueue.length === 0) return null;
    const id = studyQueue[0];
    return aiCards.find((c) => c.id === id) ?? null;
  }, [aiCards, studyQueue]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;

      const parsed = JSON.parse(raw) as StoredStateV2;
      if (!parsed || parsed.version !== 2) return;

      const normalizedExams: Exam[] = (Array.isArray(parsed.exams) ? parsed.exams : []).map((e) => {
        const plan = (e.plan || []).map((d) => ({
          ...d,
          tasks: (d.tasks || []).map((t) => withMinutes(t)),
        }));

        const baseline =
          (e.baselinePlan || []).length > 0
            ? (e.baselinePlan || []).map((d) => ({
                ...d,
                tasks: (d.tasks || []).map((t) => withMinutes(t)),
              }))
            : plan;

        return {
          ...e,
          minutesPerStudyDay:
            typeof (e as any).minutesPerStudyDay === "number"
              ? (e as any).minutesPerStudyDay
              : DEFAULT_MINUTES_PER_STUDY_DAY,
          restDaysPerWeek:
            typeof (e as any).restDaysPerWeek === "number"
              ? ((e as any).restDaysPerWeek as 0 | 1 | 2 | 3)
              : DEFAULT_REST_DAYS_PER_WEEK,
          plan,
          baselinePlan: baseline,
        };
      });

      setExams(normalizedExams);
      setActiveExamId(parsed.activeExamId ?? null);
    } catch {}
  }, []);

  useEffect(() => {
    try {
      const payload: StoredStateV2 = {
        version: 2,
        activeExamId,
        exams,
        updatedAt: Date.now(),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }, [exams, activeExamId]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(FLASHCARD_KEY);
      if (!raw) return;

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      setAiCards(normalizeCards(parsed));
    } catch {}
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(FLASHCARD_KEY, JSON.stringify(aiCards));
    } catch {}
  }, [aiCards]);

  const activeExam = useMemo(
    () => (activeExamId ? exams.find((e) => e.id === activeExamId) ?? null : null),
    [exams, activeExamId]
  );

  const safeExamISO = useMemo(
    () => (activeExam ? clampExamDate(todayISO, activeExam.examDateISO) : null),
    [activeExam, todayISO]
  );

  const weakTopics = useMemo(() => (activeExam ? collectWeakTopics(activeExam.plan) : []), [activeExam]);

  const lastStudyISO = useMemo(() => {
    if (!activeExam) return null;
    const ex = clampExamDate(todayISO, activeExam.examDateISO);
    return getLastStudyISO(activeExam.plan, activeExam.restDaysPerWeek, ex);
  }, [activeExam, todayISO]);

  const activeDaysLeft = useMemo(() => {
    if (!activeExam) return null;
    return daysLeftFrom(todayISO, activeExam.examDateISO);
  }, [activeExam, todayISO]);

  const activePlanMinutes = useMemo(
    () => (activeExam ? computeMinutesForPlan(activeExam.plan) : null),
    [activeExam]
  );

  const activeRange = useMemo(
    () => (activeExam ? getPlanRange(activeExam.plan) : null),
    [activeExam]
  );

  const activeWeekDays = useMemo(() => {
    if (!activeExam) return [];
    const weekStart = activeExam.currentWeekStartISO || startOfWeekMonday(todayISO);
    return Array.from({ length: 7 }, (_, i) => {
      const iso = addDaysLocal(weekStart, i);
      const found = activeExam.plan.find((p) => p.dateISO === iso);
      return found ?? { dateISO: iso, tasks: [] };
    });
  }, [activeExam, todayISO]);

  useEffect(() => {
    if (!isMobile) return;
    if (!activeWeekDays || activeWeekDays.length === 0) return;

    const idxToday = activeWeekDays.findIndex((d) => d.dateISO === todayISO);
    setMobileDayIdx(idxToday >= 0 ? idxToday : 0);
  }, [isMobile, activeWeekDays, todayISO]);

  const daysToRender = useMemo(() => {
    if (!activeWeekDays || activeWeekDays.length === 0) return [];
    if (!isMobile) return activeWeekDays;

    const safeIdx = Math.max(0, Math.min(activeWeekDays.length - 1, mobileDayIdx));
    return [activeWeekDays[safeIdx]];
  }, [activeWeekDays, isMobile, mobileDayIdx]);

  const mobileSafeIdx = useMemo(() => {
    if (!activeWeekDays || activeWeekDays.length === 0) return 0;
    return Math.max(0, Math.min(activeWeekDays.length - 1, mobileDayIdx));
  }, [activeWeekDays, mobileDayIdx]);

  const activeWeekMinutes = useMemo(() => {
    if (!activeExam) return { total: 0, done: 0, remaining: 0 };

    const weekStart = activeExam.currentWeekStartISO;
    const weekEnd = addDaysLocal(weekStart, 6);

    let total = 0;
    let done = 0;

    for (const d of activeExam.plan) {
      if (!isISOInRange(d.dateISO, weekStart, weekEnd)) continue;
      for (const t of d.tasks) {
        const m = withMinutes(t).minutes || 0;
        total += m;
        if (t.done) done += m;
      }
    }

    return { total, done, remaining: total - done };
  }, [activeExam]);

  const canGoPrevWeek = useMemo(() => {
    if (!activeExam || !activeRange) return false;
    const prevStart = addDaysLocal(activeExam.currentWeekStartISO, -7);
    return isISOInRange(addDaysLocal(prevStart, 6), activeRange.startISO, activeRange.endISO);
  }, [activeExam, activeRange]);

  const canGoNextWeek = useMemo(() => {
    if (!activeExam || !activeRange) return false;
    const nextStart = addDaysLocal(activeExam.currentWeekStartISO, 7);
    return isISOInRange(nextStart, activeRange.startISO, activeRange.endISO);
  }, [activeExam, activeRange]);

  const activeWeekContainsExam = useMemo(() => {
    if (!activeExam) return false;
    const weekStart = activeExam.currentWeekStartISO;
    const weekEnd = addDaysLocal(weekStart, 6);
    const ex = clampExamDate(todayISO, activeExam.examDateISO);
    return isISOInRange(ex, weekStart, weekEnd);
  }, [activeExam, todayISO]);

  const todayItems: TodayItem[] = useMemo(() => {
    const items: TodayItem[] = [];

    for (const e of exams) {
      const day = e.plan.find((d) => d.dateISO === todayISO);
      if (!day) continue;

      for (const t0 of day.tasks) {
        const t = withMinutes(t0);
        items.push({
          examId: e.id,
          examSubject: e.subject || "Exam",
          examDateISO: clampExamDate(todayISO, e.examDateISO),
          dateISO: day.dateISO,
          taskId: t.id,
          text: t.text,
          done: t.done,
          minutes: t.minutes || 0,
        });
      }
    }

    items.sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      return fromISODateLocal(a.examDateISO).getTime() - fromISODateLocal(b.examDateISO).getTime();
    });

    return items;
  }, [exams, todayISO]);

  const todayAllDone = useMemo(
    () => todayItems.length > 0 && todayItems.every((t) => t.done),
    [todayItems]
  );

  useEffect(() => {
    if (!todayAllDone) {
      setCelebrate(false);
      prevAllDoneRef.current = false;
      return;
    }

    if (!prevAllDoneRef.current && todayAllDone) {
      setCelebrate(true);
      const t = window.setTimeout(() => setCelebrate(false), 2200);
      prevAllDoneRef.current = true;
      return () => window.clearTimeout(t);
    }
  }, [todayAllDone]);

  const todayMinutes = useMemo(() => {
    const total = todayItems.reduce((s, x) => s + x.minutes, 0);
    const done = todayItems.reduce((s, x) => s + (x.done ? x.minutes : 0), 0);
    return { total, done, remaining: total - done };
  }, [todayItems]);

  const todayStats = useMemo(() => {
    const total = todayItems.length;
    const done = todayItems.filter((i) => i.done).length;
    const pct = total === 0 ? 0 : Math.round((done / total) * 100);
    return { total, done, pct };
  }, [todayItems]);

  const updateExamById = (examId: string, patch: Partial<Exam>) => {
    setExams((prev) =>
      prev.map((e) => {
        if (e.id !== examId) return e;
        const next = { ...e, ...patch, updatedAt: Date.now() };

        const safeEx = clampExamDate(todayISO, next.examDateISO);
        next.examDateISO = safeEx;
        next.plan = normalizePlan({
          plan: next.plan,
          examISO: safeEx,
          restDaysPerWeek: next.restDaysPerWeek,
        });

        if (next.baselinePlan && next.baselinePlan.length > 0) {
          next.baselinePlan = normalizePlan({
            plan: next.baselinePlan,
            examISO: safeEx,
            restDaysPerWeek: next.restDaysPerWeek,
          });
        }

        return next;
      })
    );
  };

  const toggleTask = (examId: string, dateISO: string, taskId: string) => {
    setExams((prev) =>
      prev.map((e) => {
        if (e.id !== examId) return e;
        const safeEx = clampExamDate(todayISO, e.examDateISO);

        const nextPlan = e.plan.map((d) => {
          if (d.dateISO !== dateISO) return d;
          return {
            ...d,
            tasks: d.tasks.map((t) =>
              t.id === taskId ? withMinutes({ ...t, done: !t.done }) : withMinutes(t)
            ),
          };
        });

        const normalized = normalizePlan({
          plan: nextPlan,
          examISO: safeEx,
          restDaysPerWeek: e.restDaysPerWeek,
        });

        return { ...e, updatedAt: Date.now(), examDateISO: safeEx, plan: normalized };
      })
    );
  };

  const toggleLockTask = (examId: string, dateISO: string, taskId: string) => {
    setExams((prev) =>
      prev.map((e) => {
        if (e.id !== examId) return e;
        const safeEx = clampExamDate(todayISO, e.examDateISO);

        const nextPlan = e.plan.map((d) => {
          if (d.dateISO !== dateISO) return d;
          return {
            ...d,
            tasks: d.tasks.map((t) =>
              t.id === taskId
                ? withMinutes({ ...t, lockedByUser: !t.lockedByUser })
                : withMinutes(t)
            ),
          };
        });

        const normalized = normalizePlan({
          plan: nextPlan,
          examISO: safeEx,
          restDaysPerWeek: e.restDaysPerWeek,
        });

        return { ...e, updatedAt: Date.now(), examDateISO: safeEx, plan: normalized };
      })
    );

    showToast("Task updated.");
  };

  const createExam = () => {
    const subject = newSubject.trim();
    const examDateISO = clampExamDate(todayISO, newExamDateISO);
    const goalsText = newGoalsText;
    const goals = parseGoals(goalsText);

    let rawPlan = buildPlanWithWeakness({
      todayISO,
      examISO: examDateISO,
      goals,
      weakness: undefined,
      capMinutesPerStudyDay: DEFAULT_MINUTES_PER_STUDY_DAY,
      restDaysPerWeek: DEFAULT_REST_DAYS_PER_WEEK,
    });

    const capped = enforceCapOrDrop({
      plan: rawPlan,
      capMinutesPerStudyDay: DEFAULT_MINUTES_PER_STUDY_DAY,
      restDaysPerWeek: DEFAULT_REST_DAYS_PER_WEEK,
      examISO: examDateISO,
    });

    rawPlan = normalizePlan({
      plan: capped.plan,
      examISO: examDateISO,
      restDaysPerWeek: DEFAULT_REST_DAYS_PER_WEEK,
    });

    const exam: Exam = {
      id: uid(),
      subject: subject.length ? subject : "New exam",
      examDateISO,
      goalsText,
      plan: rawPlan,
      baselinePlan: rawPlan,
      currentWeekStartISO: startOfWeekMonday(todayISO),
      minutesPerStudyDay: DEFAULT_MINUTES_PER_STUDY_DAY,
      restDaysPerWeek: DEFAULT_REST_DAYS_PER_WEEK,
      updatedAt: Date.now(),
    };

    setExams((prev) => [exam, ...prev]);
    setActiveExamId(exam.id);

    setNewSubject("");
    setNewExamDateISO(defaultExamDateISO);
    setNewGoalsText("");
  };

  const deleteExam = (id: string) => {
    setExams((prev) => prev.filter((e) => e.id !== id));
    setActiveExamId((prev) => (prev === id ? null : prev));
  };

  const hardResetAll = () => {
    setExams([]);
    setActiveExamId(null);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  };

  const resetActivePlan = () => {
    if (!activeExam) return;

    const baseline =
      activeExam.baselinePlan && activeExam.baselinePlan.length > 0 ? activeExam.baselinePlan : null;

    if (!baseline) {
      showToast("No baseline plan to reset to.");
      return;
    }

    const safeEx = clampExamDate(todayISO, activeExam.examDateISO);

    let nextPlan: DayPlan[] = baseline.map((d) => ({
      ...d,
      tasks: (d.tasks || []).map((t) =>
        withMinutes({
          ...t,
          lockedByUser: false,
        })
      ),
    }));

    nextPlan = normalizePlan({
      plan: nextPlan,
      examISO: safeEx,
      restDaysPerWeek: activeExam.restDaysPerWeek,
    });

    const merged = mergeKeepProgress(activeExam.plan, nextPlan);
    updateExamById(activeExam.id, { plan: merged });
    showToast("Plan reset.");
  };

  const regenerateActivePlanSmart = () => {
    if (!activeExam) return;

    const goals = parseGoals(activeExam.goalsText);
    const safeExam = clampExamDate(todayISO, activeExam.examDateISO);

    const locked = collectLockedTasks(activeExam.plan);
    const weakness = computeWeaknessFromExistingPlan(goals, activeExam.plan);
    const backlog = collectBacklogTasks(activeExam.plan, todayISO);

    let fresh = buildPlanWithWeakness({
      todayISO,
      examISO: safeExam,
      goals,
      weakness,
      capMinutesPerStudyDay: activeExam.minutesPerStudyDay,
      restDaysPerWeek: activeExam.restDaysPerWeek,
    });

    const freshLastStudyISO = getLastStudyISO(fresh, activeExam.restDaysPerWeek, safeExam);

    const placedLocked = placeLockedTasksIntoPlan({
      basePlan: fresh,
      locked,
      restDaysPerWeek: activeExam.restDaysPerWeek,
      examISO: safeExam,
      lastStudyISO: freshLastStudyISO,
    });
    fresh = placedLocked.plan;

    const injected = injectBacklogIntoPlan({
      plan: fresh,
      backlog,
      capMinutesPerStudyDay: activeExam.minutesPerStudyDay,
      restDaysPerWeek: activeExam.restDaysPerWeek,
      examISO: safeExam,
      lastStudyISO: freshLastStudyISO,
    });
    fresh = injected.plan;

    const capped = enforceCapOrDrop({
      plan: fresh,
      capMinutesPerStudyDay: activeExam.minutesPerStudyDay,
      restDaysPerWeek: activeExam.restDaysPerWeek,
      examISO: safeExam,
    });
    fresh = capped.plan;

    fresh = normalizePlan({
      plan: fresh,
      examISO: safeExam,
      restDaysPerWeek: activeExam.restDaysPerWeek,
    });

    const notScheduledCount = injected.notScheduled.length;
    const droppedCount = capped.droppedCount;

    const overloadLocked: Array<{
      dateISO: string;
      over: number;
      lockedMin: number;
      total: number;
    }> = [];

    for (const d of fresh) {
      if (d.dateISO === safeExam) continue;
      if (freshLastStudyISO && d.dateISO === freshLastStudyISO) continue;
      if (isRestDay(d.dateISO, activeExam.restDaysPerWeek)) continue;

      const total = dayTotalMinutes(d);
      const lockedMin = dayLockedMinutes(d);

      if (lockedMin > 0 && total > activeExam.minutesPerStudyDay) {
        overloadLocked.push({
          dateISO: d.dateISO,
          over: total - activeExam.minutesPerStudyDay,
          lockedMin,
          total,
        });
      }
    }

    const msgParts: string[] = [];
    if (placedLocked.movedLocked.length > 0) {
      const first = placedLocked.movedLocked[0];
      msgParts.push(`Some locked tasks were moved (e.g. ${first.fromISO} → ${first.toISO})`);
    }
    if (droppedCount > 0) msgParts.push(`${droppedCount} task(s) were dropped to fit the daily cap`);
    if (notScheduledCount > 0) msgParts.push(`${notScheduledCount} missed task(s) could not fit before the exam`);
    if (overloadLocked.length > 0) {
      const first = overloadLocked[0];
      msgParts.push(
        `You locked too much on at least one day (e.g. ${first.dateISO}: ${first.total} min, cap ${activeExam.minutesPerStudyDay})`
      );
    }

    if (msgParts.length > 0) {
      const msg = msgParts.join(". ") + ".";
      const addNoteOnLastStudyDay = (
        plan: DayPlan[],
        restDays: 0 | 1 | 2 | 3,
        examISO: string,
        message: string
      ) => {
        const cleaned = removeObsNotes(plan);
        const lastISO = getLastStudyISO(cleaned, restDays, examISO);
        if (!lastISO) return cleaned;

        const next = cleaned.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));
        const day = next.find((d) => d.dateISO === lastISO);
        if (!day) return next;

        day.tasks = [
          ...day.tasks,
          withMinutes({
            id: uid(),
            text: `NOTE: ${message}`,
            done: false,
            minutes: 0,
            lockedByUser: false,
          }),
        ];
        return next;
      };

      fresh = addNoteOnLastStudyDay(
        fresh,
        activeExam.restDaysPerWeek,
        safeExam,
        msg + " Adjust minutes/day or move locked tasks if you want a smoother plan."
      );
      showToast("Note added to the last study day.");
    }

    const merged = mergeKeepProgress(activeExam.plan, fresh);

    const range = getPlanRange(merged);
    let nextWeek = activeExam.currentWeekStartISO || startOfWeekMonday(todayISO);

    if (range) {
      const inRange =
        isISOInRange(nextWeek, range.startISO, range.endISO) ||
        isISOInRange(addDaysLocal(nextWeek, 6), range.startISO, range.endISO);
      if (!inRange) nextWeek = startOfWeekMonday(todayISO);
    }

    updateExamById(activeExam.id, {
      examDateISO: safeExam,
      plan: merged,
      baselinePlan: merged,
      currentWeekStartISO: nextWeek,
    });
  };

  const goPrevWeek = () => {
    if (!activeExam) return;
    updateExamById(activeExam.id, {
      currentWeekStartISO: addDaysLocal(activeExam.currentWeekStartISO, -7),
    });
  };

  const goNextWeek = () => {
    if (!activeExam) return;
    updateExamById(activeExam.id, {
      currentWeekStartISO: addDaysLocal(activeExam.currentWeekStartISO, 7),
    });
  };

  const jumpToThisWeek = () => {
    if (!activeExam) return;
    updateExamById(activeExam.id, {
      currentWeekStartISO: startOfWeekMonday(todayISO),
    });
  };

  const generateFlashcards = async () => {
    if (!requirePremium("generate_ai")) return;

    if (!activeExam) {
      showToast("Choose an exam first.");
      return;
    }

    setAiLoading(true);

    try {
      const res = await fetch("/api/ai/flashcards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: activeExam.subject,
          goalsText: activeExam.goalsText,
          weakTopics,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        showToast(data?.error || "AI error");
        return;
      }

      setAiCards(normalizeCards(data.cards));
      setFlippedCards(new Set());
      setFlashView("list");
      setStudyQueue([]);
      setStudyShowBack(false);
      setStudyStats({ right: 0, wrong: 0 });

      showToast("Flashcards created!");
    } catch (e: any) {
      showToast("AI error: " + (e?.message || "unknown error"));
    } finally {
      setAiLoading(false);
    }
  };

  const moveTaskInActiveExam = (
    fromDateISO: string,
    taskId: string,
    toDateISO: string,
    beforeTaskId?: string
  ) => {
    if (!activeExam) return;

    const examISO = clampExamDate(todayISO, activeExam.examDateISO);
    const lastISO = getLastStudyISO(activeExam.plan, activeExam.restDaysPerWeek, examISO);

    if (isRestDay(toDateISO, activeExam.restDaysPerWeek)) {
      showToast("You can't place tasks on a rest day.");
      return;
    }
    if (toDateISO === examISO) {
      showToast("You can't place tasks on the exam day.");
      return;
    }
    if (lastISO && toDateISO === lastISO) {
      showToast("You can't place tasks on the last study day.");
      return;
    }

    setExams((prev) =>
      prev.map((e) => {
        if (e.id !== activeExam.id) return e;

        const plan = e.plan.map((d) => ({ ...d, tasks: d.tasks.map(withMinutes) }));
        const fromDay = plan.find((d) => d.dateISO === fromDateISO);
        const toDay = plan.find((d) => d.dateISO === toDateISO);
        if (!fromDay || !toDay) return e;

        const idx = fromDay.tasks.findIndex((t) => t.id === taskId);
        if (idx === -1) return e;

        const [rawTask] = fromDay.tasks.splice(idx, 1);
        const task: Task = withMinutes({ ...rawTask, lockedByUser: true });

        if (toDateISO === fromDateISO) {
          const insertIdx = beforeTaskId
            ? fromDay.tasks.findIndex((t) => t.id === beforeTaskId)
            : fromDay.tasks.length;

          fromDay.tasks.splice(insertIdx === -1 ? fromDay.tasks.length : insertIdx, 0, task);

          const safeEx = clampExamDate(todayISO, e.examDateISO);
          const normalized = normalizePlan({
            plan,
            examISO: safeEx,
            restDaysPerWeek: e.restDaysPerWeek,
          });

          return { ...e, plan: normalized, updatedAt: Date.now() };
        }

        let insertAt = toDay.tasks.length;
        if (beforeTaskId) {
          const b = toDay.tasks.findIndex((t) => t.id === beforeTaskId);
          if (b !== -1) insertAt = b;
        }

        toDay.tasks.splice(insertAt, 0, task);

        const safeEx = clampExamDate(todayISO, e.examDateISO);
        const normalized = normalizePlan({
          plan,
          examISO: safeEx,
          restDaysPerWeek: e.restDaysPerWeek,
        });

        return { ...e, plan: normalized, updatedAt: Date.now() };
      })
    );

    showToast("Moved.");
  };

  const onDragStartTask = (ev: React.DragEvent, payload: DragPayload) => {
    ev.dataTransfer.setData("application/json", JSON.stringify(payload));
    ev.dataTransfer.effectAllowed = "move";
  };

  const onDropToDay = (ev: React.DragEvent, toDateISO: string) => {
    ev.preventDefault();
    const payload = safeParseDragPayload(ev.dataTransfer.getData("application/json"));
    if (!payload) return;
    if (!activeExam || payload.examId !== activeExam.id) return;
    moveTaskInActiveExam(payload.fromDateISO, payload.taskId, toDateISO);
  };

  const onDropBeforeTask = (
    ev: React.DragEvent,
    toDateISO: string,
    beforeTaskId: string
  ) => {
    ev.preventDefault();
    const payload = safeParseDragPayload(ev.dataTransfer.getData("application/json"));
    if (!payload) return;
    if (!activeExam || payload.examId !== activeExam.id) return;
    moveTaskInActiveExam(payload.fromDateISO, payload.taskId, toDateISO, beforeTaskId);
  };

  const isToday = (iso: string) => iso === todayISO;
  const isExam = (iso: string) => (safeExamISO ? iso === safeExamISO : false);

  const dayInActiveRange = (iso: string) => {
    if (!activeRange) return false;
    return isISOInRange(iso, activeRange.startISO, activeRange.endISO);
  };

  const isLastStudyDay = (iso: string) => {
    if (!lastStudyISO) return false;
    return iso === lastStudyISO;
  };

  const onClickTabFlashcards = () => {
    setActiveTab("flashcards");
    if (!isPremium) {
      setUpgradeSource("tab_flashcards");
      setShowUpgrade(true);
    }
  };

  const upgradeCopy = (() => {
    switch (upgradeSource) {
      case "study_mode":
        return {
          kicker: "PREMIUM • STUDY MODE",
          title: "Learn what actually sticks",
          body: "Study Mode uses active recall + spaced repetition. It's the fastest way to improve—especially when time is tight.",
          bullets: ["One card at a time (focus)", "Spaced repetition (remember longer)", "Less stress, more momentum"],
          cta: "Unlock Study Mode →",
        };
      case "generate_ai":
        return {
          kicker: "PREMIUM • AI FLASHCARDS",
          title: "Get flashcards in 30 seconds",
          body: "You already have the goals. Premium converts them into questions + answers so you can start reviewing immediately.",
          bullets: ["AI generates the first draft", "Weak spots prioritized", "Saves time every day"],
          cta: "Unlock AI →",
        };
      case "manage_premium":
        return {
          kicker: "PREMIUM",
          title: "Manage Premium",
          body: "Upgrade to unlock Flashcards + Study Mode.",
          bullets: ["Flashcards", "Study Mode", "AI generation"],
          cta: "See pricing →",
        };
      case "tab_flashcards":
      default:
        return {
          kicker: "PREMIUM",
          title: "Flashcards are locked",
          body: "Planning helps—but scores come from recall. Flashcards make you remember on exam day.",
          bullets: ["Study smarter (not longer)", "Review weak spots more often", "Better memory under pressure"],
          cta: "See Premium →",
        };
    }
  })();

  return (
    <main className="min-h-screen w-screen bg-[#061427] text-white">
      <style>{`
        @keyframes pr_confetti_fall {
          0% { transform: translateY(-10px) rotate(0deg); opacity: 1; }
          100% { transform: translateY(160px) rotate(220deg); opacity: 0; }
        }
        .pr_confetti { animation: pr_confetti_fall 1.2s linear forwards; }
      `}</style>

      {showUpgrade ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-3xl border border-white/10 bg-[#071a33] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs tracking-wider text-white/60">{upgradeCopy.kicker}</p>
                <h3 className="mt-1 text-lg font-semibold text-white/90">{upgradeCopy.title}</h3>
                <p className="mt-2 text-sm text-white/70">{upgradeCopy.body}</p>
              </div>

              <button
                type="button"
                onClick={() => setShowUpgrade(false)}
                className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
              >
                Close
              </button>
            </div>

            <div className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="text-xs text-white/60">Next steps</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-white/75">
                {upgradeCopy.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <a
                href={`/pricing?from=${upgradeSource}`}
                className="flex-1 rounded-2xl bg-white px-4 py-3 text-center text-sm font-medium text-[#061427] shadow-lg hover:opacity-90"
              >
                {upgradeCopy.cta}
              </a>

              <button
                type="button"
                onClick={() => setShowUpgrade(false)}
                className="flex-1 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/80 hover:bg-white/10"
              >
                Not now
              </button>
            </div>

            <p className="mt-3 text-[11px] text-white/50">
              Test mode: <span className="text-white/70">localStorage</span>. Replace with Stripe later.
            </p>
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none fixed inset-0 opacity-40">
        <div className="absolute -top-40 left-1/2 h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-blue-500/20 blur-3xl" />
        <div className="absolute bottom-[-200px] right-[-120px] h-[520px] w-[520px] rounded-full bg-fuchsia-500/10 blur-3xl" />
      </div>

      <div className="relative flex min-h-screen w-full">
        {sidebarOpen ? (
          <aside className="flex min-h-screen w-[390px] flex-col border-r border-white/10 bg-white/5 backdrop-blur">
            <div className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs tracking-wider text-white/60">PROVRÄDDAREN</p>
                  <h1 className="mt-1 text-xl font-semibold tracking-tight">Overview</h1>
                  <p className="mt-1 text-sm text-white/60">Phase 2 • flashcards + study mode</p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(false)}
                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 shadow-lg hover:bg-white/10"
                    title="Hide sidebar"
                    aria-label="Hide sidebar"
                  >
                    ✕
                  </button>

                  <button
                    type="button"
                    onClick={hardResetAll}
                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 shadow-lg hover:bg-white/10"
                    title="Reset everything"
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>

            <div className="px-5 pb-5">
              <div className="rounded-3xl border border-white/10 bg-gradient-to-br from-blue-500/10 via-fuchsia-500/5 to-white/5 p-4 shadow-2xl">
                <p className="text-xs font-medium text-white/70">Add an exam</p>

                <div className="mt-3 space-y-3">
                  <div>
                    <label className="text-xs text-white/70">Subject</label>
                    <input
                      value={newSubject}
                      onChange={(e) => setNewSubject(e.target.value)}
                      placeholder="e.g. Math"
                      className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white placeholder:text-white/40 outline-none focus:border-white/20 focus:bg-white/10"
                      type="text"
                    />
                  </div>

                  <div>
                    <label className="text-xs text-white/70">Exam date</label>
                    <input
                      value={newExamDateISO}
                      onChange={(e) => setNewExamDateISO(e.target.value)}
                      className="mt-2 w-full rounded-xl border border-white/10 bg-white/5 px-2 py-2 text-xs text-white outline-none focus:border-white/20 focus:bg-white/10"
                      type="date"
                    />
                  </div>

                  <div>
                    <label className="text-xs text-white/70">What do you need to know? (one line per goal)</label>
                    <textarea
                      value={newGoalsText}
                      onChange={(e) => setNewGoalsText(e.target.value)}
                      placeholder={"• ...\n• ..."}
                      className="mt-2 h-24 w-full resize-none rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white placeholder:text-white/40 outline-none focus:border-white/20 focus:bg-white/10"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={createExam}
                    className="w-full rounded-2xl bg-white px-4 py-3 text-sm font-medium text-[#061427] shadow-lg hover:opacity-90"
                  >
                    Create exam
                  </button>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-auto px-5 pb-5">
              <p className="mb-3 text-xs font-medium text-white/60">Your exams</p>

              {exams.length === 0 ? (
                <div className="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm text-white/60">
                  No exams yet. Create one above.
                </div>
              ) : (
                <div className="space-y-3">
                  {exams.map((e) => {
                    const left = daysLeftFrom(todayISO, e.examDateISO);
                    const minutes = computeMinutesForPlan(e.plan);
                    const risk = riskLabelMinutes(left, minutes.remaining);
                    const workloadMinPerDay = minutes.remaining / Math.max(1, left);
                    const active = e.id === activeExamId;

                    return (
                      <div
                        key={e.id}
                        className={[
                          "rounded-3xl border p-4 shadow-lg transition",
                          active ? "border-white/25 bg-white/10" : "border-white/10 bg-white/5 hover:bg-white/10",
                        ].join(" ")}
                      >
                        <button type="button" onClick={() => setActiveExamId(e.id)} className="w-full text-left">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-white/90">
                                {e.subject || "Exam"}
                              </p>
                              <p className="mt-1 text-xs text-white/60">
                                Exam: <span className="text-white/75">{clampExamDate(todayISO, e.examDateISO)}</span> •{" "}
                                <span className="text-white/75">{left}</span> day(s) left
                              </p>

                              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                                <span className={["rounded-full border px-2 py-0.5", risk.chip, risk.tone].join(" ")}>
                                  Risk: {risk.label}
                                </span>
                                <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-white/70">
                                  Load: {Math.round(workloadMinPerDay)} min/day
                                </span>
                              </div>

                              <p className="mt-2 text-[11px] text-white/50">
                                Settings: {e.minutesPerStudyDay} min/study day • {e.restDaysPerWeek} rest day(s)/week
                              </p>
                            </div>

                            <div className="text-right">
                              <p className="text-xs text-white/60">Remaining</p>
                              <p className="text-sm font-semibold text-white/90">{minutes.remaining} min</p>
                            </div>
                          </div>

                          <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-white"
                              style={{
                                width:
                                  minutes.total === 0
                                    ? "0%"
                                    : `${Math.round(((minutes.total - minutes.remaining) / minutes.total) * 100)}%`,
                              }}
                            />
                          </div>
                        </button>

                        <div className="mt-3 flex gap-2">
                          <button
                            type="button"
                            onClick={() => deleteExam(e.id)}
                            className="flex-1 rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                            title="Delete exam"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="fixed left-4 top-4 z-50 flex items-center gap-2 rounded-2xl border border-white/20 bg-white/15 px-4 py-3 text-sm font-semibold text-white shadow-2xl backdrop-blur hover:bg-white/25"
            aria-label="Open menu"
            title="Open menu"
          >
            <span className="text-lg leading-none">☰</span>
            <span>Menu</span>
          </button>
        )}

        <section className="flex flex-1 flex-col">
          <header className="border-b border-white/10 bg-[#061427]/60 px-6 py-5 backdrop-blur">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs tracking-wider text-white/60">TODAY'S FOCUS</p>
                <h2 className="mt-1 text-2xl font-semibold tracking-tight">What should I do today?</h2>
                <p className="mt-1 text-sm text-white/60">
                  Today: <span className="text-white/75">{todayISO}</span>
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 shadow-lg">
                  {status === "loading" ? (
                    <span className="text-white/60">Checking sign-in…</span>
                  ) : isAuthed ? (
                    <span>
                      Signed in as{" "}
                      <span className="text-white/90">
                        {session?.user?.email ?? session?.user?.name ?? "account"}
                      </span>
                    </span>
                  ) : (
                    <span className="text-white/60">Not signed in</span>
                  )}
                </div>

                {isAuthed ? (
                  <button
                    type="button"
                    onClick={() => signOut()}
                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 shadow-lg hover:bg-white/10"
                  >
                    Sign out
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => signIn("google")}
                    className="rounded-2xl bg-white px-3 py-2 text-xs font-medium text-[#061427] shadow-lg hover:opacity-90"
                  >
                    Sign in
                  </button>
                )}
              </div>

              <div className="w-full md:min-w-[320px] rounded-3xl border border-white/10 bg-white/5 p-4 shadow-2xl">
                <div className="flex items-end justify-between">
                  <p className="text-xs text-white/60">Today's time</p>
                  <p className="text-xs text-white/60">
                    {todayMinutes.done}/{todayMinutes.total} min
                  </p>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-white"
                    style={{
                      width:
                        todayMinutes.total === 0
                          ? "0%"
                          : `${Math.round((todayMinutes.done / todayMinutes.total) * 100)}%`,
                    }}
                  />
                </div>
                <div className="mt-2 flex justify-between text-xs text-white/50">
                  <span>{todayStats.pct}%</span>
                  <span>{todayItems.length === 0 ? "No tasks today" : `${todayMinutes.remaining} min left`}</span>
                </div>
              </div>
            </div>

            {toast ? (
              <div className="mt-4 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/80 shadow-lg">
                {toast}
              </div>
            ) : null}

            {todayAllDone ? (
              <div className="relative mt-4 overflow-hidden rounded-2xl border border-emerald-300/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100 shadow-lg">
                <div className="font-semibold">Nice work!</div>
                <div className="text-emerald-100/80">You're done for today.</div>

                {celebrate ? (
                  <div className="pointer-events-none absolute inset-0">
                    {Array.from({ length: 18 }).map((_, i) => (
                      <span
                        key={i}
                        className="pr_confetti absolute top-0 h-2 w-2 rounded-sm bg-white/80"
                        style={{
                          left: `${(i * 100) / 18}%`,
                          animationDelay: `${(i % 6) * 0.06}s`,
                        }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="mt-5 rounded-3xl border border-white/10 bg-gradient-to-br from-blue-500/10 via-fuchsia-500/5 to-white/5 p-4 shadow-2xl">
              {todayItems.length === 0 ? (
                <p className="text-sm text-white/60">
                  Nothing planned for today yet. Pick an exam and press{" "}
                  <span className="text-white/75">Reset plan</span>.
                </p>
              ) : (
                <div className="space-y-3">
                  {todayItems.map((it) => (
                    <button
                      key={`${it.examId}-${it.taskId}`}
                      type="button"
                      onClick={() => toggleTask(it.examId, it.dateISO, it.taskId)}
                      className="group flex w-full items-start gap-3 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-left hover:bg-white/10"
                    >
                      <span
                        className={[
                          "mt-0.5 inline-flex h-5 w-5 flex-none items-center justify-center rounded border",
                          it.done ? "border-white bg-white" : "border-white/30 bg-transparent",
                        ].join(" ")}
                        aria-hidden="true"
                      >
                        {it.done ? <span className="h-2.5 w-2.5 rounded-sm bg-[#061427]" /> : null}
                      </span>

                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/70">
                            {it.examSubject}
                          </span>
                          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/60">
                            {it.minutes} min
                          </span>
                          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/60">
                            Exam {it.examDateISO}
                          </span>
                        </span>

                        <span className={["mt-1 block text-sm", it.done ? "text-white/50 line-through" : "text-white/90"].join(" ")}>
                          {it.text}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </header>

          <div className="p-6">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs tracking-wider text-white/60">WEEK VIEW</p>
                <h3 className="mt-1 truncate text-2xl font-semibold tracking-tight">
                  {activeExam ? activeExam.subject : "Choose an exam"}
                </h3>
                <p className="mt-1 text-sm text-white/60">
                  {activeExam && safeExamISO
                    ? `Exam: ${safeExamISO} • Days left: ${activeDaysLeft ?? 0}`
                    : "Click an exam in the sidebar."}
                </p>
                {activeExam ? (
                  <p className="mt-2 text-xs text-white/50">
                    Drag & drop locks tasks on a date. Reset plan removes locks.
                  </p>
                ) : null}
              </div>

              {activeExam && activePlanMinutes ? (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  <div className="w-full rounded-3xl border border-white/10 bg-white/5 p-4 shadow-2xl">
                    <div className="flex items-end justify-between">
                      <p className="text-xs text-white/60">Week time (active week)</p>
                      <p className="text-xs text-white/60">
                        {activeWeekMinutes.done}/{activeWeekMinutes.total} min
                      </p>
                    </div>

                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-white"
                        style={{
                          width:
                            activeWeekMinutes.total === 0
                              ? "0%"
                              : `${Math.round((activeWeekMinutes.done / activeWeekMinutes.total) * 100)}%`,
                        }}
                      />
                    </div>

                    <div className="mt-2 flex justify-between text-xs text-white/50">
                      <span>{activeWeekMinutes.remaining} min left</span>
                      <span>{activePlanMinutes.remaining} min total left</span>
                    </div>
                  </div>

                  <div className="w-full rounded-3xl border border-white/10 bg-white/5 p-4 shadow-2xl">
                    <p className="text-xs tracking-wider text-white/60">PLAN SETTINGS</p>

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="text-xs text-white/70">Minutes per study day</label>
                        <select
                          value={activeExam.minutesPerStudyDay}
                          onChange={(e) =>
                            updateExamById(activeExam.id, {
                              minutesPerStudyDay: Number(e.target.value),
                            })
                          }
                          className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                        >
                          {[30, 45, 60, 75, 90].map((m) => (
                            <option key={m} value={m} className="bg-[#061427]">
                              {m} min
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-xs text-white/70">Rest days per week</label>
                        <select
                          value={activeExam.restDaysPerWeek}
                          onChange={(e) =>
                            updateExamById(activeExam.id, {
                              restDaysPerWeek: Number(e.target.value) as 0 | 1 | 2 | 3,
                            })
                          }
                          className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                        >
                          {[0, 1, 2, 3].map((n) => (
                            <option key={n} value={n} className="bg-[#061427]">
                              {n} day{n === 1 ? "" : "s"}
                            </option>
                          ))}
                        </select>
                        <p className="mt-2 text-[11px] text-white/50">1=Sun • 2=Sat+Sun • 3=Wed+Sat+Sun</p>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={resetActivePlan}
                      className="w-full rounded-2xl bg-white px-5 py-3 text-sm font-medium text-[#061427] shadow-lg hover:opacity-90"
                    >
                      Reset plan
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {!activeExam ? (
              <div className="rounded-3xl border border-white/10 bg-white/5 p-8 text-sm text-white/60 shadow-2xl">
                Choose an exam to see the week view.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={goPrevWeek}
                      disabled={!canGoPrevWeek}
                      className={[
                        "rounded-2xl border px-4 py-2 text-sm shadow-lg transition",
                        canGoPrevWeek
                          ? "border-white/10 bg-white/5 text-white/85 hover:bg-white/10"
                          : "cursor-not-allowed border-white/5 bg-white/0 text-white/30",
                      ].join(" ")}
                    >
                      ← Previous week
                    </button>

                    <button
                      type="button"
                      onClick={jumpToThisWeek}
                      className="rounded-2xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/85 shadow-lg hover:bg-white/10"
                    >
                      This week
                    </button>

                    <button
                      type="button"
                      onClick={goNextWeek}
                      disabled={!canGoNextWeek}
                      className={[
                        "rounded-2xl border px-4 py-2 text-sm shadow-lg transition",
                        canGoNextWeek
                          ? "border-white/10 bg-white/5 text-white/85 hover:bg-white/10"
                          : "cursor-not-allowed border-white/5 bg-white/0 text-white/30",
                      ].join(" ")}
                    >
                      Next week →
                    </button>
                  </div>

                  <div
                    className={[
                      "rounded-2xl border px-4 py-2 text-sm shadow-lg",
                      activeWeekContainsExam
                        ? "border-fuchsia-300/25 bg-fuchsia-500/10 text-white/85"
                        : "border-white/10 bg-white/5 text-white/70",
                    ].join(" ")}
                    title={activeWeekContainsExam ? "This week includes the exam" : "Week range"}
                  >
                    {weekLabel(activeExam.currentWeekStartISO)}
                    {activeWeekContainsExam ? " • EXAM WEEK" : ""}
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("plan")}
                    className={[
                      "rounded-2xl border px-4 py-2 text-sm shadow-lg transition",
                      activeTab === "plan"
                        ? "border-white/25 bg-white/10 text-white"
                        : "border-white/10 bg-white/5 text-white/70 hover:bg-white/10",
                    ].join(" ")}
                  >
                    Plan
                  </button>

                  <button
                    type="button"
                    onClick={onClickTabFlashcards}
                    className={[
                      "rounded-2xl border px-4 py-2 text-sm shadow-lg transition",
                      activeTab === "flashcards"
                        ? "border-white/25 bg-white/10 text-white"
                        : "border-white/10 bg-white/5 text-white/70 hover:bg-white/10",
                    ].join(" ")}
                  >
                    Flashcards{" "}
                    {!isPremium ? (
                      <span className="ml-2 rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-white/70">
                        Premium
                      </span>
                    ) : null}
                  </button>
                </div>

                {activeTab === "plan" ? (
                  <div className="rounded-3xl border border-white/10 bg-white/5 shadow-2xl backdrop-blur">
                    {isMobile ? (
                      <div className="flex items-center justify-between gap-2 border-b border-white/15 bg-[#061427]/60 px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setMobileDayIdx((i) => Math.max(0, i - 1))}
                          disabled={mobileSafeIdx === 0}
                          className={[
                            "rounded-2xl border px-3 py-2 text-xs shadow-lg transition",
                            mobileSafeIdx === 0
                              ? "cursor-not-allowed border-white/5 bg-white/0 text-white/30"
                              : "border-white/10 bg-white/5 text-white/85 hover:bg-white/10",
                          ].join(" ")}
                        >
                          ←
                        </button>

                        <div className="text-sm text-white/80">
                          {daysToRender[0] ? formatDayShort(daysToRender[0].dateISO) : ""}
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setMobileDayIdx((i) =>
                              Math.min((activeWeekDays?.length ?? 1) - 1, i + 1)
                            )
                          }
                          disabled={mobileSafeIdx >= (activeWeekDays?.length ?? 1) - 1}
                          className={[
                            "rounded-2xl border px-3 py-2 text-xs shadow-lg transition",
                            mobileSafeIdx >= (activeWeekDays?.length ?? 1) - 1
                              ? "cursor-not-allowed border-white/5 bg-white/0 text-white/30"
                              : "border-white/10 bg-white/5 text-white/85 hover:bg-white/10",
                          ].join(" ")}
                        >
                          →
                        </button>
                      </div>
                    ) : null}

                    <div
                      className={[
                        "grid border-b border-white/15 bg-[#061427]/75 backdrop-blur",
                        isMobile ? "grid-cols-1" : "grid-cols-7",
                      ].join(" ")}
                    >
                      {daysToRender.map((d) => {
                        const today = isToday(d.dateISO);
                        const exam = isExam(d.dateISO);
                        const inRange = dayInActiveRange(d.dateISO);
                        const rest = isRestDay(d.dateISO, activeExam.restDaysPerWeek);
                        const lastStudy = isLastStudyDay(d.dateISO);

                        return (
                          <div
                            key={d.dateISO}
                            className={[
                              "px-4 py-3",
                              today ? "bg-white/10" : "",
                              exam ? "bg-fuchsia-500/10" : "",
                              lastStudy ? "bg-amber-500/10" : "",
                            ].join(" ")}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p
                                className={[
                                  "text-xs font-medium",
                                  today || exam || lastStudy ? "text-white" : "text-white/70",
                                ].join(" ")}
                              >
                                {formatDayShort(d.dateISO)}
                              </p>

                              {rest && inRange ? (
                                <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-white/70">
                                  REST
                                </span>
                              ) : null}

                              {today ? (
                                <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                  TODAY
                                </span>
                              ) : null}

                              {exam && !today ? (
                                <span className="rounded-full bg-fuchsia-200 px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                  EXAM
                                </span>
                              ) : null}

                              {lastStudy && !exam ? (
                                <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                  LAST
                                </span>
                              ) : null}

                              {!inRange ? (
                                <span className="rounded-full border border-white/10 bg-white/0 px-2 py-0.5 text-[10px] font-semibold text-white/40">
                                  —
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div
                      className={["min-h-[420px]", isMobile ? "" : "grid grid-cols-7"].join(" ")}
                      onTouchStart={isMobile ? onTouchStart : undefined}
                      onTouchEnd={isMobile ? onTouchEnd : undefined}
                    >
                      {daysToRender.map((d, idx) => {
                        const inRange = dayInActiveRange(d.dateISO);
                        const today = isToday(d.dateISO);
                        const exam = isExam(d.dateISO);
                        const rest = isRestDay(d.dateISO, activeExam.restDaysPerWeek);
                        const lastStudy = isLastStudyDay(d.dateISO);

                        const cellBg = !inRange
                          ? "bg-white/0 opacity-40"
                          : rest
                          ? "bg-white/0 opacity-70"
                          : exam
                          ? "bg-fuchsia-500/10"
                          : lastStudy
                          ? "bg-amber-500/10"
                          : today
                          ? "bg-white/10"
                          : "bg-white/0";

                        const borderRight = isMobile
                          ? "border-r-0"
                          : idx === 6
                          ? "border-r-0"
                          : "border-r border-white/15";

                        const dayMinutes = computeMinutesForTasks(d.tasks);
                        const dropAllowed = inRange && !rest && !exam && !lastStudy;

                        return (
                          <div
                            key={d.dateISO}
                            className={[borderRight, isMobile ? "p-5" : "p-4", "transition", cellBg].join(" ")}
                            onDragOver={(e) => {
                              if (dropAllowed) e.preventDefault();
                            }}
                            onDrop={(e) => {
                              if (dropAllowed) onDropToDay(e, d.dateISO);
                            }}
                          >
                            {isMobile ? (
                              <div className="mb-4 rounded-3xl border border-white/10 bg-white/5 p-4">
                                <div className="flex items-center justify-between gap-3">
                                  <div>
                                    <p className="text-sm font-semibold text-white">
                                      {formatDayShort(d.dateISO)}
                                    </p>
                                    <p className="mt-1 text-xs text-white/50">
                                      {dayMinutes.total} min planned
                                    </p>
                                  </div>

                                  <div className="flex flex-wrap gap-2">
                                    {today ? (
                                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                        TODAY
                                      </span>
                                    ) : null}
                                    {exam ? (
                                      <span className="rounded-full bg-fuchsia-200 px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                        EXAM
                                      </span>
                                    ) : null}
                                    {lastStudy && !exam ? (
                                      <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold text-[#061427]">
                                        LAST
                                      </span>
                                    ) : null}
                                    {rest && inRange ? (
                                      <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-white/70">
                                        REST
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            ) : null}

                            {!inRange ? (
                              <p className="text-xs text-white/30">Outside plan</p>
                            ) : rest ? (
                              <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
                                <p className="text-xs font-medium text-white/80">Rest day</p>
                                <p className="mt-1 text-xs text-white/60">No study time scheduled.</p>
                              </div>
                            ) : exam ? (
                              <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
                                <p className="text-xs font-medium text-white/80">Exam day</p>
                                <p className="mt-1 text-xs text-white/60">No tasks are planned here.</p>
                              </div>
                            ) : lastStudy ? (
                              <>
                                <div className="rounded-2xl border border-white/10 bg-white/5 p-3">
                                  <p className="text-xs font-medium text-white/80">Last study day</p>
                                  <p className="mt-1 text-xs text-white/60">
                                    Keep this day light. Don’t drag tasks here.
                                  </p>
                                </div>

                                <div className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-3">
                                  <p className="text-xs font-medium text-white/70">
                                    Weak spots (unchecked)
                                  </p>
                                  {weakTopics.length === 0 ? (
                                    <p className="mt-2 text-xs text-white/60">
                                      No weak spots left.
                                    </p>
                                  ) : (
                                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-white/75">
                                      {weakTopics.slice(0, 10).map((w) => (
                                        <li key={w}>{w}</li>
                                      ))}
                                      {weakTopics.length > 10 ? <li>…</li> : null}
                                    </ul>
                                  )}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="mb-3 flex items-center justify-between">
                                  <p className="text-[11px] text-white/60">Time</p>
                                  <p className="text-[11px] text-white/60">
                                    {dayMinutes.total} min{" "}
                                    <span className="text-white/40">
                                      • cap {activeExam.minutesPerStudyDay}
                                    </span>
                                  </p>
                                </div>

                                {d.tasks.length === 0 ? (
                                  <p className="text-xs text-white/40">No tasks</p>
                                ) : (
                                  <ul className="space-y-3">
                                    {d.tasks.map((t0) => {
                                      const t = withMinutes(t0);
                                      const isNote = t.text.trim().startsWith("NOTE:");

                                      return (
                                        <li
                                          key={t.id}
                                          onDragOver={(e) => {
                                            if (dropAllowed && !isNote) e.preventDefault();
                                          }}
                                          onDrop={(e) => {
                                            if (dropAllowed && !isNote) {
                                              onDropBeforeTask(e, d.dateISO, t.id);
                                            }
                                          }}
                                        >
                                          <div
                                            draggable={!isNote}
                                            onDragStart={(e) =>
                                              onDragStartTask(e, {
                                                examId: activeExam.id,
                                                fromDateISO: d.dateISO,
                                                taskId: t.id,
                                              })
                                            }
                                            className={[
                                              "group flex w-full items-start gap-3 rounded-2xl border px-4 py-3 text-left",
                                              isNote
                                                ? "border-fuchsia-200/20 bg-fuchsia-500/10"
                                                : t.lockedByUser
                                                ? "border-amber-200/20 bg-amber-500/10"
                                                : "border-white/10 bg-white/5 hover:bg-white/10",
                                            ].join(" ")}
                                          >
                                            <button
                                              type="button"
                                              onClick={() => {
                                                if (!isNote) toggleTask(activeExam.id, d.dateISO, t.id);
                                              }}
                                              className="mt-0.5 inline-flex h-5 w-5 flex-none items-center justify-center rounded border border-white/30"
                                              aria-label="Toggle done"
                                            >
                                              <span
                                                className={[
                                                  "h-2.5 w-2.5 rounded-sm",
                                                  t.done ? "bg-white" : "bg-transparent",
                                                ].join(" ")}
                                              />
                                            </button>

                                            <span className="min-w-0 flex-1">
                                              <span
                                                className={[
                                                  "block text-sm leading-snug",
                                                  isNote
                                                    ? "text-white/85"
                                                    : t.done
                                                    ? "text-white/50 line-through"
                                                    : "text-white/85",
                                                ].join(" ")}
                                              >
                                                {t.text}
                                              </span>
                                              <span className="mt-1 block text-xs text-white/50">
                                                {t.minutes} min{t.lockedByUser ? " • locked" : ""}
                                              </span>
                                            </span>

                                            {!isNote ? (
                                              <>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    toggleLockTask(activeExam.id, d.dateISO, t.id)
                                                  }
                                                  className="ml-2 rounded-full border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-white/70 hover:bg-white/10"
                                                  title={t.lockedByUser ? "Unlock" : "Lock"}
                                                >
                                                  {t.lockedByUser ? "🔒" : "🔓"}
                                                </button>

                                                {!isMobile ? (
                                                  <span
                                                    className="ml-2 select-none text-[11px] text-white/35"
                                                    title="Drag to move"
                                                  >
                                                    ⠿
                                                  </span>
                                                ) : null}
                                              </>
                                            ) : null}
                                          </div>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-3xl border border-white/10 bg-white/5 p-5 shadow-2xl">
                    {!isPremium ? (
                      <div className="rounded-3xl border border-white/10 bg-white/5 p-6">
                        <p className="text-xs tracking-wider text-white/60">PREMIUM</p>
                        <h4 className="mt-1 text-lg font-semibold text-white/90">
                          Flashcards are locked
                        </h4>
                        <p className="mt-2 text-sm text-white/70">
                          Upgrade to use AI flashcards and Study Mode.
                        </p>

                        <div className="mt-4 flex">
                          <button
                            type="button"
                            onClick={() => {
                              setUpgradeSource("tab_flashcards");
                              setShowUpgrade(true);
                            }}
                            className="w-1/2 rounded-2xl bg-white px-4 py-3 text-sm font-medium text-[#061427] shadow-lg hover:opacity-90"
                          >
                            Upgrade
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {flashView === "study" ? (
                          <div className="rounded-3xl border border-white/10 bg-white/5 p-6">
                            {currentStudyCard ? (
                              <>
                                <div className="flex items-center justify-between gap-3">
                                  <p className="text-sm text-white/70">
                                    Right: {studyStats.right} • Wrong: {studyStats.wrong} • Left:{" "}
                                    {studyQueue.length}
                                  </p>

                                  <button
                                    type="button"
                                    onClick={stopStudyMode}
                                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                                  >
                                    Exit
                                  </button>
                                </div>

                                <div
                                  className="mt-4 cursor-pointer rounded-3xl border border-white/10 bg-white/5 p-6"
                                  onClick={() => setStudyShowBack((v) => !v)}
                                  title="Tap to flip"
                                >
                                  <p className="text-xs text-white/60">
                                    {currentStudyCard.topic} • level {currentStudyCard.difficulty}
                                  </p>

                                  <p className="mt-3 break-words text-lg text-white/90">
                                    {studyShowBack
                                      ? currentStudyCard.back
                                      : currentStudyCard.front}
                                  </p>

                                  <p className="mt-2 text-xs text-white/50">Tap to flip</p>
                                </div>

                                <div className="mt-4 flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => answerStudy("wrong")}
                                    className="flex-1 rounded-2xl border border-rose-300/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-100 hover:bg-rose-500/15"
                                  >
                                    Wrong
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => answerStudy("right")}
                                    className="flex-1 rounded-2xl border border-emerald-300/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100 hover:bg-emerald-500/15"
                                  >
                                    Right
                                  </button>
                                </div>
                              </>
                            ) : (
                              <p className="text-sm text-white/70">Done! 🎉</p>
                            )}
                          </div>
                        ) : (
                          <div className="rounded-3xl border border-white/10 bg-white/5 p-6">
                            <div className="flex flex-wrap items-center gap-3">
                              <button
                                type="button"
                                onClick={startStudyMode}
                                className="rounded-2xl bg-white px-4 py-2 text-sm font-medium text-[#061427] shadow-lg hover:opacity-90"
                              >
                                Study mode
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setUpgradeSource("manage_premium");
                                  setShowUpgrade(true);
                                }}
                                className="rounded-2xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-white/80 hover:bg-white/10"
                              >
                                Manage Premium
                              </button>
                            </div>

                            {aiCards.length > 0 ? (
                              <div className="mt-4 rounded-3xl border border-white/10 bg-white/5 p-4">
                                <p className="text-sm font-semibold text-white/90">
                                  Flashcards (tap to flip)
                                </p>

                                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                  {aiCards.slice(0, 30).map((c, i) => {
                                    const flipped = flippedCards.has(i);
                                    return (
                                      <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => toggleCardFlip(i)}
                                        className="rounded-3xl border border-white/10 bg-[#061427]/30 p-4 text-left shadow-lg hover:bg-[#061427]/45"
                                      >
                                        <p className="text-xs text-white/60">
                                          {c.topic} • level {c.difficulty}
                                        </p>
                                        <p className="mt-2 break-words text-sm font-semibold text-white/90">
                                          {flipped ? c.back : c.front}
                                        </p>
                                        <p className="mt-2 text-[11px] text-white/50">
                                          {flipped ? "Tap for question" : "Tap for answer"}
                                        </p>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            ) : (
                              <p className="mt-4 text-sm text-white/60">
                                No flashcards yet. Create them in Settings.
                              </p>
                            )}
                          </div>
                        )}

                        <div className="mt-5 rounded-3xl border border-white/10 bg-white/5 shadow-2xl">
                          <div className="border-b border-white/10 bg-[#061427]/50 px-5 py-4">
                            <p className="text-xs tracking-wider text-white/60">SETTINGS</p>
                            <p className="mt-1 text-sm text-white/70">
                              Edit exam & create flashcards
                            </p>
                          </div>

                          <div className="p-5">
                            <div className="grid gap-4 lg:grid-cols-12">
                              <div className="lg:col-span-3">
                                <label className="text-xs font-medium text-white/70">Subject</label>
                                <input
                                  value={activeExam.subject}
                                  onChange={(e) =>
                                    updateExamById(activeExam.id, { subject: e.target.value })
                                  }
                                  className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                                  type="text"
                                />
                              </div>

                              <div className="lg:col-span-3">
                                <label className="text-xs font-medium text-white/70">Exam date</label>
                                <input
                                  value={activeExam.examDateISO}
                                  onChange={(e) =>
                                    updateExamById(activeExam.id, { examDateISO: e.target.value })
                                  }
                                  className="mt-2 w-full rounded-xl border border-white/10 bg-white/5 px-2 py-2 text-xs text-white outline-none focus:border-white/20 focus:bg-white/10"
                                  type="date"
                                />
                                <p className="mt-2 text-xs text-white/50">
                                  Changed the date? Press{" "}
                                  <span className="text-white/70">Regenerate</span> to rebuild the
                                  plan.
                                </p>
                              </div>

                              <div className="lg:col-span-3">
                                <label className="text-xs font-medium text-white/70">
                                  Minutes per study day
                                </label>
                                <select
                                  value={activeExam.minutesPerStudyDay}
                                  onChange={(e) =>
                                    updateExamById(activeExam.id, {
                                      minutesPerStudyDay: Number(e.target.value),
                                    })
                                  }
                                  className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                                >
                                  {[30, 45, 60, 75, 90].map((m) => (
                                    <option key={m} value={m} className="bg-[#061427]">
                                      {m} min
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="lg:col-span-3">
                                <label className="text-xs font-medium text-white/70">
                                  Rest days per week
                                </label>
                                <select
                                  value={activeExam.restDaysPerWeek}
                                  onChange={(e) =>
                                    updateExamById(activeExam.id, {
                                      restDaysPerWeek: Number(e.target.value) as 0 | 1 | 2 | 3,
                                    })
                                  }
                                  className="mt-2 w-full rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                                >
                                  {[0, 1, 2, 3].map((n) => (
                                    <option key={n} value={n} className="bg-[#061427]">
                                      {n} rest day{n === 1 ? "" : "s"}
                                    </option>
                                  ))}
                                </select>
                                <p className="mt-2 text-xs text-white/50">
                                  1=Sun • 2=Sat+Sun • 3=Wed+Sat+Sun
                                </p>
                              </div>

                              <div className="lg:col-span-12">
                                <label className="text-xs font-medium text-white/70">
                                  Goals (one line per goal)
                                </label>
                                <textarea
                                  value={activeExam.goalsText}
                                  onChange={(e) =>
                                    updateExamById(activeExam.id, { goalsText: e.target.value })
                                  }
                                  className="mt-2 h-24 w-full resize-none rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none focus:border-white/20 focus:bg-white/10"
                                  placeholder={"• ...\n• ..."}
                                />
                              </div>

                              <div className="lg:col-span-12">
                                <div className="flex flex-wrap items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={generateFlashcards}
                                    disabled={aiLoading}
                                    className="rounded-2xl bg-white px-4 py-3 text-sm font-medium text-[#061427] shadow-lg hover:opacity-90 disabled:opacity-50"
                                  >
                                    {aiLoading ? "Creating..." : "Create flashcards (AI)"}
                                  </button>

                                  {!isPremium ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setUpgradeSource("manage_premium");
                                        setShowUpgrade(true);
                                      }}
                                      className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                                    >
                                      Upgrade for AI
                                    </button>
                                  ) : null}

                                  <button
                                    type="button"
                                    onClick={regenerateActivePlanSmart}
                                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                                  >
                                    Regenerate plan
                                  </button>

                                  {aiCards.length > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAiCards([]);
                                        setFlippedCards(new Set());
                                        setFlashView("list");
                                        setStudyQueue([]);
                                        setStudyShowBack(false);
                                        setStudyStats({ right: 0, wrong: 0 });
                                      }}
                                      className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                                    >
                                      Clear flashcards
                                    </button>
                                  ) : null}

                                  {aiCards.length > 0 ? (
                                    <button
                                      type="button"
                                      onClick={startStudyMode}
                                      className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/80 hover:bg-white/10"
                                    >
                                      Start Study Mode
                                    </button>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            <p className="mt-4 text-xs text-white/50">
                              Drag & drop locks tasks on a date. Exam day and last study day are blocked.
                            </p>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}