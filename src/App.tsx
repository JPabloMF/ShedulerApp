import { useEffect, useState, type CSSProperties } from 'react';

type Severity = 'low' | 'medium' | 'high';
type RepeatUnit = 'week' | 'month' | 'year';
type TimeFilter = 'all' | 'soon' | 'medium' | 'far';
type Tab = 'active' | 'history';

interface Errand {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  severity: Severity;
  notes: string;
  recurring: boolean;
  repeatN: number;
  repeatUnit: RepeatUnit;
}

interface HistoryEntry {
  id: string;
  name: string;
  date: string;
  severity: Severity;
  notes: string;
  recurring: boolean;
  completedOn: string;
}

interface ErrandForm {
  id: string | null;
  name: string;
  date: string;
  severity: Severity;
  notes: string;
  recurring: boolean;
  repeatN: number;
  repeatUnit: RepeatUnit;
}

interface Store {
  errands: Errand[];
  history: HistoryEntry[];
  leadDays: number; // reminder lead time for the calendar export
}

const STORAGE_KEY = 'errands_v2';

// ---- date helpers ----
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function todayStr() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return iso(d);
}
function addDays(str: string, n: number) {
  const d = new Date(str + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return iso(d);
}
function addMonths(str: string, n: number) {
  const d = new Date(str + 'T00:00:00');
  d.setMonth(d.getMonth() + n);
  return iso(d);
}
function addUnit(str: string, n: number, unit: RepeatUnit) {
  return unit === 'week' ? addDays(str, n * 7) : unit === 'year' ? addMonths(str, n * 12) : addMonths(str, n);
}
function daysUntil(str: string) {
  const d = new Date(str + 'T00:00:00');
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}
function fmtDate(str: string) {
  return new Date(str + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function recurLabel(n: number, unit: RepeatUnit) {
  const abbr = { week: 'WK', month: 'MO', year: 'YR' }[unit] || 'MO';
  const single = { week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[unit] || 'MONTHLY';
  return n > 1 ? `↻ EVERY ${n} ${abbr}` : `↻ ${single}`;
}
function recurPhrase(n: number, unit: RepeatUnit) {
  return n > 1 ? `${n} ${unit}s` : unit;
}
function countdownText(days: number) {
  if (days < 0) return Math.abs(days) + 'd overdue';
  if (days === 0) return 'due today';
  if (days === 1) return 'due tomorrow';
  if (days < 14) return 'in ' + days + ' days';
  if (days < 60) return 'in ' + Math.round(days / 7) + ' wk';
  return 'in ' + Math.round(days / 30) + ' mo';
}

function sevLabel(s: Severity) {
  return s === 'high' ? 'High' : s === 'low' ? 'Low' : 'Medium';
}
function sevStyle(s: Severity): CSSProperties {
  const base: CSSProperties = {
    fontSize: '9.5px',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    borderRadius: '4px',
    padding: '2px 6px',
    border: '1px solid',
  };
  if (s === 'high') return { ...base, color: '#f0a49d', background: 'rgba(150,60,55,0.24)', borderColor: 'rgba(200,90,85,0.4)' };
  if (s === 'low') return { ...base, color: '#9aa1ac', background: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.13)' };
  return { ...base, color: '#e6c778', background: 'rgba(160,120,40,0.22)', borderColor: 'rgba(200,160,70,0.36)' };
}

// ---- color scale (green far -> red near), dark theme ----
function hueFor(days: number, span: number) {
  const t = Math.max(0, Math.min(span, days)) / span;
  return 8 + t * (142 - 8);
}
const accentFor = (days: number, span: number) => `hsl(${Math.round(hueFor(days, span))} 62% 56%)`; // border + bar (vivid)
const cardBgFor = (days: number, span: number) => `hsl(${Math.round(hueFor(days, span))} 34% 12%)`; // lighter tinted fill
const chipBgFor = (days: number, span: number) => `hsl(${Math.round(hueFor(days, span))} 38% 20%)`;
const chipTextFor = (days: number, span: number) => `hsl(${Math.round(hueFor(days, span))} 72% 76%)`;

const MONO = "'IBM Plex Mono', monospace";

const ALARM_HOUR = 9; // alarms fire 09:00 local
const DEFAULT_LEAD = 3;
const RRULE_FREQ: Record<RepeatUnit, string> = { week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };

const clampLead = (n: number) => Math.min(60, Math.max(0, Math.round(n) || 0));

function normalize(e: Errand): Errand {
  return e.recurring ? { ...e, repeatN: e.repeatN || 1, repeatUnit: e.repeatUnit || 'month' } : e;
}

function loadStore(): Store {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (data && Array.isArray(data.errands)) {
      return {
        errands: data.errands.map(normalize),
        history: data.history || [],
        leadDays: typeof data.leadDays === 'number' ? clampLead(data.leadDays) : DEFAULT_LEAD,
      };
    }
  } catch {
    /* corrupted storage falls through to empty */
  }
  return { errands: [], history: [], leadDays: DEFAULT_LEAD };
}

// ---- import / export ----
// JSON is the lossless migration format and the only one we read back in.
// CSV is export-only: spreadsheet apps rewrite YYYY-MM-DD into locale formats
// on save, and M/D vs D/M is unrecoverable, so re-importing one would corrupt dates.
const EXPORT_VERSION = 1;
const EXPORT_APP = 'errand-scheduler';
const SEVERITIES = ['low', 'medium', 'high'] as const;
const UNITS = ['week', 'month', 'year'] as const;

type Raw = Record<string, unknown>;

const asText = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

function isDateStr(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00');
  return !Number.isNaN(d.getTime()) && iso(d) === v; // rejects 2026-02-31 and friends
}

function coerceErrand(raw: unknown): Errand | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const name = asText(r.name).trim();
  if (!name || !isDateStr(r.date)) return null; // name + valid due date are the minimum
  return {
    id: uid(),
    name,
    date: r.date,
    severity: oneOf(r.severity, SEVERITIES, 'medium'),
    notes: asText(r.notes),
    recurring: r.recurring === true,
    repeatN: Math.max(1, Math.round(Number(r.repeatN)) || 1),
    repeatUnit: oneOf(r.repeatUnit, UNITS, 'month'),
  };
}

function coerceHistory(raw: unknown): HistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const name = asText(r.name).trim();
  if (!name || !isDateStr(r.date)) return null;
  return {
    id: uid(),
    name,
    date: r.date,
    severity: oneOf(r.severity, SEVERITIES, 'medium'),
    notes: asText(r.notes),
    recurring: r.recurring === true,
    completedOn: isDateStr(r.completedOn) ? r.completedOn : todayStr(),
  };
}

interface ImportPayload {
  errands: Errand[];
  history: HistoryEntry[];
  skipped: number;
  leadDays: number | null; // null when the file carries no setting
}

// Accepts both our wrapped export envelope and a bare { errands, history }
// dump, so a hand-copied localStorage value also imports cleanly.
function parseImport(text: string): ImportPayload {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!data || typeof data !== 'object') throw new Error('That file does not contain errand data.');
  const root = data as Raw;
  if (!Array.isArray(root.errands)) throw new Error('That file has no "errands" list — is it an Errands backup?');

  let skipped = 0;
  const errands: Errand[] = [];
  for (const row of root.errands) {
    const e = coerceErrand(row);
    if (e) errands.push(e);
    else skipped++;
  }
  const history: HistoryEntry[] = [];
  for (const row of Array.isArray(root.history) ? root.history : []) {
    const h = coerceHistory(row);
    if (h) history.push(h);
    else skipped++;
  }
  return {
    errands,
    history,
    skipped,
    leadDays: typeof root.leadDays === 'number' ? clampLead(root.leadDays) : null,
  };
}

