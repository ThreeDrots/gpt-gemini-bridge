// Bounded shared gang journal helpers.
//
// The journal is a compact decision/result log, not a transcript. Only a
// deterministic short summary of each open task is stored and fed back to
// later workers, capped by entries and characters so common chat cannot
// drag the full history (and its token bill) into every provider call.

export const JOURNAL_SUMMARY_MAX_CHARS = 600;
export const JOURNAL_CONTEXT_DEFAULT_MAX_CHARS = 6000;
export const JOURNAL_CONTEXT_MAX_CHARS = 12000;
export const JOURNAL_CONTEXT_DEFAULT_MAX_ENTRIES = 12;

export function boundText(value, maxChars) {
  const text = typeof value === "string" ? value : "";
  const cap = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : JOURNAL_SUMMARY_MAX_CHARS;
  if (text.length <= cap) return text;
  if (cap <= 1) return "…".slice(0, cap);
  return `${text.slice(0, cap - 1).trimEnd()}…`;
}

function compactWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

// Deterministic summary: no extra model call, no invented decision. The
// first meaningful lines of task and reply are enough for later workers to
// know what was asked, who worked, and what came out.
export function summarizeJournalEntry({ taskText = "", reply = "", participants = [] } = {}) {
  const who = Array.isArray(participants) && participants.length ? participants.join(",") : "system";
  const task = compactWhitespace(taskText);
  const result = compactWhitespace(reply);
  const summary = `Участники: ${who}. Задача: ${task || "—"}. Итог: ${result || "—"}`;
  return boundText(summary, JOURNAL_SUMMARY_MAX_CHARS);
}

export function resolveJournalContextLimits(env = {}) {
  const rawChars = Number(env.JOURNAL_CONTEXT_MAX_CHARS);
  const maxChars = Number.isFinite(rawChars) && rawChars > 0
    ? Math.min(Math.floor(rawChars), JOURNAL_CONTEXT_MAX_CHARS)
    : JOURNAL_CONTEXT_DEFAULT_MAX_CHARS;
  const rawEntries = Number(env.JOURNAL_CONTEXT_MAX_ENTRIES);
  const maxEntries = Number.isFinite(rawEntries) && rawEntries > 0
    ? Math.min(Math.floor(rawEntries), 50)
    : JOURNAL_CONTEXT_DEFAULT_MAX_ENTRIES;
  return { maxChars, maxEntries };
}

// Entries are chronological ({summary, createdAt, participants}). Keep the
// newest entries that fit; older ones are dropped whole rather than
// half-shown, and the caller learns truncation happened.
export function boundJournalContext(entries, { maxChars = JOURNAL_CONTEXT_DEFAULT_MAX_CHARS, maxEntries = JOURNAL_CONTEXT_DEFAULT_MAX_ENTRIES } = {}) {
  const cap = Math.min(Math.max(1, Math.floor(maxChars) || JOURNAL_CONTEXT_DEFAULT_MAX_CHARS), JOURNAL_CONTEXT_MAX_CHARS);
  const entryCap = Math.min(Math.max(1, Math.floor(maxEntries) || JOURNAL_CONTEXT_DEFAULT_MAX_ENTRIES), 50);
  const list = Array.isArray(entries) ? entries.filter((entry) => entry && typeof entry.summary === "string" && entry.summary.trim()) : [];
  const selected = [];
  let used = 0;
  let truncated = list.length > entryCap;
  for (let i = list.length - 1; i >= 0 && selected.length < entryCap; i--) {
    const line = `- ${boundText(compactWhitespace(list[i].summary), JOURNAL_SUMMARY_MAX_CHARS)}`;
    const cost = line.length + (selected.length ? 1 : 0);
    if (used + cost > cap) {
      truncated = true;
      if (selected.length === 0 && cap > 10) {
        selected.unshift(boundText(line, cap));
        used = cap;
      }
      break;
    }
    selected.unshift(line);
    used += cost;
  }
  if (selected.length < Math.min(list.length, entryCap)) truncated = true;
  return {
    entries: selected.map((line) => line.replace(/^- /, "")),
    contextText: selected.join("\n"),
    truncated,
    chars: used,
  };
}
