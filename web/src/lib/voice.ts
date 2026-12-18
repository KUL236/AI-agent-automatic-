/** Pure helpers for the Pixi voice agent (kept free of browser APIs so they can be unit tested). */

const WAKE = /(pixi|pixie|pixy|picksy|picsy|पिक्सी|पिक्सि|पिक्सी|पिक्सेल)/i;

/** Splits a heard sentence into "was Pixi addressed?" and the command. Works for "Pixi, report banao" and "report banao Pixi". */
export function splitWake(seg: string): { woke: boolean; command: string } {
  const m = WAKE.exec(seg);
  if (!m) return { woke: false, command: "" };
  const after = seg.slice(m.index + m[0].length).replace(/^[\s,.:;!?-]+/, "").trim();
  const before = seg.slice(0, m.index).replace(/[\s,.:;!?-]+$/, "").trim();
  return { woke: true, command: after.length >= 3 ? after : before };
}

const REPORT = /(report|रिपोर्ट|summary|summar|सारांश|saransh|analysis|analyse|analyze|विश्लेषण|vishleshan|vishlesan)/i;
const WEB_WORK = /(news|न्यूज|खबर|khabar|research|रिसर्च|web|internet|online|video|वीडियो|market|stock|weather|मौसम)/i;
/** "Make a report of what I said" (session report) as opposed to "make a news report" (agent task). */
export function isSessionReport(cmd: string): boolean { return REPORT.test(cmd) && !WEB_WORK.test(cmd); }

const STOP = /((stop|band|bandh|bas|ruko|off).{0,12}(listen|sunna|sunana|mic|recording)|(listen|sunna|mic).{0,12}(stop|band|bandh|off)|सुनना.{0,8}(बंद|रोक)|माइक.{0,8}बंद|बस करो|रुक जाओ)/i;
/** "stop", "ruk", "chup", "bas karo"... on their own (a few words): stops Pixi talking / thinking right now. */
const STOP_NOW = /^(pixi[\s,]*)?(stop|stop it|ruk|ruko|ruk ja|ruk jao|ruk ja ab|chup|chup ho ja|chup ho jao|chup kar|chup raho|bas|bas kar|bas karo|bas ab|band kar|band karo|shant|shaant|cancel|enough|quiet|shut up|रुक|रुको|रुक जाओ|चुप|चुप हो जाओ|बस|बस करो|बंद करो)(\s+(karo|kar do|kar|ab|please|pixi|yaar|bhai))?[\s.!?]*$/i;
export function isStopNow(cmd: string): boolean { return countWords(cmd) <= 4 && STOP_NOW.test(cmd.trim()); }

export function isStopListening(cmd: string): boolean { return STOP.test(cmd); }

/** Sends, posts and uploads are never executed blindly: the worker only PROPOSES them and you approve the exact content (card + "haan bhej do").
 *  So only destructive wording needs an extra tap before the task even starts. */
const RISKY = /(delete|remove|erase|wipe|format|डिलीट|हटा|मिटा)/i;
export function needsConfirm(...texts: string[]): boolean { return texts.some((t) => RISKY.test(t)); }

/** Chrome on Android sometimes repeats cumulative text; keep only what is new. */
export function dedupeSegment(prev: string, seg: string): string {
  const a = prev.trim().toLowerCase(), b = seg.trim().toLowerCase();
  if (!b || a === b) return "";
  if (a.length > 5 && b.startsWith(a)) return seg.trim().slice(prev.trim().length).trim();
  return seg.trim();
}

/** Short, speakable version of a task result (no markdown, links or long lists). */
export function speakable(text: string, max = 380): string {
  const t = text.replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "")
    .replace(/[#*_`>|~-]{1,}/g, " ").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max); const dot = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("। "));
  return (dot > 120 ? cut.slice(0, dot + 1) : cut) + "…";
}

export const countWords = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const END = "(?=$|[\\s,.!?।])";
const YES = new RegExp("^(haan|han|haa|ha|yes|yeah|yep|ok|okay|theek hai|thik hai|bhej do|bhejdo|bhej de|kar do|karo|approve|send it|go ahead|हाँ|हां|हा|जी हाँ|जी|ठीक है|भेज दो|भेजो|कर दो)" + END, "i");
const NO = new RegExp("^(nahi|nahin|na|no|nope|cancel|reject|mat bhejo|mat karo|ruko|रुको|नहीं|नही|मत भेजो|रद्द|रहने दो)" + END, "i");
/** Short yes/no answers to "shall I send it?". Long sentences that merely start with "ok" are not answers. */
export const isYes = (s: string) => countWords(s) <= 6 && YES.test(s.trim());
export const isNo = (s: string) => countWords(s) <= 6 && NO.test(s.trim());