const csvCell = (v: string | number | boolean) => {
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

function toCsv(store: Store) {
  const head = ['list', 'name', 'date', 'severity', 'notes', 'recurring', 'repeatN', 'repeatUnit', 'completedOn'];
  const rows = [
    ...store.errands.map((e) => ['active', e.name, e.date, e.severity, e.notes, e.recurring, e.repeatN, e.repeatUnit, '']),
    ...store.history.map((h) => ['history', h.name, h.date, h.severity, h.notes, h.recurring, '', '', h.completedOn]),
  ];
  // Leading BOM so Excel detects UTF-8 instead of mangling accented characters.
  return '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ---- calendar (.ics) ----
// iOS has no API to schedule a local notification for a future date, and real
// web push needs a server. Handing the schedule to Apple Calendar instead gets
// reliable alerts with the app closed, and recurrence keeps firing without re-export.
const icsText = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

const icsStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// RFC 5545 caps lines at 75 octets (UTF-8 bytes, not chars). Fold on code-point
// boundaries so accented letters and emoji are never split mid-sequence.
const utf8Len = (ch: string) => {
  const c = ch.codePointAt(0)!;
  return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
};
function fold(line: string) {
  const parts: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = utf8Len(ch);
    const limit = parts.length ? 74 : 75; // continuation lines spend one octet on the leading space
    if (bytes + n > limit) {
      parts.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

// Offset from the event's midnight start back to ALARM_HOUR, `leadDays` earlier.
// leadDays 3 -> -P2DT15H (09:00 three days before). Null when it would land past the due alarm.
function leadTrigger(leadDays: number) {
  const hours = leadDays * 24 - ALARM_HOUR;
  if (hours <= 0) return null;
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  return '-P' + (d ? d + 'D' : '') + (h ? 'T' + h + 'H' : '');
}

function buildIcs(errands: Errand[], leadDays: number) {
  const now = new Date();
  const stamp = icsStamp(now);
  const seq = Math.floor(now.getTime() / 1000); // monotonic, so a re-import supersedes the old event
  const lead = leadTrigger(leadDays);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//errand-scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Errands',
  ];
  for (const e of errands) {
    lines.push('BEGIN:VEVENT');
    lines.push('UID:' + e.id + '@errand-scheduler'); // stable per errand -> updates, never duplicates
    lines.push('DTSTAMP:' + stamp);
    lines.push('SEQUENCE:' + seq);
    lines.push('SUMMARY:' + icsText(e.name));
    if (e.notes.trim()) lines.push('DESCRIPTION:' + icsText(e.notes));
    lines.push('DTSTART;VALUE=DATE:' + e.date.replace(/-/g, ''));
    lines.push('DTEND;VALUE=DATE:' + addDays(e.date, 1).replace(/-/g, '')); // all-day, end exclusive
    lines.push('TRANSP:TRANSPARENT'); // don't show as busy
    lines.push('CATEGORIES:' + sevLabel(e.severity).toUpperCase());
    if (e.recurring) lines.push(`RRULE:FREQ=${RRULE_FREQ[e.repeatUnit]};INTERVAL=${Math.max(1, e.repeatN)}`);
    if (lead) {
      const when = leadDays === 1 ? 'tomorrow' : `in ${leadDays} days`;
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(`${e.name} — due ${when}`), 'TRIGGER:' + lead, 'END:VALARM');
    }
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(`${e.name} — due today`), `TRIGGER:PT${ALARM_HOUR}H`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function download(filename: string, mime: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in Safari before it starts.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const isIOS = () =>
  /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS reports as a Mac

// On iOS a `download` link drops the .ics into Files, leaving the user to dig it out.
// Navigating to the calendar file instead makes Safari show its "Add All to Calendar" sheet.
function openCalendarFile(filename: string, text: string) {
  const mime = 'text/calendar;charset=utf-8';
  if (!isIOS()) {
    download(filename, mime, text);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

interface AppProps {
  colorSpanDays?: number;
  showNotes?: boolean;
}

export default function App({ colorSpanDays = 45, showNotes = true }: AppProps) {
  const [store, setStore] = useState<Store>(loadStore);
  const [tab, setTab] = useState<Tab>('active');
  const [search, setSearch] = useState('');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [form, setForm] = useState<ErrandForm | null>(null);
  const [dataSheet, setDataSheet] = useState(false);
  const [staged, setStaged] = useState<(ImportPayload & { fileName: string }) | null>(null);
  const [dataMsg, setDataMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [armReplace, setArmReplace] = useState(false);

  const { errands, history, leadDays } = store;
  const span = colorSpanDays;

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      /* storage unavailable */
    }
  }, [store]);

  // urgency buckets, relative to the color-scale span
  function timeBucket(days: number): TimeFilter {
    if (days <= Math.round(span / 5)) return 'soon'; // overdue → ~1/5 of span (red/orange)
    if (days <= Math.round(span / 2)) return 'medium'; // up to half the span (yellow)
    return 'far'; // beyond that (green)
  }
  function matches(name: string, notes: string, days: number | null) {
    const q = search.trim().toLowerCase();
    const okQ = !q || (name + ' ' + (notes || '')).toLowerCase().includes(q);
    const okT = timeFilter === 'all' || (days === null ? true : timeBucket(days) === timeFilter);
    return okQ && okT;
  }

  const setField = <K extends keyof ErrandForm>(k: K, v: ErrandForm[K]) =>
    setForm((f) => (f ? { ...f, [k]: v } : f));

  const openNew = () =>
    setForm({ id: null, name: '', date: addDays(todayStr(), 7), severity: 'medium', notes: '', recurring: false, repeatN: 1, repeatUnit: 'month' });
  const openEdit = (id: string) => {
    const e = errands.find((x) => x.id === id);
    if (e) setForm({ ...e });
  };
  const closeForm = () => setForm(null);

  const saveForm = () => {
    if (!form || !form.name.trim() || !form.date) return;
    const fields = {
      name: form.name.trim(),
      date: form.date,
      severity: form.severity,
      notes: form.notes,
      recurring: form.recurring,
      repeatN: form.repeatN || 1,
      repeatUnit: form.repeatUnit || 'month',
    };
    const id = form.id;
    setStore((s) => ({
      ...s,
      errands: id
        ? s.errands.map((x) => (x.id === id ? { ...x, ...fields } : x))
        : [...s.errands, { id: uid(), ...fields }],
    }));
    setForm(null);
  };
  const deleteFromForm = () => {
    const id = form?.id;
    if (!id) return;
    setStore((s) => ({ ...s, errands: s.errands.filter((x) => x.id !== id) }));
    setForm(null);
  };

  const markDone = (id: string) => {
    setStore((s) => {
      const e = s.errands.find((x) => x.id === id);
      if (!e) return s;
      const entry: HistoryEntry = {
        id: uid(),
        name: e.name,
        date: e.date,
        severity: e.severity,
        notes: e.notes,
        recurring: e.recurring,
        completedOn: todayStr(),
      };
      let errandsNext: Errand[];
      if (e.recurring) {
        const n = e.repeatN || 1;
        const unit = e.repeatUnit || 'month';
        let nd = addUnit(e.date, n, unit);
        while (daysUntil(nd) < 0) nd = addUnit(nd, n, unit);
        errandsNext = s.errands.map((x) => (x.id === id ? { ...x, date: nd } : x));
      } else {
        errandsNext = s.errands.filter((x) => x.id !== id);
      }
      return { ...s, errands: errandsNext, history: [entry, ...s.history] };
    });
  };

  const restore = (entryId: string) => {
    setStore((s) => {
      const en = s.history.find((x) => x.id === entryId);
      if (!en) return s;
      return {
        ...s,
        errands: [
          ...s.errands,
          { id: uid(), name: en.name, date: en.date, severity: en.severity, notes: en.notes, recurring: en.recurring, repeatN: 1, repeatUnit: 'month' },
        ],
        history: s.history.filter((x) => x.id !== entryId),
      };
    });
  };
  const clearHistory = (entryId: string) =>
    setStore((s) => ({ ...s, history: s.history.filter((x) => x.id !== entryId) }));

  // ---- data transfer ----
  const closeDataSheet = () => {
    setDataSheet(false);
    setStaged(null);
    setDataMsg(null);
    setArmReplace(false);
  };

  const exportJson = () => {
    const payload = {
      app: EXPORT_APP,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      leadDays: store.leadDays,
      errands,
      history,
    };
    download(`errands-${todayStr()}.json`, 'application/json', JSON.stringify(payload, null, 2));
    setDataMsg({ bad: false, text: `Saved ${errands.length} active and ${history.length} completed errands.` });
  };

  const exportCsv = () => {
    download(`errands-${todayStr()}.csv`, 'text/csv;charset=utf-8', toCsv(store));
    setDataMsg({ bad: false, text: 'CSV saved — for viewing only, import it back as JSON.' });
  };

  const pickFile = (file: File | null) => {
    if (!file) return;
    setDataMsg(null);
    setArmReplace(false);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseImport(String(reader.result ?? ''));
        if (!parsed.errands.length && !parsed.history.length) {
          setStaged(null);
          setDataMsg({ bad: true, text: 'No usable errands found in that file.' });
          return;
        }
        setStaged({ ...parsed, fileName: file.name });
      } catch (err) {
        setStaged(null);
        setDataMsg({ bad: true, text: err instanceof Error ? err.message : 'Could not read that file.' });
      }
    };
    reader.onerror = () => {
      setStaged(null);
      setDataMsg({ bad: true, text: 'Could not read that file.' });
    };
    reader.readAsText(file);
  };

  const applyImport = (mode: 'merge' | 'replace') => {
    if (!staged) return;
    setStore((s) => {
      if (mode === 'replace') return { errands: staged.errands, history: staged.history, leadDays: staged.leadDays ?? s.leadDays };
      const seenE = new Set(s.errands.map((e) => e.name + '|' + e.date));
      const seenH = new Set(s.history.map((h) => h.name + '|' + h.date + '|' + h.completedOn));
      return {
        ...s,
        errands: [...s.errands, ...staged.errands.filter((e) => !seenE.has(e.name + '|' + e.date))],
        history: [...s.history, ...staged.history.filter((h) => !seenH.has(h.name + '|' + h.date + '|' + h.completedOn))],
      };
    });
    const skippedNote = staged.skipped ? ` ${staged.skipped} unreadable row${staged.skipped === 1 ? '' : 's'} ignored.` : '';
    setDataMsg({
      bad: false,
      text: (mode === 'replace' ? 'Replaced your data with ' : 'Merged in ') + `${staged.errands.length} active and ${staged.history.length} completed.` + skippedNote,
    });
    setStaged(null);
    setArmReplace(false);
  };

  const setLeadDays = (n: number) => setStore((s) => ({ ...s, leadDays: clampLead(n) }));

  const exportIcs = () => {
    if (!errands.length) {
      setDataMsg({ bad: true, text: 'Nothing to put on the calendar yet.' });
      return;
    }
    openCalendarFile(`errands-${todayStr()}.ics`, buildIcs(errands, leadDays));
    const count = `${errands.length} errand${errands.length === 1 ? '' : 's'}`;
    setDataMsg({
      bad: false,
      text:
        (isIOS()
          ? `Calendar file with ${count} opened — tap "Add All" to put them in Apple Calendar, `
          : `Calendar file with ${count} saved. Open it on your iPhone to add them to Apple Calendar, `) +
        (leadDays > 0 ? `with alerts at 9am, ${leadDays} day${leadDays === 1 ? '' : 's'} ahead and again on the due day.` : 'with an alert at 9am on the due day.'),
    });
  };

  // ---- derived views ----
  const activeItems = errands
    .map((e) => ({ e, days: daysUntil(e.date) }))
    .filter(({ e, days }) => matches(e.name, e.notes, days))
    .sort((a, b) => a.days - b.days);

  const historyItems = history
    .filter((h) => matches(h.name, h.notes, null))
    .slice()
    .sort((a, b) => (a.completedOn < b.completedOn ? 1 : -1));

  const canSave = !!(form && form.name.trim() && form.date);

  const tabBtn = (on: boolean): CSSProperties => ({
    padding: '4px 2px 14px',
    fontSize: '15px',
    fontWeight: 600,
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: on ? '#eef1f5' : '#7a828f',
    borderBottom: '2px solid ' + (on ? '#e7eaef' : 'transparent'),
    marginBottom: '-1px',
  });
  const sevBtn = (val: Severity): CSSProperties => {
    const on = form?.severity === val;
    return {
      flex: 1,
      padding: '11px 0',
      fontSize: '13px',
      fontWeight: 600,
      cursor: 'pointer',
      borderRadius: '9px',
      border: '1px solid ' + (on ? '#e7eaef' : '#2a323d'),
      background: on ? '#e7eaef' : '#0e1116',
      color: on ? '#0e1116' : '#98a0ac',
    };
  };
  const unitBtn = (u: RepeatUnit): CSSProperties => {
    const on = form?.repeatUnit === u;
    return {
      flex: 1,
      padding: '9px 0',
      fontSize: '12.5px',
      fontWeight: 600,
      cursor: 'pointer',
      borderRadius: '8px',
      border: '1px solid ' + (on ? '#e7eaef' : '#2a323d'),
      background: on ? '#e7eaef' : '#0e1116',
      color: on ? '#0e1116' : '#98a0ac',
    };
  };
  const chipStyleFor = (key: TimeFilter): CSSProperties => {
    const on = timeFilter === key;
    return {
      flexShrink: 0,
      display: 'flex',
      alignItems: 'center',
      gap: '7px',
      fontSize: '12.5px',
      fontWeight: 500,
      cursor: 'pointer',
      padding: '7px 14px',
      borderRadius: '20px',
      border: '1px solid ' + (on ? '#e7eaef' : '#2a323d'),
      background: on ? '#e7eaef' : '#171c23',
      color: on ? '#0e1116' : '#98a0ac',
    };
  };

  const filterChips: { key: TimeFilter; label: string; dot: string | null }[] = [
    { key: 'all', label: 'All', dot: null },
    { key: 'soon', label: 'Soon', dot: accentFor(0, span) },
    { key: 'medium', label: 'Upcoming', dot: accentFor(Math.round(span / 2.5), span) },
    { key: 'far', label: 'Far off', dot: accentFor(span, span) },
  ];

  const dataBtn = (primary: boolean): CSSProperties => ({
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: '11px 10px',
    fontSize: '13.5px',
    fontWeight: 600,
    lineHeight: 1.25,
    cursor: 'pointer',
    borderRadius: '10px',
    border: '1px solid ' + (primary ? '#e7eaef' : '#2a323d'),
    background: primary ? '#e7eaef' : '#0e1116',
    color: primary ? '#0e1116' : '#cfd4db',
  });
  const dataBtnHint: CSSProperties = {
    fontSize: '10.5px',
    fontWeight: 400,
    opacity: 0.68,
  };

  const labelStyle: CSSProperties = {
    display: 'block',
    fontSize: '11px',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: '#7a828f',
    marginBottom: '7px',
  };

  const emptyHint = search || timeFilter !== 'all' ? 'try clearing the search or filter' : 'tap + to add one';

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#0e1116' }}>
      <div style={{ width: '100%', maxWidth: '480px', margin: '0 auto', flex: 1, display: 'flex', flexDirection: 'column', position: 'relative' }}>
        <header
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 20,
            background: 'rgba(16,20,26,0.92)',
            backdropFilter: 'blur(8px)',
            borderBottom: '1px solid #232a34',
            padding: '14px 16px 0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '12px' }}>
            <span style={{ fontSize: '18px', fontWeight: 700, letterSpacing: '-0.02em' }}>Errands</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontFamily: MONO, fontSize: '11px', color: '#7a828f' }}>{errands.length} scheduled</span>
              <button
                onClick={() => setDataSheet(true)}
                title="Backup & restore"
                style={{
                  width: '30px',
                  height: '30px',
                  display: 'grid',
                  placeItems: 'center',
                  borderRadius: '9px',
                  border: '1px solid #2a323d',
                  background: '#171c23',
                  color: '#98a0ac',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {/* opposing arrows over a tray: export down / import up */}
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4.5 1.8v5.4M2.5 5.4l2 2 2-2" />
                  <path d="M11.5 7.2V1.8M9.5 3.8l2-2 2 2" />
                  <path d="M1.8 10.2h12.4v3.2a.8.8 0 0 1-.8.8H2.6a.8.8 0 0 1-.8-.8z" />
                </svg>
              </button>
            </div>
          </div>
          <div style={{ position: 'relative', marginBottom: '12px' }}>
            <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#656d7a', fontSize: '15px' }}>⌕</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search errands…"
              style={{ width: '100%', padding: '11px 12px 11px 32px', fontSize: '14px', border: '1px solid #2a323d', borderRadius: '10px', background: '#171c23' }}
            />
          </div>
          <div style={{ display: 'flex', gap: '20px' }}>
            <button onClick={() => setTab('active')} style={tabBtn(tab === 'active')}>
              Active <span style={{ fontFamily: MONO, fontSize: '11px', opacity: 0.6 }}>{errands.length}</span>
            </button>
            <button onClick={() => setTab('history')} style={tabBtn(tab === 'history')}>
              History <span style={{ fontFamily: MONO, fontSize: '11px', opacity: 0.6 }}>{history.length}</span>
            </button>
          </div>
        </header>

        <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', padding: '12px 16px', WebkitOverflowScrolling: 'touch' }}>
          {filterChips.map((c) => (
            <button key={c.key} onClick={() => setTimeFilter(c.key)} style={chipStyleFor(c.key)}>
              {c.dot && <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: c.dot, flexShrink: 0 }} />}
              {c.label}
            </button>
          ))}
        </div>

        <main style={{ flex: 1, padding: '0 16px 110px' }}>
          {tab === 'active' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {activeItems.map(({ e, days }) => {
                const accent = accentFor(days, span);
                return (
                  <div
                    key={e.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '12px',
                      padding: '14px',
                      background: cardBgFor(days, span),
                      border: '1px solid ' + accent,
                      borderLeft: '5px solid ' + accent,
                      borderRadius: '13px',
                    }}
                  >
                    <button
                      onClick={(ev) => {
                        ev.stopPropagation();
                        markDone(e.id);
                      }}
                      title="Mark done"
                      style={{
                        width: '24px',
                        height: '24px',
                        flexShrink: 0,
                        marginTop: '1px',
                        borderRadius: '50%',
                        border: '2px solid ' + accent,
                        background: 'transparent',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                    <div onClick={() => openEdit(e.id)} style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '15px', fontWeight: 600, letterSpacing: '-0.01em', color: '#eef1f5' }}>{e.name}</span>
                        <span style={sevStyle(e.severity)}>{sevLabel(e.severity)}</span>
                        {e.recurring && (
                          <span
                            style={{
                              fontFamily: MONO,
                              fontSize: '9.5px',
                              fontWeight: 500,
                              color: '#8a919c',
                              background: 'rgba(255,255,255,0.06)',
                              borderRadius: '4px',
                              padding: '2px 6px',
                              letterSpacing: '0.03em',
                            }}
                          >
                            {recurLabel(e.repeatN || 1, e.repeatUnit || 'month')}
                          </span>
                        )}
                      </div>
                      {showNotes && !!e.notes.trim() && (
                        <div style={{ fontSize: '13px', color: '#98a0ac', marginTop: '3px', lineHeight: 1.4 }}>{e.notes}</div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                        <span
                          style={{
                            fontFamily: MONO,
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: chipTextFor(days, span),
                            background: chipBgFor(days, span),
                            borderRadius: '6px',
                            padding: '3px 8px',
                          }}
                        >
                          {countdownText(days)}
                        </span>
                        <span style={{ fontFamily: MONO, fontSize: '11.5px', color: '#7a828f' }}>{fmtDate(e.date)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
              {activeItems.length === 0 && (
                <div style={{ textAlign: 'center', padding: '64px 20px', color: '#656d7a' }}>
                  <div style={{ fontSize: '14px', marginBottom: '4px', color: '#8a919c' }}>No errands here.</div>
                  <div style={{ fontFamily: MONO, fontSize: '12px' }}>{emptyHint}</div>
                </div>
              )}
            </div>
          )}

          {tab === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {historyItems.map((h) => (
                <div
                  key={h.id}
                  style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 14px', background: '#151a21', border: '1px solid #232a34', borderRadius: '12px' }}
                >
                  <span style={{ width: '22px', height: '22px', borderRadius: '50%', background: '#2a323d', color: '#8a919c', display: 'grid', placeItems: 'center', fontSize: '12px', flexShrink: 0 }}>
                    ✓
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '14px', fontWeight: 500, color: '#8a919c', textDecoration: 'line-through', textDecorationColor: '#414954' }}>{h.name}</span>
                      <span style={sevStyle(h.severity)}>{sevLabel(h.severity)}</span>
                    </div>
                    <div style={{ fontFamily: MONO, fontSize: '11px', color: '#656d7a', marginTop: '4px' }}>done {fmtDate(h.completedOn)}</div>
                  </div>
                  {!h.recurring && (
                    <button
                      onClick={() => restore(h.id)}
                      style={{ fontSize: '12px', color: '#7fb0f0', background: 'transparent', border: '1px solid #34435a', borderRadius: '7px', padding: '7px 11px', cursor: 'pointer' }}
                    >
                      Restore
                    </button>
                  )}
                  <button
                    onClick={() => clearHistory(h.id)}
                    title="Remove"
                    style={{
                      width: '32px',
                      height: '32px',
                      display: 'grid',
                      placeItems: 'center',
                      border: 'none',
                      borderRadius: '7px',
                      background: 'transparent',
                      color: '#656d7a',
                      cursor: 'pointer',
                      fontSize: '17px',
                      flexShrink: 0,
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
              {historyItems.length === 0 && (
                <div style={{ textAlign: 'center', padding: '64px 20px', color: '#656d7a', fontSize: '14px' }}>No completed errands yet.</div>
              )}
            </div>
          )}
        </main>

        <button
          onClick={openNew}
          title="New errand"
          style={{
            position: 'fixed',
            bottom: '22px',
            right: 'max(16px, calc(50% - 240px + 16px))',
            zIndex: 30,
            width: '56px',
            height: '56px',
            borderRadius: '18px',
            background: '#e7eaef',
            color: '#0e1116',
            border: 'none',
            boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            fontSize: '28px',
            fontWeight: 400,
            lineHeight: 1,
            cursor: 'pointer',
            display: 'grid',
            placeItems: 'center',
          }}
        >
          +
        </button>

        {form && (
          <div
            onClick={closeForm}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(6,8,11,0.6)',
              zIndex: 50,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              animation: 'fadeIn 0.15s ease',
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: '480px',
                background: '#151a21',
                borderTop: '1px solid #2a323d',
                borderRadius: '20px 20px 0 0',
                boxShadow: '0 -12px 40px rgba(0,0,0,0.5)',
                animation: 'sheetUp 0.24s cubic-bezier(0.2,0.8,0.2,1)',
                maxHeight: '92vh',
                overflowY: 'auto',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0 2px' }}>
                <div style={{ width: '38px', height: '4px', borderRadius: '2px', background: '#333c48' }} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 18px 14px' }}>
                <span style={{ fontSize: '16px', fontWeight: 700 }}>{form.id ? 'Edit errand' : 'New errand'}</span>
                <button onClick={closeForm} style={{ width: '32px', height: '32px', border: 'none', background: 'transparent', color: '#7a828f', fontSize: '20px', cursor: 'pointer' }}>
                  ×
                </button>
              </div>
              <div style={{ padding: '0 18px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label style={labelStyle}>Errand name</label>
                  <input
                    value={form.name}
                    onChange={(e) => setField('name', e.target.value)}
                    placeholder="e.g. Pay rent"
                    style={{ width: '100%', padding: '12px 13px', fontSize: '15px', border: '1px solid #2a323d', borderRadius: '10px', background: '#0e1116' }}
                  />
                </div>
                <div>
                  <label style={labelStyle}>Due date</label>
                  <input
                    type="date"
                    value={form.date}
                    onChange={(e) => setField('date', e.target.value)}
                    style={{ width: '100%', padding: '11px 13px', fontSize: '15px', fontFamily: MONO, border: '1px solid #2a323d', borderRadius: '10px', background: '#0e1116' }}
                  />
                </div>
                <div>
                  <label style={labelStyle}>Severity</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={() => setField('severity', 'low')} style={sevBtn('low')}>Low</button>
                    <button onClick={() => setField('severity', 'medium')} style={sevBtn('medium')}>Medium</button>
                    <button onClick={() => setField('severity', 'high')} style={sevBtn('high')}>High</button>
                  </div>
                </div>
                <div>
                  <label style={labelStyle}>Notes</label>
                  <textarea
                    value={form.notes}
                    onChange={(e) => setField('notes', e.target.value)}
                    placeholder="Optional details…"
                    rows={3}
                    style={{ width: '100%', padding: '11px 13px', fontSize: '14px', border: '1px solid #2a323d', borderRadius: '10px', background: '#0e1116', resize: 'vertical', lineHeight: 1.5 }}
                  />
                </div>
                <div>
                  <button
                    onClick={() => setField('recurring', !form.recurring)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '11px',
                      width: '100%',
                      fontSize: '14px',
                      fontWeight: 600,
                      color: '#cfd4db',
                      background: '#0e1116',
                      border: '1px solid #2a323d',
                      borderRadius: '10px',
                      padding: '12px 13px',
                      cursor: 'pointer',
                      lineHeight: 1.35,
                    }}
                  >
                    <span
                      style={{
                        width: '20px',
                        height: '20px',
                        flexShrink: 0,
                        display: 'grid',
                        placeItems: 'center',
                        borderRadius: '6px',
                        fontSize: '13px',
                        color: '#0e1116',
                        border: '1px solid ' + (form.recurring ? '#e7eaef' : '#3a434f'),
                        background: form.recurring ? '#e7eaef' : 'transparent',
                      }}
                    >
                      {form.recurring ? '✓' : ''}
                    </span>
                    <span style={{ textAlign: 'left' }}>
                      Repeating errand
                      <br />
                      <span style={{ color: '#7a828f', fontWeight: 400, fontSize: '12px' }}>
                        {form.recurring
                          ? 'reschedules every ' + recurPhrase(form.repeatN || 1, form.repeatUnit || 'month') + ' when marked done'
                          : 'one-time errand'}
                      </span>
                    </span>
                  </button>
                  {form.recurring && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '10px' }}>
                      <span style={{ fontSize: '13px', color: '#98a0ac', flexShrink: 0 }}>Every</span>
                      <input
                        type="number"
                        min={1}
                        value={form.repeatN}
                        onChange={(e) => setField('repeatN', Math.max(1, parseInt(e.target.value, 10) || 1))}
                        style={{
                          width: '56px',
                          padding: '9px 8px',
                          fontSize: '14px',
                          fontFamily: MONO,
                          textAlign: 'center',
                          border: '1px solid #2a323d',
                          borderRadius: '9px',
                          background: '#0e1116',
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ display: 'flex', gap: '6px', flex: 1 }}>
                        <button onClick={() => setField('repeatUnit', 'week')} style={unitBtn('week')}>Weeks</button>
                        <button onClick={() => setField('repeatUnit', 'month')} style={unitBtn('month')}>Months</button>
                        <button onClick={() => setField('repeatUnit', 'year')} style={unitBtn('year')}>Years</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '18px',
                  marginTop: '16px',
                  borderTop: '1px solid #232a34',
                  background: '#12161c',
                  position: 'sticky',
                  bottom: 0,
                }}
              >
                {form.id && (
                  <button
                    onClick={deleteFromForm}
                    style={{ fontSize: '14px', color: '#ef8f87', background: 'transparent', border: '1px solid #4a2f2c', borderRadius: '9px', padding: '12px 14px', cursor: 'pointer' }}
                  >
                    Delete
                  </button>
                )}
                <button
                  onClick={saveForm}
                  style={{
                    flex: 1,
                    fontSize: '14px',
                    fontWeight: 600,
                    color: '#0e1116',
                    background: canSave ? '#e7eaef' : '#3a434f',
                    border: 'none',
                    borderRadius: '9px',
                    padding: '13px',
                    cursor: canSave ? 'pointer' : 'not-allowed',
                  }}
                >
                  Save errand
                </button>
              </div>
            </div>
          </div>
        )}

        {dataSheet && (
          <div
            onClick={closeDataSheet}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(6,8,11,0.6)',
              zIndex: 50,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              animation: 'fadeIn 0.15s ease',
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: '480px',
                background: '#151a21',
                borderTop: '1px solid #2a323d',
                borderRadius: '20px 20px 0 0',
                boxShadow: '0 -12px 40px rgba(0,0,0,0.5)',
                animation: 'sheetUp 0.24s cubic-bezier(0.2,0.8,0.2,1)',
                maxHeight: '92vh',
                overflowY: 'auto',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0 2px' }}>
                <div style={{ width: '38px', height: '4px', borderRadius: '2px', background: '#333c48' }} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 18px 14px' }}>
                <span style={{ fontSize: '16px', fontWeight: 700 }}>Backup &amp; restore</span>
                <button onClick={closeDataSheet} style={{ width: '32px', height: '32px', border: 'none', background: 'transparent', color: '#7a828f', fontSize: '20px', cursor: 'pointer' }}>
                  ×
                </button>
              </div>

              <div style={{ padding: '0 18px 18px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
                <div>
                  <label style={labelStyle}>Export</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button onClick={exportJson} style={dataBtn(true)}>
                      Backup .json
                      <span style={dataBtnHint}>full, re-importable</span>
                    </button>
                    <button onClick={exportCsv} style={dataBtn(false)}>
                      Table .csv
                      <span style={dataBtnHint}>for Excel, view only</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label style={labelStyle}>Reminders</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '9px' }}>
                    <span style={{ fontSize: '13px', color: '#98a0ac', flexShrink: 0 }}>Warn me</span>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={leadDays}
                      onChange={(e) => setLeadDays(parseInt(e.target.value, 10) || 0)}
                      style={{
                        width: '56px',
                        padding: '9px 8px',
                        fontSize: '14px',
                        fontFamily: MONO,
                        textAlign: 'center',
                        border: '1px solid #2a323d',
                        borderRadius: '9px',
                        background: '#0e1116',
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontSize: '13px', color: '#98a0ac' }}>
                      {leadDays === 1 ? 'day ahead' : 'days ahead'}
                      {leadDays === 0 && <span style={{ color: '#7a828f' }}> — due day only</span>}
                    </span>
                  </div>
                  <button onClick={exportIcs} style={{ ...dataBtn(true), width: '100%' }}>
                    Calendar .ics
                    <span style={dataBtnHint}>
                      {leadDays > 0 ? `alerts 9am, ${leadDays}d ahead + on the day` : 'alerts 9am on the due day'}
                    </span>
                  </button>
                  <div style={{ fontSize: '11.5px', lineHeight: 1.45, color: '#7a828f', marginTop: '8px' }}>
                    Open the file on your iPhone to add these to Apple Calendar, which delivers the alerts even when this
                    app is closed. Repeating errands keep firing on their own. Re-export after adding or rescheduling
                    errands; ones you finish or delete here have to be removed from Calendar by hand.
                  </div>
                </div>

                <div>
                  <label style={labelStyle}>Import</label>
                  <label
                    style={{
                      display: 'block',
                      textAlign: 'center',
                      fontSize: '13.5px',
                      fontWeight: 600,
                      color: '#cfd4db',
                      background: '#0e1116',
                      border: '1px dashed #3a434f',
                      borderRadius: '10px',
                      padding: '18px 13px',
                      cursor: 'pointer',
                    }}
                  >
                    Choose a .json backup
                    <span style={{ display: 'block', fontWeight: 400, fontSize: '12px', color: '#7a828f', marginTop: '3px' }}>
                      {staged ? staged.fileName : 'nothing is changed until you confirm below'}
                    </span>
                    <input
                      type="file"
                      accept="application/json,.json"
                      onChange={(e) => {
                        pickFile(e.target.files?.[0] ?? null);
                        e.target.value = ''; // allows re-picking the same file
                      }}
                      style={{ display: 'none' }}
                    />
                  </label>

                  {staged && (
                    <div style={{ marginTop: '10px' }}>
                      <div style={{ fontFamily: MONO, fontSize: '11.5px', color: '#98a0ac', marginBottom: '9px' }}>
                        found {staged.errands.length} active · {staged.history.length} completed
                        {staged.skipped ? ` · ${staged.skipped} unreadable` : ''}
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button onClick={() => applyImport('merge')} style={dataBtn(true)}>
                          Merge
                          <span style={dataBtnHint}>keep what you have</span>
                        </button>
                        <button
                          onClick={() => (armReplace ? applyImport('replace') : setArmReplace(true))}
                          style={{
                            ...dataBtn(false),
                            color: armReplace ? '#0e1116' : '#ef8f87',
                            background: armReplace ? '#ef8f87' : '#0e1116',
                            borderColor: '#4a2f2c',
                          }}
                        >
                          {armReplace ? 'Tap to confirm' : 'Replace all'}
                          <span style={{ ...dataBtnHint, color: armReplace ? 'rgba(14,17,22,0.7)' : '#7a828f' }}>
                            {armReplace ? `erases ${errands.length + history.length} entries` : 'discards current data'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {dataMsg && (
                  <div
                    style={{
                      fontSize: '12.5px',
                      lineHeight: 1.45,
                      color: dataMsg.bad ? '#ef8f87' : '#8fc99a',
                      background: dataMsg.bad ? 'rgba(150,60,55,0.16)' : 'rgba(60,120,70,0.16)',
                      border: '1px solid ' + (dataMsg.bad ? 'rgba(200,90,85,0.34)' : 'rgba(90,160,105,0.3)'),
                      borderRadius: '9px',
                      padding: '10px 12px',
                    }}
                  >
                    {dataMsg.text}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
