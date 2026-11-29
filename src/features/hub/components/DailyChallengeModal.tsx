import { useState, useEffect, useCallback, useRef } from 'react';
import {
  X, Trophy, Brain, CheckCircle, XCircle, RefreshCw, Users, Clock,
  Share2, Pill, AlertTriangle, OctagonAlert, Zap, Flame, Star, ChevronLeft, Volume2,
  Search, Stethoscope, Wrench, Info, Pencil, ClipboardList, BookOpen,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useModalBackHandler } from '../../../hooks/useModalBackHandler';
import { trackEvent } from '../../../utils/analytics';
import HapticButton from '../../../components/HapticButton';
import { supabase } from '../../../lib/supabase';
import { DIAGNOSIS_POOL } from '../data/activeDiagnosesPool';
import { useTranslation, useLanguage, translate } from '../../../i18n';

// ─── Types ────────────────────────────────────────────────────────────────────

type ClinicalCategory = 'bls' | 'als';
type QuizCategory = ClinicalCategory | 'med_v3' | 'improvised' | 'red_flag' | 'spot_error' | 'med_bag' | 'active_dx' | 'concept';
type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
type BlockId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

interface ClinicalQuestion {
  question: string;
  options: string[];
  correct_index: number;
  clinical_explanation: string;
}

interface MedOfDay {
  name: string;
  name_he?: string;
  name_en?: string;
  drug_class: string;
  description: string;
  question: string;
  options: string[];
  correct_index: number;
  clinical_pearl: string;
  emergency_note: string;
}

interface ImprovisedQ {
  scenario: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  topic_tag?: string;
}

interface RedFlagQ {
  scenario: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  topic_tag?: string;
}

interface SpotErrorQ {
  dispatch_opener: string;
  scenario: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  topic_tag: string;
}

interface MedBagQ {
  situation: string;
  medications: string[];
  med_descriptions: Record<string, string>;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  topic_tag: string;
}

interface ActiveDxQ {
  diagnoses: string[];
  diagnosis_meanings: Record<string, string>;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  topic_tag: string;
}

interface ConceptQ {
  topic: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
}

interface DayCache<T> {
  date: string;
  data: T;
  answeredIdx?: number | null;
  timeTaken?: number;
}

interface GlobalStats {
  total: number;
  correct: number;
  answer_counts: number[];
}

interface CompetitionEntry {
  display_name: string;
  city: string;
  correct_answers: number;
  total_time_seconds: number;
  answers_count: number;
}

interface StreakData {
  lastCompletedDate: string;
  streak: number;
  bestStreak: number;
  completedDates?: string[];
}

// ─── Constants ────────────────────────────────────────────────────────────────

function getToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getSessionId(): string {
  const key = 'medic_session_id';
  let id = localStorage.getItem(key);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(key, id); }
  return id;
}

const CACHE_KEYS = {
  bls: 'daily_challenge_bls_v8',
  als: 'daily_challenge_als_v8',
  med: 'daily_challenge_med_v5',
  improvised: 'daily_challenge_improvised_v3',
  red_flag: 'daily_challenge_redflag_v3',
  spot_error: 'daily_challenge_spoterror_v2',
  med_bag: 'daily_challenge_medbag_v1',
  active_dx: 'daily_challenge_activedx_v1',
  concept: 'daily_challenge_concept_v1',
} as const;

const STATS_CACHE_KEY: Record<QuizCategory, string> = {
  bls: 'daily_stats_bls_v1',
  als: 'daily_stats_als_v1',
  med_v3: 'daily_stats_med_v1',
  improvised: 'daily_stats_improvised_v1',
  red_flag: 'daily_stats_redflag_v1',
  spot_error: 'daily_stats_spoterror_v1',
  med_bag: 'daily_stats_medbag_v1',
  active_dx: 'daily_stats_activedx_v1',
  concept: 'daily_stats_concept_v1',
};

const COMPETITION_OPT_OUT_KEY = 'daily_competition_opted_out';
const COMPETITION_PROFILE_KEY = 'daily_competition_profile';

function getParticipantBase(): number {
  return new Date().getDate() % 2 === 0 ? 230 : 430;
}

function isCompetitionOptedOut(): boolean {
  return localStorage.getItem(COMPETITION_OPT_OUT_KEY) === 'true';
}

function getTodayProfileKey(): string {
  return `daily_competition_today_${getToday()}`;
}

function getEffectiveProfile(): { name: string; city: string; isPermanent: boolean } | null {
  const perm = localStorage.getItem(COMPETITION_PROFILE_KEY);
  if (perm) { try { return { ...JSON.parse(perm), isPermanent: true }; } catch {} }
  const today = localStorage.getItem(getTodayProfileKey());
  if (today) { try { return { ...JSON.parse(today), isPermanent: false }; } catch {} }
  return null;
}

// ─── Blocked display names (org names are not valid participant names) ───────
// Normalization strips spaces/punctuation/quotes and folds final letters, so
// tricks like "איחוד  הצלה", "מ.ד.א", "מד״א", "א-י-ח-ו-ד" are all caught.

// i18n-ok: name-filter data, not interface text
const FINAL_LETTER_MAP: Record<string, string> = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

function normalizeForBlockCheck(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ךםןףץ]/g, (c) => FINAL_LETTER_MAP[c]) // i18n-ok: name-filter data, not interface text
    .replace(/[^א-תa-z0-9]/g, ''); // i18n-ok: name-filter data, not interface text
}

// Checked as substrings of the fully-normalized input
const BLOCKED_NAME_SUBSTRINGS = [
  // איחוד הצלה — עברית
  'איחודהצלה', 'איחודוהצלה', 'איחוד', 'הצלה', // i18n-ok: name-filter data, not interface text
  // מגן דוד אדום — עברית
  'מגנדודאדומ', 'מגנדוד', 'דודאדומ', // i18n-ok: name-filter data, not interface text
  // English variants
  'hatzal', 'hatzol', 'hatsal', 'hatsol', 'ichud', 'ihud',
  'magendavid', 'davidadom', 'unitedrescue',
];

// Checked as exact match of the whole normalized input or of a single word
const BLOCKED_NAME_EXACT = [
  'מדא', 'אא', 'איא', 'mda', 'mada', 'uh', 'aa', // i18n-ok: name-filter data, not interface text
];

function isBlockedName(input: string): boolean {
  const full = normalizeForBlockCheck(input);
  if (!full) return false;
  if (BLOCKED_NAME_SUBSTRINGS.some((b) => full.includes(b))) return true;
  if (BLOCKED_NAME_EXACT.includes(full)) return true;
  // Two word-split passes: by any separator ("מ ד א") and by whitespace only,
  // so punctuation inside a token is stripped rather than splitting it (מד"א → מדא)
  const words = [
    ...input.split(/[^א-תa-zA-Z0-9]+/), // i18n-ok: name-filter data, not interface text
    ...input.split(/\s+/),
  ].map(normalizeForBlockCheck).filter(Boolean);
  // Also test tokens with a common Hebrew prefix letter stripped (ממד"א, במד"א...)
  const withPrefixStripped = words.flatMap((w) =>
    w.length > 3 && 'מבלהוכש'.includes(w[0]) ? [w, w.slice(1)] : [w], // i18n-ok: name-filter data, not interface text
  );
  return withPrefixStripped.some((w) => BLOCKED_NAME_EXACT.includes(w));
}

async function upsertCompetitionEntry(
  profile: { name: string; city: string },
  correctAnswers: number,
  totalTimeSeconds: number,
  answersCount: number,
) {
  // Profiles saved before validation existed may still hold a blocked org name
  if (isBlockedName(profile.name) || (profile.city && isBlockedName(profile.city))) return;
  try {
    await supabase.from('daily_competition').upsert({
      competition_date: getToday(),
      session_id: getSessionId(),
      display_name: profile.name,
      city: profile.city,
      correct_answers: correctAnswers,
      total_time_seconds: totalTimeSeconds,
      answers_count: answersCount,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'session_id,competition_date' });
  } catch { /* noop */ }
}

const CATEGORY_LABELS: Record<ClinicalCategory, string> = { bls: 'BLS', als: 'ALS' };
const CATEGORY_FULL = { bls: 'dcBlsFull', als: 'dcAlsFull' } as const;

// Deterministic "active diagnoses" question — no story, no AI call. Real medical
// records (per reference chart) list diagnoses as a plain abbreviated list; the user
// must match them, in order, to their meanings — exactly like a real "active
// diagnoses" section. Since correctness must be exact, this is generated entirely
// in code from DIAGNOSIS_POOL (must match the Edge Function's copy) rather than by
// Gemini, guaranteeing the "correct" option is always actually correct.
function hashStr(s: string, mult: number): number {
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * mult + s.charCodeAt(i)) >>> 0;
  return hash;
}

// All 24 permutations of [0,1,2,3]. Index 0 is the identity — reserved for "shown
// order = correct order"; indices 1-23 are used to scramble wrong-answer options.
const PERMUTATIONS_4 = [
  [0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 1, 3], [0, 2, 3, 1], [0, 3, 1, 2], [0, 3, 2, 1],
  [1, 0, 2, 3], [1, 0, 3, 2], [1, 2, 0, 3], [1, 2, 3, 0], [1, 3, 0, 2], [1, 3, 2, 0],
  [2, 0, 1, 3], [2, 0, 3, 1], [2, 1, 0, 3], [2, 1, 3, 0], [2, 3, 0, 1], [2, 3, 1, 0],
  [3, 0, 1, 2], [3, 0, 2, 1], [3, 1, 0, 2], [3, 1, 2, 0], [3, 2, 0, 1], [3, 2, 1, 0],
] as const;

function buildActiveDxQuestion(): ActiveDxQ {
  const today = getToday();
  const poolSize = DIAGNOSIS_POOL.length;

  // Pick 4 distinct entries — index 0 is always today's mandatory diagnosis, so
  // it's guaranteed to appear (identical hash algorithm to buildMedPrompt).
  const baseIdx = hashStr(today, 41) % poolSize;
  const indices = [baseIdx];
  for (let salt = 0; indices.length < 4; salt++) {
    const idx = hashStr(`${today}_pick_${salt}`, 43) % poolSize;
    if (!indices.includes(idx)) indices.push(idx);
  }
  const entries = indices.map((i) => DIAGNOSIS_POOL[i]);
  const todayEntry = entries[0];

  // Deterministic display order for the 4 diagnoses (so it isn't always shown first).
  const dispPerm = PERMUTATIONS_4[hashStr(`${today}_disp`, 47) % 24];
  const shown = dispPerm.map((i) => entries[i]);
  const correctAnswer = shown.map((e) => e.he).join(', ');

  // Wrong answers mix two kinds of distractors: one reorder of the SAME 4
  // meanings (classic mis-match trap), and two "unrelated disease" swaps where
  // one of the 4 meanings is replaced by a completely different diagnosis
  // pulled from elsewhere in the pool — not just the same four meanings reshuffled.
  const usedIndices = new Set(indices);
  function pickUnrelatedMeaning(seed: string): string {
    for (let s = 0; ; s++) {
      const idx = hashStr(`${today}_unrelated_${seed}_${s}`, 59) % poolSize;
      if (!usedIndices.has(idx)) return DIAGNOSIS_POOL[idx].he;
    }
  }
  function buildSubstitutionWrong(seed: string): string {
    const swapPos = hashStr(`${today}_swap_${seed}`, 61) % 4;
    const meanings = shown.map((e) => e.he);
    meanings[swapPos] = pickUnrelatedMeaning(seed);
    return meanings.join(', ');
  }
  function buildReorderWrong(seed: string): string {
    let idx = hashStr(`${today}_decoy_${seed}`, 53) % 24;
    if (idx === 0) idx = 1;
    return PERMUTATIONS_4[idx].map((i) => shown[i].he).join(', ');
  }

  const wrongAnswers: string[] = [];
  const seenAnswers = new Set([correctAnswer]);
  const candidateBuilders = [buildReorderWrong, buildSubstitutionWrong, buildSubstitutionWrong];
  for (let i = 0; wrongAnswers.length < 3; i++) {
    const build = candidateBuilders[i % candidateBuilders.length];
    let candidate = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      candidate = build(`${i}_${attempt}`);
      if (!seenAnswers.has(candidate)) break;
    }
    if (!seenAnswers.has(candidate)) {
      wrongAnswers.push(candidate);
      seenAnswers.add(candidate);
    }
  }

  const correctIndex = hashStr(`${today}_pos`, 67) % 4;
  const options = ['', '', '', ''];
  let wrongCursor = 0;
  for (let i = 0; i < 4; i++) {
    options[i] = i === correctIndex ? correctAnswer : wrongAnswers[wrongCursor++];
  }

  const explanation =
    shown.map((e) => `${e.abbr} = ${e.he}`).join(' | ') +
    // i18n-ok: question content stays Hebrew (like the server questions)
    `. שימו לב במיוחד ל-${todayEntry.abbr} (${todayEntry.en}) — ${todayEntry.he}.`;

  const diagnosisMeanings: Record<string, string> = {};
  shown.forEach((e) => { diagnosisMeanings[e.abbr] = e.he; });

  return {
    diagnoses: shown.map((e) => e.abbr),
    diagnosis_meanings: diagnosisMeanings,
    // i18n-ok: question content stays Hebrew (like the server questions)
    question: 'אילו אבחנות פעילות רשומות למעלה — ומה משמעותן, לפי הסדר?',
    options,
    correct_index: correctIndex,
    explanation,
    topic_tag: todayEntry.abbr,
  };
}

// ─── Cache helpers ────────────────────────────────────────────────────────────

function loadCache<T>(key: string): DayCache<T> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: DayCache<T> = JSON.parse(raw);
    return parsed.date === getToday() ? parsed : null;
  } catch { return null; }
}

function saveCache<T>(key: string, data: T, answeredIdx?: number | null, timeTaken?: number) {
  localStorage.setItem(key, JSON.stringify({ date: getToday(), data, answeredIdx, timeTaken }));
}

const SUCCESS_SEEN_KEY = 'daily_challenge_success_seen_v1';

function hasSeenSuccessToday(): boolean {
  try {
    const raw = localStorage.getItem(SUCCESS_SEEN_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as { date: string }).date === getToday();
  } catch { return false; }
}

function markSuccessSeenToday() {
  localStorage.setItem(SUCCESS_SEEN_KEY, JSON.stringify({ date: getToday() }));
}

function loadCachedStats(cat: QuizCategory): GlobalStats | null {
  try {
    const raw = localStorage.getItem(STATS_CACHE_KEY[cat]);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { date: string; stats: GlobalStats };
    return parsed.date === getToday() ? parsed.stats : null;
  } catch { return null; }
}

function saveCachedStats(cat: QuizCategory, stats: GlobalStats) {
  try { localStorage.setItem(STATS_CACHE_KEY[cat], JSON.stringify({ date: getToday(), stats })); } catch { /* noop */ }
}

// ─── Streak helpers ───────────────────────────────────────────────────────────

function getStreak(): StreakData {
  try {
    const raw = localStorage.getItem('daily_challenge_streak_v1');
    if (!raw) return { lastCompletedDate: '', streak: 0, bestStreak: 0 };
    return JSON.parse(raw) as StreakData;
  } catch { return { lastCompletedDate: '', streak: 0, bestStreak: 0 }; }
}

function markDayComplete(): StreakData {
  const today = getToday();
  const data = getStreak();
  if (data.lastCompletedDate === today) return data;

  const prev = new Date();
  prev.setDate(prev.getDate() - 1);
  const yesterday = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;

  const isConsecutive = data.lastCompletedDate === yesterday;
  const newStreak = isConsecutive ? data.streak + 1 : 1;
  const completedDates = [...(data.completedDates ?? []).filter(d => d !== today), today].slice(-30);
  const updated: StreakData = {
    lastCompletedDate: today,
    streak: newStreak,
    bestStreak: Math.max(newStreak, data.bestStreak),
    completedDates,
  };
  localStorage.setItem('daily_challenge_streak_v1', JSON.stringify(updated));
  return updated;
}

// ─── Retry helper ─────────────────────────────────────────────────────────────

async function withRetry<T>(fn: () => Promise<T>, retries = 2, delayMs = 1500): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try { return await fn(); }
    catch (e) { lastErr = e; if (i < retries) await new Promise((r) => setTimeout(r, delayMs * (i + 1))); }
  }
  throw lastErr;
}

// ─── Gemini (server-side proxy) ───────────────────────────────────────────────

class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(retryAfterMs = 15_000) { super('rate-limit'); this.retryAfterMs = retryAfterMs; }
}

// Prompts are built server-side (api/_dailyPrompts.ts) — the client only names the block.
type DailyPromptType = ClinicalCategory | 'med_v4' | 'concept' | 'improvised' | 'red_flag' | 'spot_error' | 'med_bag';

async function callGemini<T>(type: DailyPromptType, model?: string): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'daily', type, today: getToday(), ...(model ? { model } : {}) }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
  if (res.status === 429) throw new RateLimitError();
  if (!res.ok) throw new Error(`Gemini proxy error: ${res.status}`);
  const { text } = await res.json() as { text: string };
  // Strip markdown fences then find the outermost { } — handles any preamble/postamble
  const stripped = text.trim().replace(/^```(?:json)?\s*/m, '').replace(/\s*```\s*$/m, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end <= start) {
    console.error('[callGemini] no JSON found in response:', stripped.slice(0, 300));
    throw new Error('No JSON in Gemini response');
  }
  return JSON.parse(stripped.slice(start, end + 1)) as T;
}

async function generateClinical(cat: ClinicalCategory): Promise<ClinicalQuestion> {
  // Prefer gemini-2.5-flash — weaker models reliably produce valid HTTP 200
  // responses but with wrong JSON keys (e.g. "explanation" instead of
  // "clinical_explanation"), normalised below. But if 2.5-flash alone is out
  // of quota (its RPD limit is far lower than 2.0-flash's), don't hard-fail
  // this block — fall back to the full model chain like every other block.
  type RawClinical = ClinicalQuestion & { explanation?: string; הסבר_קליני?: string }; // i18n-ok: JSON key the model may emit
  let raw: RawClinical;
  try {
    raw = await callGemini<RawClinical>(cat, 'gemini-2.5-flash');
  } catch {
    raw = await withRetry(() => callGemini<RawClinical>(cat));
  }
  // Normalise alternate key names that weaker models sometimes emit
  if (!raw.clinical_explanation) {
    const alt = raw.explanation ?? (raw as unknown as Record<string, unknown>)['הסבר_קליני'] as string | undefined; // i18n-ok: JSON key the model may emit
    if (alt) (raw as ClinicalQuestion).clinical_explanation = alt;
  }
  if (
    typeof raw.question !== 'string' || !Array.isArray(raw.options) ||
    raw.options.length !== 4 || typeof raw.correct_index !== 'number' ||
    typeof raw.clinical_explanation !== 'string'
  ) throw new Error('Invalid clinical question format');
  return raw as ClinicalQuestion;
}

async function generateMed(): Promise<MedOfDay> {
  const m = await withRetry(() => callGemini<MedOfDay>('med_v4'));
  if (!m.name || !m.drug_class || !m.question || !Array.isArray(m.options) || m.options.length !== 4 || typeof m.correct_index !== 'number') {
    throw new Error('Invalid med format');
  }
  return m;
}

async function generateConcept(): Promise<ConceptQ> {
  const c = await withRetry(() => callGemini<ConceptQ>('concept'));
  if (!c.topic || !c.question || !Array.isArray(c.options) || c.options.length !== 4 || typeof c.correct_index !== 'number') {
    throw new Error('Invalid concept format');
  }
  return c;
}

async function generateImprovised(): Promise<ImprovisedQ> {
  const q = await withRetry(() => callGemini<ImprovisedQ>('improvised'));
  if (!q.scenario || !q.question || !Array.isArray(q.options) || q.options.length !== 4) throw new Error('Invalid improvised format');
  return q;
}

async function generateRedFlag(): Promise<RedFlagQ> {
  const r = await withRetry(() => callGemini<RedFlagQ>('red_flag'));
  if (!r.scenario || !r.question || !Array.isArray(r.options) || r.options.length !== 4) throw new Error('Invalid red flag format');
  return r;
}

async function generateSpotError(): Promise<SpotErrorQ> {
  const q = await withRetry(() => callGemini<SpotErrorQ>('spot_error'));
  if (!q.scenario || !q.question || !Array.isArray(q.options) || q.options.length !== 4) {
    throw new Error('Invalid spot error format');
  }
  return q;
}

async function generateMedBag(): Promise<MedBagQ> {
  const q = await withRetry(() => callGemini<MedBagQ>('med_bag'));
  if (!q.situation || !Array.isArray(q.medications) || q.medications.length < 2 || !q.question || !Array.isArray(q.options) || q.options.length !== 4) {
    throw new Error('Invalid med bag format');
  }
  return q;
}

async function generateActiveDx(): Promise<ActiveDxQ> {
  // Deterministic — no Gemini call, see buildActiveDxQuestion() above.
  return buildActiveDxQuestion();
}

// ─── Supabase ─────────────────────────────────────────────────────────────────

function parseClinicalContent(c: ClinicalQuestion): ClinicalQuestion {
  return {
    question: c.question,
    options: Array.isArray(c.options) ? c.options : JSON.parse(c.options as unknown as string),
    correct_index: c.correct_index,
    clinical_explanation: c.clinical_explanation,
  };
}

async function fetchOrCreateClinical(cat: ClinicalCategory): Promise<ClinicalQuestion> {
  const today = getToday();

  const existing = await queryDailyQuestion<ClinicalQuestion>(today, cat);
  if (existing) return parseClinicalContent(existing);

  let generated: ClinicalQuestion;
  try {
    generated = await withRetry(() => generateClinical(cat));
  } catch (err) {
    if (err instanceof RateLimitError) {
      await new Promise((r) => setTimeout(r, err.retryAfterMs));
      const fallback = await queryDailyQuestion<ClinicalQuestion>(today, cat);
      if (fallback) return parseClinicalContent(fallback);
    }
    throw err;
  }

  const { data: inserted, error: insertError } = await supabase.from('daily_questions')
    .insert({ question_date: today, question_type: cat, content: generated }).select().single();
  if (!insertError && inserted?.content) return parseClinicalContent(inserted.content as ClinicalQuestion);

  const canonical = await queryDailyQuestion<ClinicalQuestion>(today, cat);
  if (canonical) return parseClinicalContent(canonical);

  return generated;
}

async function queryDailyQuestion<T>(today: string, questionType: string): Promise<T | null> {
  const { data: rows } = await supabase.from('daily_questions').select('*')
    .eq('question_date', today).eq('question_type', questionType)
    .order('id', { ascending: true }).limit(1);
  return (rows?.[0]?.content as T) ?? null;
}

async function fetchOrCreateBlock<T>(questionType: string, generate: () => Promise<T>): Promise<T> {
  const today = getToday();

  const existing = await queryDailyQuestion<T>(today, questionType);
  if (existing) return existing;

  let generated: T;
  try {
    generated = await generate();
  } catch (err) {
    if (err instanceof RateLimitError) {
      // Quota hit — wait, then check if another user already stored today's question
      await new Promise((r) => setTimeout(r, err.retryAfterMs));
      const fallback = await queryDailyQuestion<T>(today, questionType);
      if (fallback) return fallback;
    }
    throw err;
  }

  const { data: inserted, error: insertError } = await supabase.from('daily_questions')
    .insert({ question_date: today, question_type: questionType, content: generated })
    .select().single();
  if (!insertError && inserted?.content) return inserted.content as T;

  // Race condition: another user inserted first — return their canonical version
  const canonical = await queryDailyQuestion<T>(today, questionType);
  if (canonical) return canonical;

  return generated;
}

async function saveClinicalResponse(category: QuizCategory, is_correct: boolean, time_taken: number, answer_index: number) {
  const full = { session_id: getSessionId(), question_type: category, question_date: getToday(), is_correct, time_taken, answer_index: Number(answer_index) };
  const { error } = await supabase.from('daily_responses').insert(full);
  if (!error) return;
  if (/column .* does not exist/i.test(error.message)) {
    const { error: fbErr } = await supabase.from('daily_responses').insert({ session_id: full.session_id, question_type: full.question_type, question_date: full.question_date, answer_index: full.answer_index });
    if (fbErr) console.error('[DailySync] fallback error:', fbErr.message);
    return;
  }
  console.error('[DailySync] INSERT error:', error.message);
}

async function fetchGlobalStats(category: QuizCategory, correctIndex: number | null): Promise<{ stats: GlobalStats; offline: boolean }> {
  const today = getToday();
  const emptyStats: GlobalStats = { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
  for (let attempt = 0; attempt <= 2; attempt++) {
    const { data, error } = await supabase.from('daily_responses').select('answer_index')
      .eq('question_type', category).eq('question_date', today);
    if (!error) {
      const rows = data ?? [];
      const answer_counts = [0, 0, 0, 0];
      let correct = 0;
      rows.forEach((r) => {
        const ai = Number(r.answer_index);
        if (Number.isInteger(ai) && ai >= 0 && ai <= 3) {
          answer_counts[ai]++;
          if (correctIndex !== null && ai === correctIndex) correct++;
        }
      });
      const stats: GlobalStats = { total: rows.length, correct, answer_counts };
      saveCachedStats(category, stats);
      return { stats, offline: false };
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 2000));
  }
  const cached = loadCachedStats(category);
  return { stats: cached ?? emptyStats, offline: true };
}

async function shareChallengeResult(score: number): Promise<void> {
  const text = translate('dcShareText', { score });
  const url = typeof window !== 'undefined' ? window.location.origin : '';
  const shareData: ShareData = { title: translate('dcAppName'), text, url };
  try {
    if (navigator.share && navigator.canShare?.(shareData)) { await navigator.share(shareData); return; }
  } catch { /* fall through */ }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); } catch { /* noop */ }
}

// ─── Animation variants ───────────────────────────────────────────────────────

const gridVariants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.07, delayChildren: 0.02 } },
  exit: { opacity: 0, scale: 1.06, transition: { duration: 0.2 } },
};

const gridCardVariants = {
  hidden: { opacity: 0, scale: 0.93, y: 14 },
  show: { opacity: 1, scale: 1, y: 0, transition: { type: 'spring' as const, stiffness: 300, damping: 24 } },
};

const expandedVariants = {
  hidden: { opacity: 0, scale: 0.94 },
  show: { opacity: 1, scale: 1, transition: { type: 'spring' as const, stiffness: 340, damping: 28 } },
  exit: { opacity: 0, scale: 0.97, transition: { duration: 0.14 } },
};

// ─── HEBREW_LETTERS ───────────────────────────────────────────────────────────


// ─── MCQ Options ──────────────────────────────────────────────────────────────

function MCQOptions({
  options,
  correctIndex,
  answeredIdx,
  onAnswer,
  stats,
  accentCorrect = 'border-green-400/50 bg-green-500/10 text-green-800 dark:text-green-200',
  accentWrong = 'border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200',
}: {
  options: string[];
  correctIndex: number;
  answeredIdx: number | null;
  onAnswer: (i: number) => void;
  stats?: GlobalStats | null;
  accentCorrect?: string;
  accentWrong?: string;
}) {
  const t = useTranslation();
  const isAnswered = answeredIdx !== null;

  return (
    <div className="flex flex-col gap-3" dir="rtl">
      {options.map((option, idx) => {
        const isCorrect = idx === correctIndex;
        const isSelected = answeredIdx === idx;
        const rawPct = stats && isAnswered && stats.total > 0
          ? Math.round(((stats.answer_counts[idx] ?? 0) / stats.total) * 100)
          : null;
        const chosenPct = rawPct !== null && rawPct > 0 ? rawPct : null;

        let cls = 'border-fg/[0.08] bg-fg/[0.03] text-fg hover:bg-fg/[0.07] hover:border-fg/[0.14] active:scale-[0.98]';
        if (isAnswered) {
          if (isCorrect) cls = accentCorrect;
          else if (isSelected) cls = accentWrong;
          else cls = 'border-sky-400/30 bg-sky-500/10 text-sky-700 dark:text-sky-200/80';
        }
        const fillColor = isCorrect ? 'bg-green-500/20' : isSelected ? 'bg-red-500/20' : 'bg-sky-500/15';

        return (
          <HapticButton
            key={idx}
            onClick={() => onAnswer(idx)}
            disabled={isAnswered}
            hapticPattern={isAnswered ? 0 : 10}
            pressScale={isAnswered ? 1 : 0.97}
            className={`relative w-full overflow-hidden rounded-2xl border px-4 py-3.5 h-auto min-h-[72px] text-right transition-all duration-200 ${cls}`}
          >
            {isAnswered && chosenPct !== null && (
              <motion.div
                className={`absolute inset-0 z-0 rounded-2xl ${fillColor}`}
                initial={{ scaleX: 0 }}
                animate={{ scaleX: chosenPct / 100 }}
                transition={{ duration: 0.55, delay: 0.18 + idx * 0.06, ease: 'easeOut' }}
                style={{ transformOrigin: 'right' }}
              />
            )}
            <div className="relative z-10 flex items-center gap-3 w-full">
              <span className={`w-8 h-8 rounded-xl shrink-0 flex items-center justify-center text-sm font-black border transition-colors ${
                isAnswered && isCorrect ? 'bg-green-500/35 border-green-400/60 text-green-800 dark:text-green-200'
                : isAnswered && isSelected ? 'bg-red-500/35 border-red-400/60 text-red-700 dark:text-red-200'
                : isAnswered ? 'bg-sky-500/20 border-sky-400/35 text-sky-700 dark:text-sky-200/80'
                : 'bg-fg/[0.08] border-fg/[0.18] text-fg/55'
              }`}>
                {t('dcOptionLetters').split(',')[idx]}
              </span>
              <span className="flex-1 text-[15px] font-semibold leading-snug break-words min-w-0 text-right">
                {option}
              </span>
              <div className="shrink-0 flex items-center gap-1.5">
                {isAnswered && chosenPct !== null && (
                  <motion.span
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.2 + idx * 0.06 }}
                    className={`text-xs font-black tabular-nums ${isCorrect ? 'text-green-800 dark:text-green-300' : isSelected ? 'text-red-700 dark:text-red-300' : 'text-sky-700 dark:text-sky-300'}`}
                  >
                    {chosenPct}%
                  </motion.span>
                )}
                {isAnswered && isCorrect && <CheckCircle size={16} className="text-green-800 dark:text-green-400" />}
                {isAnswered && isSelected && !isCorrect && <XCircle size={16} className="text-red-700 dark:text-red-400" />}
              </div>
            </div>
          </HapticButton>
        );
      })}
    </div>
  );
}

// ─── Clinical Explanation Modal ───────────────────────────────────────────────

function ExplanationModal({ explanation, category, isCorrect, onClose }: {
  explanation: string;
  category: ClinicalCategory;
  isCorrect: boolean;
  onClose: () => void;
}) {
  const t = useTranslation();
  const { dir } = useLanguage();
  const accentBorder = category === 'bls' ? 'border-blue-500/30' : 'border-red-500/30';
  const accentBg = category === 'bls' ? 'from-blue-100 dark:from-blue-900/20' : 'from-red-100 dark:from-red-900/20';

  return (
    <motion.div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.78)', backdropFilter: 'blur(10px)' }} // theme-ok: modal scrim is dark in both modes
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      dir={dir}
    >
      <motion.div
        className="w-full max-w-md rounded-3xl bg-page border border-line overflow-hidden flex flex-col"
        initial={{ opacity: 0, scale: 0.92, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.92, y: 16 }}
        transition={{ type: 'spring', stiffness: 300, damping: 28 }}
      >
        <div className="shrink-0 flex items-center justify-between px-3.5 py-2.5 border-b border-line">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-amber-400/15 border border-amber-400/30 flex items-center justify-center">
              <Brain size={15} className="text-amber-800 dark:text-amber-400" />
            </div>
            <h2 className="text-amber-800 dark:text-amber-300 font-black text-base leading-none">{t('dcClinicalExplanation')}</h2>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-surface border border-line flex items-center justify-center text-fg-muted hover:text-fg active:scale-90 transition" aria-label={t('dcClose')}>
            <X size={16} />
          </button>
        </div>
        <div className="p-3.5 flex flex-col gap-2.5">
          <div className={`flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-black self-center ${isCorrect ? 'bg-green-500/15 border-green-500/40 text-green-800 dark:text-green-300' : 'bg-red-500/15 border-red-500/40 text-red-700 dark:text-red-300'}`}>
            {isCorrect ? <CheckCircle size={13} /> : <XCircle size={13} />}
            <span>{isCorrect ? t('dcCorrectAnswer') : t('dcWrongAnswer')}</span>
          </div>
          <motion.div
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 }}
            className={`rounded-2xl bg-gradient-to-b ${accentBg} to-page border ${accentBorder} p-3.5`}
          >
            <p className="text-fg text-[14px] leading-[1.65] font-medium text-right" dir="rtl">{explanation}</p>
          </motion.div>
          <HapticButton onClick={onClose} hapticPattern={10} pressScale={0.96} className="w-full py-3 rounded-2xl bg-amber-400/20 border border-amber-400/40 text-amber-800 dark:text-amber-300 font-black text-sm">
            {t('dcGotIt')}
          </HapticButton>
        </div>
      </motion.div>
    </motion.div>
  );
}

// ─── Simple Explanation Modal ─────────────────────────────────────────────────

function SimpleExplanationModal({ explanation, isCorrect, accentColor = 'purple', onClose }: {
  explanation: string;
  isCorrect: boolean;
  accentColor?: 'purple' | 'orange' | 'green';
  onClose: () => void;
}) {
  const t = useTranslation();
  const { dir } = useLanguage();
  const borderColor =
    accentColor === 'purple' ? 'border-purple-500/30 from-purple-100 dark:from-purple-900/20' :
    accentColor === 'orange' ? 'border-orange-500/30 from-orange-100 dark:from-orange-900/20' :
    'border-green-500/30 from-green-100 dark:from-green-900/20';

  return (
    <motion.div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.78)', backdropFilter: 'blur(10px)' }} // theme-ok: modal scrim is dark in both modes
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      dir={dir}
    >
      <motion.div
        className="w-full max-w-md rounded-3xl bg-page border border-line overflow-hidden"
        initial={{ opacity: 0, scale: 0.92, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.92, y: 16 }}
        transition={{ type: 'spring', stiffness: 300, damping: 28 }}
      >
        <div className="p-4 flex flex-col gap-3">
          <div className={`flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-black self-center ${isCorrect ? 'bg-green-500/15 border-green-500/40 text-green-800 dark:text-green-300' : 'bg-red-500/15 border-red-500/40 text-red-700 dark:text-red-300'}`}>
            {isCorrect ? <CheckCircle size={13} /> : <XCircle size={13} />}
            <span>{isCorrect ? t('dcCorrectShort') : t('dcWrongShort')}</span>
          </div>
          <div className={`rounded-2xl bg-gradient-to-b ${borderColor} to-page border p-3.5`}>
            <p className="text-fg text-[14px] leading-[1.65] font-medium text-right" dir="rtl">{explanation}</p>
          </div>
          <HapticButton onClick={onClose} hapticPattern={10} pressScale={0.96} className="w-full py-3 rounded-2xl bg-fg/[0.08] border border-fg/15 text-fg font-black text-sm">
            {t('dcGotIt')}
          </HapticButton>
        </div>
      </motion.div>
    </motion.div>
  );
}

// ─── Success Screen ───────────────────────────────────────────────────────────

function SuccessScreen({ score, streak, onClose }: {
  score: number;
  streak: number;
  onClose: () => void;
}) {
  const t = useTranslation();
  const { dir } = useLanguage();
  const [shared, setShared] = useState(false);

  return (
    <motion.div
      className="fixed inset-0 z-[85] flex flex-col items-center justify-center p-6"
      style={{ backgroundColor: 'rgb(var(--page) / 0.92)', backdropFilter: 'blur(16px)' }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      dir={dir}
    >
      <motion.div
        className="w-full max-w-sm flex flex-col items-center gap-5"
        initial={{ scale: 0.85, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 240, damping: 20, delay: 0.05 }}
      >
        <div className="flex items-center gap-1.5">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <motion.div
              key={i}
              initial={{ scale: 0, rotate: -30 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 18, delay: 0.2 + i * 0.07 }}
            >
              <Star
                size={28}
                className={i < score ? 'text-amber-800 dark:text-amber-400 fill-amber-400' : 'text-fg-subtle fill-transparent'}
              />
            </motion.div>
          ))}
        </div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.55 }}
          className="text-center"
        >
          <p className="text-fg font-black text-2xl leading-tight">
            {t(score === 8 ? 'dcScorePerfect' : score >= 6 ? 'dcScoreAlmost' : score >= 4 ? 'dcScoreGreat' : score >= 2 ? 'dcScoreNotBad' : 'dcScoreKeepLearning')}
          </p>
          <p className="text-fg-muted text-sm mt-1.5">{t('dcScore', { score })}</p>
        </motion.div>

        {streak > 0 && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.65 }}
            className="flex items-center gap-2.5 px-5 py-3 rounded-2xl bg-orange-500/15 border border-orange-500/30"
          >
            <Flame size={22} className="text-orange-700 dark:text-orange-400 shrink-0" />
            <div>
              <p className="text-orange-800 dark:text-orange-300 font-black text-lg leading-none">{t('dcStreakDays', { count: streak })}</p>
              <p className="text-orange-700 dark:text-orange-400/60 text-xs mt-0.5">{t('dcStreakTomorrow')}</p>
            </div>
          </motion.div>
        )}

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.75 }}
          className="w-full flex flex-col gap-2.5"
        >
          <HapticButton
            onClick={async () => {
              await shareChallengeResult(score);
              setShared(true);
              setTimeout(() => setShared(false), 2200);
            }}
            hapticPattern={15}
            pressScale={0.96}
            className="w-full flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500/20 to-cyan-500/20 border border-emerald-400/35 py-3 text-emerald-700 dark:text-emerald-200 font-bold text-base"
          >
            <Share2 size={16} />
            {shared ? t('dcCopied') : t('dcShareAchievement')}
          </HapticButton>
          <HapticButton
            onClick={onClose}
            hapticPattern={10}
            pressScale={0.96}
            className="w-full py-3 rounded-2xl bg-fg/[0.08] border border-fg/15 text-fg font-bold text-base"
          >
            {t('dcClose')}
          </HapticButton>
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

// ─── Grid Card ────────────────────────────────────────────────────────────────

interface GridCardConfig {
  neonBorder: string;
  glowColor: string;
  cardBg: string;
  topGlow: string;
  iconGlow: string;
  labelColor: string;
  icon: React.ReactNode;
  iconBg: string;
  iconBorder: string;
  blockTitle: string;
  emoji: string;
}

function GridCard({
  config,
  status,
  isAnswered,
  isCorrect,
  participantCount,
  onClick,
}: {
  config: GridCardConfig;
  status: LoadStatus;
  isAnswered: boolean;
  isCorrect?: boolean;
  participantCount?: number;
  onClick: () => void;
}) {
  const t = useTranslation();
  const { lang } = useLanguage();
  const borderClass = isAnswered
    ? (isCorrect ? 'border-green-400/70' : 'border-red-500/45')
    : config.neonBorder;

  const cardBg = isAnswered
    ? (isCorrect ? 'bg-gradient-to-b from-green-100 dark:from-green-950/55 to-page' : 'bg-gradient-to-b from-red-100 dark:from-red-950/40 to-page')
    : config.cardBg;

  const glowStyle = isAnswered
    ? { boxShadow: isCorrect ? '0 0 52px rgba(34,197,94,0.38), 0 0 16px rgba(34,197,94,0.12) inset' : '0 0 30px rgba(239,68,68,0.22)' }
    : { boxShadow: config.glowColor };

  return (
    <motion.button
      variants={gridCardVariants}
      whileHover={{ scale: 1.04, transition: { duration: 0.15 } }}
      whileTap={{ scale: 0.94 }}
      onClick={onClick}
      className={`relative w-full h-full flex flex-col items-center justify-center gap-2 pb-6 rounded-3xl border backdrop-blur-xl overflow-hidden ${borderClass} ${cardBg}`}
      style={glowStyle}
    >
      {/* Colored radial top glow */}
      {!isAnswered && (
        <div
          className="absolute inset-x-0 top-0 h-2/3 pointer-events-none"
          style={{ background: config.topGlow, opacity: 0.35 }}
        />
      )}

      {/* Completion badge */}
      <div className="absolute top-3 end-3 z-10">
        {status === 'loading' && (
          <div className="w-5 h-5 rounded-full border-2 border-fg/15 border-t-fg/60 animate-spin" />
        )}
        {isAnswered && (
          <motion.div
            initial={{ scale: 0, rotate: -20 }} animate={{ scale: 1, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 440, damping: 18 }}
            className={`w-7 h-7 rounded-full flex items-center justify-center ${isCorrect ? 'bg-green-500/40 border-2 border-green-400/80' : 'bg-red-500/30 border-2 border-red-400/65'}`}
          >
            {isCorrect
              ? <CheckCircle size={14} className="text-green-800 dark:text-green-200" />
              : <XCircle size={14} className="text-red-700 dark:text-red-300" />}
          </motion.div>
        )}
      </div>

      {/* Icon */}
      <motion.div
        className={`relative z-10 w-[60px] h-[60px] rounded-[18px] flex items-center justify-center ${config.iconBg} border ${config.iconBorder}`}
        style={{ boxShadow: isAnswered && isCorrect ? '0 0 32px rgba(34,197,94,0.45)' : config.iconGlow }}
        animate={isAnswered && isCorrect ? { scale: [1, 1.12, 1] } : {}}
        transition={{ duration: 0.48, delay: 0.1 }}
      >
        <span className="text-[30px] leading-none">{config.emoji}</span>
      </motion.div>

      {/* Title */}
      <p className="relative z-10 text-fg font-black text-[15px] leading-tight px-3 text-center">
        {config.blockTitle}
      </p>

      {!isAnswered && status === 'ready' && participantCount !== undefined && participantCount > 0 && (
        <div className="absolute bottom-3 z-10 flex items-center gap-1">
          <Users size={9} className="text-fg/25" />
          <span className="text-fg-muted text-[9px] font-semibold tabular-nums">{participantCount.toLocaleString(lang === 'en' ? 'en-US' : 'he-IL')}</span>
        </div>
      )}
      {!isAnswered && status === 'ready' && (participantCount === undefined || participantCount === 0) && (
        <p className="absolute bottom-3 z-10 text-fg-subtle text-[10px] font-semibold tracking-wide">{t('dcTapToPlay')}</p>
      )}
      {!isAnswered && status === 'error' && (
        <p className="absolute bottom-3 z-10 text-red-700 dark:text-red-400/60 text-[10px] font-semibold">{t('dcErrorTryAgain')}</p>
      )}
    </motion.button>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export default function DailyChallengeModal({ isOpen, onClose }: Props) {
  useModalBackHandler(isOpen, onClose);
  const t = useTranslation();
  const { lang, dir } = useLanguage();
  const locale = lang === 'en' ? 'en-US' : 'he-IL';

  // Navigation
  const [activeBlock, setActiveBlock] = useState<BlockId | null>(null);

  // Samsung/Android back gesture inside a block → go back to grid, not close modal
  useModalBackHandler(isOpen && activeBlock !== null, () => setActiveBlock(null));

  // Block A — Clinical
  const [clinicalCategory, setClinicalCategory] = useState<ClinicalCategory | null>(null);
  const [clinicalStatus, setClinicalStatus] = useState<LoadStatus>('idle');
  const [clinicalQuestion, setClinicalQuestion] = useState<ClinicalQuestion | null>(null);
  const [clinicalAnsweredIdx, setClinicalAnsweredIdx] = useState<number | null>(null);
  const [clinicalTimeTaken, setClinicalTimeTaken] = useState<number | null>(null);
  const [showClinicalExpl, setShowClinicalExpl] = useState(false);
  const [globalStats, setGlobalStats] = useState<GlobalStats | null>(null);
  const [isStatsOffline, setIsStatsOffline] = useState(false);

  // Block B — Medication MCQ
  const [medStatus, setMedStatus] = useState<LoadStatus>('idle');
  const [medData, setMedData] = useState<MedOfDay | null>(null);
  const [medAnsweredIdx, setMedAnsweredIdx] = useState<number | null>(null);
  const [showMedExpl, setShowMedExpl] = useState(false);
  const [medStats, setMedStats] = useState<GlobalStats | null>(null);

  // Block C — Improvised Medicine
  const [improvStatus, setImprovStatus] = useState<LoadStatus>('idle');
  const [improvQuestion, setImprovQuestion] = useState<ImprovisedQ | null>(null);
  const [improvAnsweredIdx, setImprovAnsweredIdx] = useState<number | null>(null);
  const [showImprovExpl, setShowImprovExpl] = useState(false);
  const [improvStats, setImprovStats] = useState<GlobalStats | null>(null);

  // Block D — Red Flag
  const [redStatus, setRedStatus] = useState<LoadStatus>('idle');
  const [redQuestion, setRedQuestion] = useState<RedFlagQ | null>(null);
  const [redAnsweredIdx, setRedAnsweredIdx] = useState<number | null>(null);
  const [showRedExpl, setShowRedExpl] = useState(false);
  const [redStats, setRedStats] = useState<GlobalStats | null>(null);

  // Block E — Spot the Error
  const [spotStatus, setSpotStatus] = useState<LoadStatus>('idle');
  const [spotQuestion, setSpotQuestion] = useState<SpotErrorQ | null>(null);
  const [spotAnsweredIdx, setSpotAnsweredIdx] = useState<number | null>(null);
  const [showSpotExpl, setShowSpotExpl] = useState(false);
  const [spotStats, setSpotStats] = useState<GlobalStats | null>(null);

  // Block F — Med Bag (תיק התרופות)
  const [medBagStatus, setMedBagStatus] = useState<LoadStatus>('idle');
  const [medBagQuestion, setMedBagQuestion] = useState<MedBagQ | null>(null);
  const [medBagAnsweredIdx, setMedBagAnsweredIdx] = useState<number | null>(null);
  const [showMedBagExpl, setShowMedBagExpl] = useState(false);
  const [medBagStats, setMedBagStats] = useState<GlobalStats | null>(null);
  const [activeMedPopup, setActiveMedPopup] = useState<string | null>(null);

  // Block G — Active Diagnoses (אבחנות פעילות)
  const [activeDxStatus, setActiveDxStatus] = useState<LoadStatus>('idle');
  const [activeDxQuestion, setActiveDxQuestion] = useState<ActiveDxQ | null>(null);
  const [activeDxAnsweredIdx, setActiveDxAnsweredIdx] = useState<number | null>(null);
  const [showActiveDxExpl, setShowActiveDxExpl] = useState(false);
  const [activeDxStats, setActiveDxStats] = useState<GlobalStats | null>(null);
  const [activeDxPopup, setActiveDxPopup] = useState<string | null>(null);

  // Block H — Concept of the Day (מושגים)
  const [conceptStatus, setConceptStatus] = useState<LoadStatus>('idle');
  const [conceptQuestion, setConceptQuestion] = useState<ConceptQ | null>(null);
  const [conceptAnsweredIdx, setConceptAnsweredIdx] = useState<number | null>(null);
  const [showConceptExpl, setShowConceptExpl] = useState(false);
  const [conceptStats, setConceptStats] = useState<GlobalStats | null>(null);

  // Overall
  const [streak, setStreak] = useState(0);
  const [completedDates, setCompletedDates] = useState<string[]>([]);
  const [showSuccess, setShowSuccess] = useState(false);
  const [blockParticipants, setBlockParticipants] = useState<Partial<Record<BlockId, number>>>({});

  const questionStartRef = useRef<number | null>(null);

  // Competition
  const [showCompetitionJoin, setShowCompetitionJoin] = useState(false);
  const [competitionJoinName, setCompetitionJoinName] = useState('');
  const [competitionJoinCity, setCompetitionJoinCity] = useState('');
  const [competitionJoinError, setCompetitionJoinError] = useState<string | null>(null);
  const [rememberProfile, setRememberProfile] = useState(true);
  const [competitionProfile, setCompetitionProfile] = useState<{ name: string; city: string } | null>(null);
  const [leaderboard, setLeaderboard] = useState<CompetitionEntry[]>([]);
  const perBlockTimeRef = useRef<Partial<Record<BlockId, number>>>({});
  const blockReadyTimeRef = useRef<Partial<Record<BlockId, number>>>({});

  // ── Derived ──
  const clinicalIsAnswered = clinicalAnsweredIdx !== null;
  const medIsAnswered = medAnsweredIdx !== null;
  const improvIsAnswered = improvAnsweredIdx !== null;
  const redIsAnswered = redAnsweredIdx !== null;
  const spotIsAnswered = spotAnsweredIdx !== null;
  const medBagIsAnswered = medBagAnsweredIdx !== null;
  const activeDxIsAnswered = activeDxAnsweredIdx !== null;
  const conceptIsAnswered = conceptAnsweredIdx !== null;
  const allAnswered = clinicalIsAnswered && medIsAnswered && improvIsAnswered && redIsAnswered && spotIsAnswered && medBagIsAnswered && activeDxIsAnswered && conceptIsAnswered;
  const anyAnswered = clinicalIsAnswered || medIsAnswered || improvIsAnswered || redIsAnswered || spotIsAnswered || medBagIsAnswered || activeDxIsAnswered || conceptIsAnswered;

  const score = [
    clinicalIsAnswered && clinicalAnsweredIdx === clinicalQuestion?.correct_index,
    medIsAnswered && medAnsweredIdx === medData?.correct_index,
    improvIsAnswered && improvAnsweredIdx === improvQuestion?.correct_index,
    redIsAnswered && redAnsweredIdx === redQuestion?.correct_index,
    spotIsAnswered && spotAnsweredIdx === spotQuestion?.correct_index,
    medBagIsAnswered && medBagAnsweredIdx === medBagQuestion?.correct_index,
    activeDxIsAnswered && activeDxAnsweredIdx === activeDxQuestion?.correct_index,
    conceptIsAnswered && conceptAnsweredIdx === conceptQuestion?.correct_index,
  ].filter(Boolean).length;

  const blocksCompleted = [clinicalIsAnswered, medIsAnswered, improvIsAnswered, redIsAnswered, spotIsAnswered, medBagIsAnswered, activeDxIsAnswered, conceptIsAnswered].filter(Boolean).length;

  const clinicalParticipantCount = (globalStats?.total ?? 0) + getParticipantBase();

  // ── Grid card configs ──
  const BLOCK_CONFIGS: Record<BlockId, GridCardConfig> = {
    A: {
      neonBorder: clinicalCategory === 'als' ? 'border-red-500/55' : 'border-amber-500/50',
      glowColor: clinicalCategory === 'als' ? '0 0 32px rgba(239,68,68,0.22)' : '0 0 28px rgba(245,158,11,0.20)',
      cardBg: clinicalCategory === 'als' ? 'bg-gradient-to-b from-red-100 dark:from-red-950/50 to-page' : 'bg-gradient-to-b from-amber-100 dark:from-amber-950/50 to-page',
      topGlow: clinicalCategory === 'als'
        ? 'radial-gradient(ellipse at 50% 0%, rgba(239,68,68,0.7) 0%, transparent 70%)'
        : 'radial-gradient(ellipse at 50% 0%, rgba(245,158,11,0.7) 0%, transparent 70%)',
      iconGlow: clinicalCategory === 'als' ? '0 0 22px rgba(239,68,68,0.4)' : '0 0 22px rgba(245,158,11,0.4)',
      labelColor: clinicalCategory === 'als' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-400',
      icon: <Zap size={20} className={clinicalCategory === 'als' ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-400'} />,
      iconBg: clinicalCategory === 'als' ? 'bg-red-400/20' : 'bg-amber-400/20',
      iconBorder: clinicalCategory === 'als' ? 'border-red-400/35' : 'border-amber-400/35',
      blockTitle: t('dcBlockClinical'),
      emoji: clinicalCategory === 'als' ? '⚡' : '🫀',
    },
    B: {
      neonBorder: 'border-emerald-500/55',
      glowColor: '0 0 30px rgba(16,185,129,0.22)',
      cardBg: 'bg-gradient-to-b from-emerald-100 dark:from-emerald-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(16,185,129,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(16,185,129,0.4)',
      labelColor: 'text-emerald-700 dark:text-emerald-400',
      icon: <Pill size={20} className="text-emerald-700 dark:text-emerald-400" />,
      iconBg: 'bg-emerald-400/20',
      iconBorder: 'border-emerald-400/35',
      blockTitle: t('dcBlockMed'),
      emoji: '💊',
    },
    C: {
      neonBorder: 'border-teal-500/55',
      glowColor: '0 0 30px rgba(20,184,166,0.22)',
      cardBg: 'bg-gradient-to-b from-teal-100 dark:from-teal-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(20,184,166,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(20,184,166,0.4)',
      labelColor: 'text-teal-700 dark:text-teal-400',
      icon: <Wrench size={20} className="text-teal-700 dark:text-teal-400" />,
      iconBg: 'bg-teal-400/20',
      iconBorder: 'border-teal-400/35',
      blockTitle: t('dcBlockImprovised'),
      emoji: '🛠️',
    },
    D: {
      neonBorder: 'border-orange-500/55',
      glowColor: '0 0 30px rgba(249,115,22,0.22)',
      cardBg: 'bg-gradient-to-b from-orange-100 dark:from-orange-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(249,115,22,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(249,115,22,0.4)',
      labelColor: 'text-orange-700 dark:text-orange-400',
      icon: <OctagonAlert size={20} className="text-orange-700 dark:text-orange-400" />,
      iconBg: 'bg-orange-400/20',
      iconBorder: 'border-orange-400/35',
      blockTitle: t('dcBlockRedFlag'),
      emoji: '🚨',
    },
    E: {
      neonBorder: 'border-rose-500/55',
      glowColor: '0 0 30px rgba(244,63,94,0.22)',
      cardBg: 'bg-gradient-to-b from-rose-100 dark:from-rose-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(244,63,94,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(244,63,94,0.4)',
      labelColor: 'text-rose-700 dark:text-rose-400',
      icon: <Search size={20} className="text-rose-700 dark:text-rose-400" />,
      iconBg: 'bg-rose-400/20',
      iconBorder: 'border-rose-400/35',
      blockTitle: t('dcBlockSpotError'),
      emoji: '🔎',
    },
    F: {
      neonBorder: 'border-indigo-500/55',
      glowColor: '0 0 30px rgba(99,102,241,0.22)',
      cardBg: 'bg-gradient-to-b from-indigo-100 dark:from-indigo-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(99,102,241,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(99,102,241,0.4)',
      labelColor: 'text-indigo-700 dark:text-indigo-400',
      icon: <Stethoscope size={20} className="text-indigo-700 dark:text-indigo-400" />,
      iconBg: 'bg-indigo-400/20',
      iconBorder: 'border-indigo-400/35',
      blockTitle: t('dcBlockMedBag'),
      emoji: '🩺',
    },
    G: {
      neonBorder: 'border-cyan-500/55',
      glowColor: '0 0 30px rgba(34,211,238,0.22)',
      cardBg: 'bg-gradient-to-b from-cyan-100 dark:from-cyan-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(34,211,238,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(34,211,238,0.4)',
      labelColor: 'text-cyan-700 dark:text-cyan-400',
      icon: <ClipboardList size={20} className="text-cyan-700 dark:text-cyan-400" />,
      iconBg: 'bg-cyan-400/20',
      iconBorder: 'border-cyan-400/35',
      blockTitle: t('dcBlockActiveDx'),
      emoji: '📋',
    },
    H: {
      neonBorder: 'border-violet-500/55',
      glowColor: '0 0 30px rgba(167,139,250,0.22)',
      cardBg: 'bg-gradient-to-b from-violet-100 dark:from-violet-950/50 to-page',
      topGlow: 'radial-gradient(ellipse at 50% 0%, rgba(167,139,250,0.7) 0%, transparent 70%)',
      iconGlow: '0 0 22px rgba(167,139,250,0.4)',
      labelColor: 'text-violet-700 dark:text-violet-400',
      icon: <BookOpen size={20} className="text-violet-700 dark:text-violet-400" />,
      iconBg: 'bg-violet-400/20',
      iconBorder: 'border-violet-400/35',
      blockTitle: t('dcBlockConcept'),
      emoji: '🧠',
    },
  };

  // ── Load B, C, D on open ──
  useEffect(() => {
    if (!isOpen) return;
    getSessionId();
    trackEvent('daily_challenge_modal_opened');
    const sd = getStreak();
    setStreak(sd.streak);
    setCompletedDates(sd.completedDates ?? []);

    const today = getToday();
    const cachedMed = loadCache<MedOfDay>(CACHE_KEYS.med);
    if (cachedMed && cachedMed.date === today) {
      setMedData(cachedMed.data);
      setMedAnsweredIdx(cachedMed.answeredIdx ?? null);
      setMedStatus('ready');
      if (cachedMed.answeredIdx !== null && cachedMed.answeredIdx !== undefined) {
        const seeded = loadCachedStats('med_v3');
        if (seeded) setMedStats(seeded);
        fetchGlobalStats('med_v3', cachedMed.data.correct_index).then(({ stats }) => {
          setMedStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setMedStatus('loading');
      fetchOrCreateBlock<MedOfDay>('med_v4', generateMed).then((med) => {
        setMedData(med);
        saveCache(CACHE_KEYS.med, med);
        setMedStatus('ready');
      }).catch(() => setMedStatus('error'));
    }

    const cachedImprov = loadCache<ImprovisedQ>(CACHE_KEYS.improvised);
    if (cachedImprov) {
      setImprovQuestion(cachedImprov.data);
      setImprovAnsweredIdx(cachedImprov.answeredIdx ?? null);
      setImprovStatus('ready');
      if (cachedImprov.answeredIdx !== null && cachedImprov.answeredIdx !== undefined) {
        const seeded = loadCachedStats('improvised');
        if (seeded) {
          setImprovStats(seeded);
        } else {
          // Fallback: synthesize a local 1-vote entry so percentages always render
          const localCounts = [0, 0, 0, 0];
          localCounts[cachedImprov.answeredIdx] = 1;
          setImprovStats({ total: 1, correct: cachedImprov.answeredIdx === cachedImprov.data.correct_index ? 1 : 0, answer_counts: localCounts });
        }
        fetchGlobalStats('improvised', cachedImprov.data.correct_index).then(({ stats }) => {
          setImprovStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setImprovStatus('loading');
      fetchOrCreateBlock<ImprovisedQ>('improvised', generateImprovised).then((q) => {
        setImprovQuestion(q);
        saveCache(CACHE_KEYS.improvised, q);
        setImprovStatus('ready');
      }).catch(() => setImprovStatus('error'));
    }

    const cachedRed = loadCache<RedFlagQ>(CACHE_KEYS.red_flag);
    if (cachedRed) {
      setRedQuestion(cachedRed.data);
      setRedAnsweredIdx(cachedRed.answeredIdx ?? null);
      setRedStatus('ready');
      if (cachedRed.answeredIdx !== null && cachedRed.answeredIdx !== undefined) {
        const seeded = loadCachedStats('red_flag');
        if (seeded) setRedStats(seeded);
        fetchGlobalStats('red_flag', cachedRed.data.correct_index).then(({ stats }) => {
          setRedStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setRedStatus('loading');
      fetchOrCreateBlock<RedFlagQ>('red_flag', generateRedFlag).then((q) => {
        setRedQuestion(q);
        saveCache(CACHE_KEYS.red_flag, q);
        setRedStatus('ready');
      }).catch(() => setRedStatus('error'));
    }

    const cachedSpot = loadCache<SpotErrorQ>(CACHE_KEYS.spot_error);
    if (cachedSpot) {
      setSpotQuestion(cachedSpot.data);
      setSpotAnsweredIdx(cachedSpot.answeredIdx ?? null);
      setSpotStatus('ready');
      if (cachedSpot.answeredIdx !== null && cachedSpot.answeredIdx !== undefined) {
        const seeded = loadCachedStats('spot_error');
        if (seeded) setSpotStats(seeded);
        fetchGlobalStats('spot_error', cachedSpot.data.correct_index).then(({ stats }) => {
          setSpotStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setSpotStatus('loading');
      fetchOrCreateBlock<SpotErrorQ>('spot_error', generateSpotError).then((q) => {
        setSpotQuestion(q);
        saveCache(CACHE_KEYS.spot_error, q);
        setSpotStatus('ready');
      }).catch(() => setSpotStatus('error'));
    }

    const cachedMedBag = loadCache<MedBagQ>(CACHE_KEYS.med_bag);
    if (cachedMedBag) {
      setMedBagQuestion(cachedMedBag.data);
      setMedBagAnsweredIdx(cachedMedBag.answeredIdx ?? null);
      setMedBagStatus('ready');
      if (cachedMedBag.answeredIdx !== null && cachedMedBag.answeredIdx !== undefined) {
        const seeded = loadCachedStats('med_bag');
        if (seeded) setMedBagStats(seeded);
        fetchGlobalStats('med_bag', cachedMedBag.data.correct_index).then(({ stats }) => {
          setMedBagStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setMedBagStatus('loading');
      fetchOrCreateBlock<MedBagQ>('med_bag', generateMedBag).then((q) => {
        setMedBagQuestion(q);
        saveCache(CACHE_KEYS.med_bag, q);
        setMedBagStatus('ready');
      }).catch(() => setMedBagStatus('error'));
    }

    const cachedActiveDx = loadCache<ActiveDxQ>(CACHE_KEYS.active_dx);
    if (cachedActiveDx) {
      setActiveDxQuestion(cachedActiveDx.data);
      setActiveDxAnsweredIdx(cachedActiveDx.answeredIdx ?? null);
      setActiveDxStatus('ready');
      if (cachedActiveDx.answeredIdx !== null && cachedActiveDx.answeredIdx !== undefined) {
        const seeded = loadCachedStats('active_dx');
        if (seeded) setActiveDxStats(seeded);
        fetchGlobalStats('active_dx', cachedActiveDx.data.correct_index).then(({ stats }) => {
          setActiveDxStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setActiveDxStatus('loading');
      fetchOrCreateBlock<ActiveDxQ>('active_dx', generateActiveDx).then((q) => {
        setActiveDxQuestion(q);
        saveCache(CACHE_KEYS.active_dx, q);
        setActiveDxStatus('ready');
      }).catch(() => setActiveDxStatus('error'));
    }

    const cachedConcept = loadCache<ConceptQ>(CACHE_KEYS.concept);
    if (cachedConcept) {
      setConceptQuestion(cachedConcept.data);
      setConceptAnsweredIdx(cachedConcept.answeredIdx ?? null);
      setConceptStatus('ready');
      if (cachedConcept.answeredIdx !== null && cachedConcept.answeredIdx !== undefined) {
        const seeded = loadCachedStats('concept');
        if (seeded) setConceptStats(seeded);
        fetchGlobalStats('concept', cachedConcept.data.correct_index).then(({ stats }) => {
          setConceptStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        });
      }
    } else {
      setConceptStatus('loading');
      fetchOrCreateBlock<ConceptQ>('concept', generateConcept).then((q) => {
        setConceptQuestion(q);
        saveCache(CACHE_KEYS.concept, q);
        setConceptStatus('ready');
      }).catch(() => setConceptStatus('error'));
    }

    // Fetch all participant counts for grid tiles
    const fetchParticipants = async () => {
      const t = getToday();
      const base = getParticipantBase();
      try {
        const { data } = await supabase
          .from('daily_responses')
          .select('question_type')
          .eq('question_date', t)
          .in('question_type', ['bls', 'als', 'med_v3', 'improvised', 'red_flag', 'spot_error', 'med_bag', 'active_dx', 'concept']);
        if (!data) return;
        const counts: Record<string, number> = {};
        data.forEach((r: { question_type: string }) => {
          counts[r.question_type] = (counts[r.question_type] ?? 0) + 1;
        });
        setBlockParticipants({
          A: ((counts['bls'] ?? 0) + (counts['als'] ?? 0)) + base,
          B: (counts['med_v3'] ?? 0) + base,
          C: (counts['improvised'] ?? 0) + base,
          D: (counts['red_flag'] ?? 0) + base,
          E: (counts['spot_error'] ?? 0) + base,
          F: (counts['med_bag'] ?? 0) + base,
          G: (counts['active_dx'] ?? 0) + base,
          H: (counts['concept'] ?? 0) + base,
        });
      } catch { /* noop */ }
    };
    fetchParticipants();

    // Check competition participation
    if (!isCompetitionOptedOut()) {
      const effective = getEffectiveProfile();
      if (effective) {
        setCompetitionProfile(effective);
        setRememberProfile(effective.isPermanent);
      } else {
        const t = setTimeout(() => setShowCompetitionJoin(true), 700);
        return () => clearTimeout(t);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Real-time participant count updates
  useEffect(() => {
    if (!isOpen) return;
    const refreshParticipants = async () => {
      const t = getToday();
      const base = getParticipantBase();
      try {
        const { data } = await supabase
          .from('daily_responses')
          .select('question_type')
          .eq('question_date', t)
          .in('question_type', ['bls', 'als', 'med_v3', 'improvised', 'red_flag', 'spot_error', 'med_bag', 'active_dx', 'concept']);
        if (!data) return;
        const counts: Record<string, number> = {};
        data.forEach((r: { question_type: string }) => {
          counts[r.question_type] = (counts[r.question_type] ?? 0) + 1;
        });
        setBlockParticipants({
          A: ((counts['bls'] ?? 0) + (counts['als'] ?? 0)) + base,
          B: (counts['med_v3'] ?? 0) + base,
          C: (counts['improvised'] ?? 0) + base,
          D: (counts['red_flag'] ?? 0) + base,
          E: (counts['spot_error'] ?? 0) + base,
          F: (counts['med_bag'] ?? 0) + base,
          G: (counts['active_dx'] ?? 0) + base,
          H: (counts['concept'] ?? 0) + base,
        });
      } catch { /* noop */ }
    };
    const channel = supabase
      .channel('daily_responses_participants')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'daily_responses' }, refreshParticipants)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Track block open time for competition timing
  useEffect(() => {
    if (activeBlock !== null) {
      blockReadyTimeRef.current[activeBlock] = Date.now();
    }
  }, [activeBlock]);

  // Leaderboard — fetch + realtime subscription
  useEffect(() => {
    if (!isOpen) return;
    const fetchLeaderboard = async () => {
      try {
        const { data } = await supabase
          .from('daily_competition')
          .select('display_name, city, correct_answers, total_time_seconds, answers_count')
          .eq('competition_date', getToday())
          .order('correct_answers', { ascending: false })
          .order('total_time_seconds', { ascending: true })
          .limit(12);
        if (data) {
          setLeaderboard(
            (data as CompetitionEntry[])
              .filter((e) => !isBlockedName(e.display_name) && !(e.city && isBlockedName(e.city)))
              .slice(0, 3),
          );
        }
      } catch { /* noop */ }
    };
    fetchLeaderboard();
    const channel = supabase
      .channel('daily_competition_lb')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_competition' }, fetchLeaderboard)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Reset on close
  useEffect(() => {
    if (!isOpen) {
      setActiveBlock(null);
      setClinicalCategory(null); setClinicalStatus('idle'); setClinicalQuestion(null);
      setClinicalAnsweredIdx(null); setClinicalTimeTaken(null); setShowClinicalExpl(false);
      setGlobalStats(null); setIsStatsOffline(false);
      setMedStatus('idle'); setMedData(null); setMedAnsweredIdx(null); setShowMedExpl(false); setMedStats(null);
      setImprovStatus('idle'); setImprovQuestion(null); setImprovAnsweredIdx(null); setShowImprovExpl(false); setImprovStats(null);
      setRedStatus('idle'); setRedQuestion(null); setRedAnsweredIdx(null); setShowRedExpl(false); setRedStats(null);
      setSpotStatus('idle'); setSpotQuestion(null); setSpotAnsweredIdx(null); setShowSpotExpl(false); setSpotStats(null);
      setMedBagStatus('idle'); setMedBagQuestion(null); setMedBagAnsweredIdx(null); setShowMedBagExpl(false); setMedBagStats(null); setActiveMedPopup(null);
      setActiveDxStatus('idle'); setActiveDxQuestion(null); setActiveDxAnsweredIdx(null); setShowActiveDxExpl(false); setActiveDxStats(null); setActiveDxPopup(null);
      setConceptStatus('idle'); setConceptQuestion(null); setConceptAnsweredIdx(null); setShowConceptExpl(false); setConceptStats(null);
      setShowSuccess(false);
      setShowCompetitionJoin(false);
      setCompetitionJoinName('');
      setCompetitionJoinCity('');
      setRememberProfile(true);
      setCompetitionProfile(null);
      setLeaderboard([]);
      perBlockTimeRef.current = {};
      blockReadyTimeRef.current = {};
    }
  }, [isOpen]);

  // Mark streak as soon as any question is answered (regardless of score)
  useEffect(() => {
    if (anyAnswered) {
      const s = markDayComplete();
      setStreak(s.streak);
      setCompletedDates(s.completedDates ?? []);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyAnswered]);

  // Trigger success screen — only once per day, never on re-open from cache
  useEffect(() => {
    if (allAnswered && !showSuccess && !hasSeenSuccessToday()) {
      const t = setTimeout(() => {
        setShowSuccess(true);
        markSuccessSeenToday();
        trackEvent('daily_challenge_all_blocks_complete', { score });
      }, 700);
      return () => clearTimeout(t);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allAnswered, showSuccess]);

  // Re-validate B/C/D freshness when their block is opened (handles date rollover while modal stays mounted)
  useEffect(() => {
    if (!isOpen || activeBlock === null) return;

    if (activeBlock === 'B' && medStatus !== 'loading') {
      if (!loadCache<MedOfDay>(CACHE_KEYS.med)) {
        setMedStatus('loading'); setMedData(null); setMedAnsweredIdx(null);
        fetchOrCreateBlock<MedOfDay>('med_v4', generateMed)
          .then(med => { setMedData(med); saveCache(CACHE_KEYS.med, med); setMedStatus('ready'); })
          .catch(() => setMedStatus('error'));
      }
    } else if (activeBlock === 'C' && improvStatus !== 'loading') {
      if (!loadCache<ImprovisedQ>(CACHE_KEYS.improvised)) {
        setImprovStatus('loading'); setImprovQuestion(null); setImprovAnsweredIdx(null);
        fetchOrCreateBlock<ImprovisedQ>('improvised', generateImprovised)
          .then(q => { setImprovQuestion(q); saveCache(CACHE_KEYS.improvised, q); setImprovStatus('ready'); })
          .catch(() => setImprovStatus('error'));
      }
    } else if (activeBlock === 'D' && redStatus !== 'loading') {
      if (!loadCache<RedFlagQ>(CACHE_KEYS.red_flag)) {
        setRedStatus('loading'); setRedQuestion(null); setRedAnsweredIdx(null);
        fetchOrCreateBlock<RedFlagQ>('red_flag', generateRedFlag)
          .then(q => { setRedQuestion(q); saveCache(CACHE_KEYS.red_flag, q); setRedStatus('ready'); })
          .catch(() => setRedStatus('error'));
      }
    } else if (activeBlock === 'E' && spotStatus !== 'loading') {
      if (!loadCache<SpotErrorQ>(CACHE_KEYS.spot_error)) {
        setSpotStatus('loading'); setSpotQuestion(null); setSpotAnsweredIdx(null);
        fetchOrCreateBlock<SpotErrorQ>('spot_error', generateSpotError)
          .then(q => { setSpotQuestion(q); saveCache(CACHE_KEYS.spot_error, q); setSpotStatus('ready'); })
          .catch(() => setSpotStatus('error'));
      }
    } else if (activeBlock === 'F' && medBagStatus !== 'loading') {
      if (!loadCache<MedBagQ>(CACHE_KEYS.med_bag)) {
        setMedBagStatus('loading'); setMedBagQuestion(null); setMedBagAnsweredIdx(null);
        fetchOrCreateBlock<MedBagQ>('med_bag', generateMedBag)
          .then(q => { setMedBagQuestion(q); saveCache(CACHE_KEYS.med_bag, q); setMedBagStatus('ready'); })
          .catch(() => setMedBagStatus('error'));
      }
    } else if (activeBlock === 'G' && activeDxStatus !== 'loading') {
      if (!loadCache<ActiveDxQ>(CACHE_KEYS.active_dx)) {
        setActiveDxStatus('loading'); setActiveDxQuestion(null); setActiveDxAnsweredIdx(null);
        fetchOrCreateBlock<ActiveDxQ>('active_dx', generateActiveDx)
          .then(q => { setActiveDxQuestion(q); saveCache(CACHE_KEYS.active_dx, q); setActiveDxStatus('ready'); })
          .catch(() => setActiveDxStatus('error'));
      }
    } else if (activeBlock === 'H' && conceptStatus !== 'loading') {
      if (!loadCache<ConceptQ>(CACHE_KEYS.concept)) {
        setConceptStatus('loading'); setConceptQuestion(null); setConceptAnsweredIdx(null);
        fetchOrCreateBlock<ConceptQ>('concept', generateConcept)
          .then(q => { setConceptQuestion(q); saveCache(CACHE_KEYS.concept, q); setConceptStatus('ready'); })
          .catch(() => setConceptStatus('error'));
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeBlock]);

  // Live stats channel for Block A
  useEffect(() => {
    if (!isOpen || !clinicalCategory) return;
    const correctIdx = clinicalQuestion?.correct_index ?? null;
    const today = getToday();
    const channel = supabase
      .channel(`daily_responses:${clinicalCategory}:${today}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'daily_responses', filter: `question_date=eq.${today}` }, (payload) => {
        const row = payload.new as { question_type?: string; answer_index?: number };
        if (row.question_type !== clinicalCategory) return;
        const ai = Number(row.answer_index);
        setGlobalStats((prev) => {
          const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
          const counts = [...base.answer_counts];
          if (Number.isInteger(ai) && ai >= 0 && ai <= 3) counts[ai] = (counts[ai] ?? 0) + 1;
          return { total: base.total + 1, correct: base.correct + (correctIdx !== null && ai === correctIdx ? 1 : 0), answer_counts: counts };
        });
        setIsStatsOffline(false);
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [isOpen, clinicalCategory, clinicalQuestion?.correct_index]);

  // ── Competition join handler ──
  const handleJoinCompetition = useCallback(() => {
    const name = competitionJoinName.trim();
    if (!name) return;
    const city = competitionJoinCity.trim();
    if (isBlockedName(name)) {
      setCompetitionJoinError(t('dcInvalidName'));
      return;
    }
    if (city && isBlockedName(city)) {
      setCompetitionJoinError(t('dcInvalidCity'));
      return;
    }
    setCompetitionJoinError(null);
    const profile = { name, city };
    localStorage.removeItem(COMPETITION_OPT_OUT_KEY);
    if (rememberProfile) {
      localStorage.setItem(COMPETITION_PROFILE_KEY, JSON.stringify(profile));
      localStorage.removeItem(getTodayProfileKey());
    } else {
      localStorage.removeItem(COMPETITION_PROFILE_KEY);
      localStorage.setItem(getTodayProfileKey(), JSON.stringify(profile));
    }
    setCompetitionProfile(profile);
    setShowCompetitionJoin(false);
  }, [competitionJoinName, competitionJoinCity, rememberProfile, t]);

  const openEditProfile = useCallback(() => {
    const effective = getEffectiveProfile();
    setCompetitionJoinName(effective?.name ?? '');
    setCompetitionJoinCity(effective?.city ?? '');
    setRememberProfile(effective?.isPermanent ?? true);
    setCompetitionJoinError(null);
    setShowCompetitionJoin(true);
  }, []);

  // ── Block A handlers ──
  const loadClinicalCategory = useCallback(async (cat: ClinicalCategory) => {
    setClinicalCategory(cat);
    setClinicalAnsweredIdx(null);
    setClinicalTimeTaken(null);
    setShowClinicalExpl(false);
    trackEvent('daily_challenge_category_selected', { category: cat });

    const seeded = loadCachedStats(cat);
    setGlobalStats(seeded);

    const cached = loadCache<ClinicalQuestion>(CACHE_KEYS[cat]);
    if (cached) {
      setClinicalQuestion(cached.data);
      if (cached.answeredIdx !== null && cached.answeredIdx !== undefined) {
        setClinicalAnsweredIdx(cached.answeredIdx);
        setClinicalTimeTaken(cached.timeTaken ?? null);
      } else {
        setClinicalAnsweredIdx(null);
        setClinicalTimeTaken(null);
        questionStartRef.current = Date.now();
      }
      setClinicalStatus('ready');
      fetchGlobalStats(cat, cached.data.correct_index).then(({ stats, offline }) => {
        setGlobalStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        setIsStatsOffline(offline);
      });
      return;
    }

    setClinicalStatus('loading');
    try {
      const q = await fetchOrCreateClinical(cat);
      setClinicalQuestion(q);
      saveCache(CACHE_KEYS[cat], q, null);
      setClinicalStatus('ready');
      questionStartRef.current = Date.now();
      fetchGlobalStats(cat, q.correct_index).then(({ stats, offline }) => {
        setGlobalStats((prev) => (prev && stats.total < prev.total ? prev : stats));
        setIsStatsOffline(offline);
      });
    } catch (err) {
      console.error('[DailyChallengeModal] clinical question generation failed:', err);
      setClinicalStatus('error');
    }
  }, []);

  const handleClinicalAnswer = useCallback(async (idx: number) => {
    if (!clinicalQuestion || !clinicalCategory || clinicalAnsweredIdx !== null) return;
    const elapsed = questionStartRef.current ? Math.round((Date.now() - questionStartRef.current) / 1000) : 0;
    const isCorrect = idx === clinicalQuestion.correct_index;
    setClinicalAnsweredIdx(idx);
    setClinicalTimeTaken(elapsed);
    saveCache(CACHE_KEYS[clinicalCategory], clinicalQuestion, idx, elapsed);
    setGlobalStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    setIsStatsOffline(false);
    trackEvent('daily_challenge_complete', { category: clinicalCategory, is_correct: isCorrect, time_taken: elapsed });
    perBlockTimeRef.current['A'] = elapsed;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse(clinicalCategory, isCorrect, elapsed, idx);
    const { stats, offline } = await fetchGlobalStats(clinicalCategory, clinicalQuestion.correct_index);
    setGlobalStats((prev) => (prev && stats.total < prev.total ? prev : stats));
    setIsStatsOffline(offline);
  }, [clinicalQuestion, clinicalCategory, clinicalAnsweredIdx, competitionProfile, score, blocksCompleted]);

  // ── Block B handler ──
  const handleMedAnswer = useCallback(async (idx: number) => {
    if (!medData || medAnsweredIdx !== null) return;
    const isCorrect = idx === medData.correct_index;
    setMedAnsweredIdx(idx);
    saveCache(CACHE_KEYS.med, medData, idx);
    setMedStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    setBlockParticipants((prev) => ({ ...prev, B: (prev.B ?? 0) + 1 }));
    trackEvent('daily_challenge_med_answered', { correct: isCorrect });
    perBlockTimeRef.current['B'] = blockReadyTimeRef.current['B']
      ? Math.round((Date.now() - blockReadyTimeRef.current['B']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('med_v3', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('med_v3', medData.correct_index);
    setMedStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [medData, medAnsweredIdx, competitionProfile, score, blocksCompleted]);

  // ── Block C handler ──
  const handleImprovAnswer = useCallback(async (idx: number) => {
    if (!improvQuestion || improvAnsweredIdx !== null) return;
    const isCorrect = idx === improvQuestion.correct_index;
    setImprovAnsweredIdx(idx);
    saveCache(CACHE_KEYS.improvised, improvQuestion, idx);
    setImprovStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    setBlockParticipants((prev) => ({ ...prev, C: (prev.C ?? 0) + 1 }));
    trackEvent('daily_challenge_improvised_answered', { correct: isCorrect });
    perBlockTimeRef.current['C'] = blockReadyTimeRef.current['C']
      ? Math.round((Date.now() - blockReadyTimeRef.current['C']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('improvised', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('improvised', improvQuestion.correct_index);
    setImprovStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [improvQuestion, improvAnsweredIdx, competitionProfile, score, blocksCompleted]);

  // ── Block D handler ──
  const handleRedAnswer = useCallback(async (idx: number) => {
    if (!redQuestion || redAnsweredIdx !== null) return;
    const isCorrect = idx === redQuestion.correct_index;
    setRedAnsweredIdx(idx);
    saveCache(CACHE_KEYS.red_flag, redQuestion, idx);
    setRedStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    setBlockParticipants((prev) => ({ ...prev, D: (prev.D ?? 0) + 1 }));
    trackEvent('daily_challenge_redflag_answered', { correct: isCorrect });
    perBlockTimeRef.current['D'] = blockReadyTimeRef.current['D']
      ? Math.round((Date.now() - blockReadyTimeRef.current['D']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('red_flag', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('red_flag', redQuestion.correct_index);
    setRedStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [redQuestion, redAnsweredIdx, competitionProfile, score, blocksCompleted]);

  // ── Block E handler ──
  const handleSpotAnswer = useCallback(async (idx: number) => {
    if (!spotQuestion || spotAnsweredIdx !== null) return;
    const isCorrect = idx === spotQuestion.correct_index;
    setSpotAnsweredIdx(idx);
    saveCache(CACHE_KEYS.spot_error, spotQuestion, idx);
    setSpotStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    trackEvent('daily_challenge_spot_answered', { correct: isCorrect });
    perBlockTimeRef.current['E'] = blockReadyTimeRef.current['E']
      ? Math.round((Date.now() - blockReadyTimeRef.current['E']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('spot_error', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('spot_error', spotQuestion.correct_index);
    setSpotStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [spotQuestion, spotAnsweredIdx, competitionProfile, score, blocksCompleted]);

  // ── Block F handler ──
  const handleMedBagAnswer = useCallback(async (idx: number) => {
    if (!medBagQuestion || medBagAnsweredIdx !== null) return;
    const isCorrect = idx === medBagQuestion.correct_index;
    setMedBagAnsweredIdx(idx);
    saveCache(CACHE_KEYS.med_bag, medBagQuestion, idx);
    setMedBagStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    trackEvent('daily_challenge_medbag_answered', { correct: isCorrect });
    perBlockTimeRef.current['F'] = blockReadyTimeRef.current['F']
      ? Math.round((Date.now() - blockReadyTimeRef.current['F']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('med_bag', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('med_bag', medBagQuestion.correct_index);
    setMedBagStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [medBagQuestion, medBagAnsweredIdx, competitionProfile, score, blocksCompleted]);

  const handleActiveDxAnswer = useCallback(async (idx: number) => {
    if (!activeDxQuestion || activeDxAnsweredIdx !== null) return;
    const isCorrect = idx === activeDxQuestion.correct_index;
    setActiveDxAnsweredIdx(idx);
    saveCache(CACHE_KEYS.active_dx, activeDxQuestion, idx);
    setActiveDxStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    trackEvent('daily_challenge_activedx_answered', { correct: isCorrect });
    perBlockTimeRef.current['G'] = blockReadyTimeRef.current['G']
      ? Math.round((Date.now() - blockReadyTimeRef.current['G']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('active_dx', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('active_dx', activeDxQuestion.correct_index);
    setActiveDxStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [activeDxQuestion, activeDxAnsweredIdx, competitionProfile, score, blocksCompleted]);

  const handleConceptAnswer = useCallback(async (idx: number) => {
    if (!conceptQuestion || conceptAnsweredIdx !== null) return;
    const isCorrect = idx === conceptQuestion.correct_index;
    setConceptAnsweredIdx(idx);
    saveCache(CACHE_KEYS.concept, conceptQuestion, idx);
    setConceptStats((prev) => {
      const base = prev ?? { total: 0, correct: 0, answer_counts: [0, 0, 0, 0] };
      const counts = [...base.answer_counts];
      counts[idx] = (counts[idx] ?? 0) + 1;
      return { total: base.total + 1, correct: base.correct + (isCorrect ? 1 : 0), answer_counts: counts };
    });
    trackEvent('daily_challenge_concept_answered', { correct: isCorrect });
    perBlockTimeRef.current['H'] = blockReadyTimeRef.current['H']
      ? Math.round((Date.now() - blockReadyTimeRef.current['H']) / 1000) : 0;
    if (competitionProfile) {
      const totalTime = (Object.values(perBlockTimeRef.current) as number[]).reduce((a, b) => a + (b ?? 0), 0);
      upsertCompetitionEntry(competitionProfile, score + (isCorrect ? 1 : 0), totalTime, blocksCompleted + 1);
    }
    await saveClinicalResponse('concept', isCorrect, 0, idx);
    const { stats } = await fetchGlobalStats('concept', conceptQuestion.correct_index);
    setConceptStats((prev) => (prev && stats.total < prev.total ? prev : stats));
  }, [conceptQuestion, conceptAnsweredIdx, competitionProfile, score, blocksCompleted]);

  if (!isOpen) return null;

  // ── Expanded block header ──
  const renderExpandedHeader = (blockId: BlockId) => {
    const cfg = BLOCK_CONFIGS[blockId];
    const isAnswered = blockIsAnswered(blockId);
    const isCorrect = blockIsCorrect(blockId);

    return (
      <div className="ios-safe-header shrink-0 flex items-center gap-3 px-4 py-3 border-b border-line">
        <HapticButton
          onClick={() => setActiveBlock(null)}
          hapticPattern={8}
          pressScale={0.9}
          className="w-9 h-9 rounded-xl bg-surface border border-line flex items-center justify-center text-fg-muted hover:text-fg transition-colors shrink-0"
        >
          <ChevronLeft size={18} />
        </HapticButton>
        <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${cfg.iconBg} border ${cfg.iconBorder}`}>
          {cfg.icon}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-fg font-black text-[15px] leading-tight truncate">{cfg.blockTitle}</p>
        </div>
        {isAnswered && (
          isCorrect
            ? <CheckCircle size={18} className="text-green-800 dark:text-green-400 shrink-0" />
            : <XCircle size={18} className="text-red-700 dark:text-red-400 shrink-0" />
        )}
        <button
          onClick={onClose}
          className="w-9 h-9 rounded-full bg-surface border border-line flex items-center justify-center active:scale-90 transition-transform text-fg-muted hover:text-fg shrink-0"
          aria-label={t('dcClose')}
        >
          <X size={18} />
        </button>
      </div>
    );
  };

  // ── Block A content ──
  const renderBlockA = () => (
    <div className="flex flex-col gap-5">
      {!clinicalCategory && (
        <div className="flex flex-col gap-4">
          <p className="text-fg-muted text-sm font-semibold text-center">{t('dcPickCategory')}</p>
          <div className="flex gap-3">
            {(['bls', 'als'] as ClinicalCategory[]).map((cat) => (
              <HapticButton
                key={cat}
                onClick={() => loadClinicalCategory(cat)}
                hapticPattern={10}
                pressScale={0.94}
                className={`flex-1 py-6 rounded-2xl border flex flex-col items-center gap-1.5 ${
                  cat === 'bls'
                    ? 'bg-blue-500/10 border-blue-500/25 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20'
                    : 'bg-red-500/10 border-red-500/25 text-red-700 dark:text-red-300 hover:bg-red-500/20'
                }`}
              >
                <span className="text-3xl leading-none">{cat === 'bls' ? '🫀' : '⚡'}</span>
                <span className="text-2xl font-black leading-none">{CATEGORY_LABELS[cat]}</span>
                <span className="text-[11px] font-semibold opacity-55">{t(CATEGORY_FULL[cat])}</span>
              </HapticButton>
            ))}
          </div>
        </div>
      )}

      {clinicalCategory && clinicalStatus === 'loading' && (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-fg/50 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcGeneratingQuestion')}</p>
        </div>
      )}

      {clinicalCategory && clinicalStatus === 'error' && (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcQuestionLoadError')}</p>
          <HapticButton onClick={() => loadClinicalCategory(clinicalCategory)} hapticPattern={10} pressScale={0.95}
            className="flex items-center gap-2 px-4 py-2 rounded-full bg-amber-400/15 border border-amber-400/30 text-amber-800 dark:text-amber-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      )}

      {clinicalCategory && clinicalStatus === 'ready' && clinicalQuestion && (
        <>
          {/* Category toggle tabs — always clickable */}
          <div className="flex gap-3 self-stretch">
            {(['bls', 'als'] as ClinicalCategory[]).map((cat) => (
              <button
                key={cat}
                onClick={() => loadClinicalCategory(cat)}
                className={`flex-1 py-3.5 rounded-2xl border-2 flex flex-col items-center gap-1 transition-all ${
                  clinicalCategory === cat
                    ? cat === 'bls'
                      ? 'bg-blue-500/20 border-blue-500/60 text-blue-700 dark:text-blue-300 shadow-[0_0_16px_rgba(59,130,246,0.25)]'
                      : 'bg-red-500/20 border-red-500/60 text-red-700 dark:text-red-300 shadow-[0_0_16px_rgba(239,68,68,0.25)]'
                    : 'bg-fg/5 border-fg/15 text-fg-muted hover:bg-fg/10'
                }`}
              >
                <span className="text-2xl leading-none">{cat === 'bls' ? '🫀' : '⚡'}</span>
                <span className="text-base font-black leading-none">{CATEGORY_LABELS[cat]}</span>
                <span className="text-[10px] font-semibold opacity-60">{t(CATEGORY_FULL[cat])}</span>
              </button>
            ))}
          </div>

          {/* Live participants */}
          <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
            <Users size={11} className="text-fg-muted shrink-0" />
            <span className="text-[10px] text-fg-muted font-semibold">{isStatsOffline ? t('dcConnecting') : t('dcParticipants')}</span>
            <motion.span key={clinicalParticipantCount} initial={{ scale: 0.9, opacity: 0.7 }} animate={{ scale: 1, opacity: 1 }}
              className="text-[11px] font-black text-fg tabular-nums">{clinicalParticipantCount.toLocaleString(locale)}
            </motion.span>
            {!isStatsOffline && <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />}
          </div>

          {/* Result banner */}
          {clinicalIsAnswered && (
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
              className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${
                clinicalAnsweredIdx === clinicalQuestion.correct_index
                  ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'
              }`}
            >
              {clinicalAnsweredIdx === clinicalQuestion.correct_index
                ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" />
                : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
              <div className="flex-1">
                <span className={`font-black text-base ${clinicalAnsweredIdx === clinicalQuestion.correct_index ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
                  {clinicalAnsweredIdx === clinicalQuestion.correct_index ? t('dcCorrectAnswer') : t('dcWrongAnswer')}
                </span>
                {clinicalTimeTaken !== null && (
                  <div className="flex items-center gap-1 mt-0.5 text-fg-muted/55 text-[10px]">
                    <Clock size={9} /><span>{t('dcAnsweredIn', { seconds: clinicalTimeTaken })}</span>
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {/* Trap warning */}
          {!clinicalIsAnswered && (
            <div className="flex items-center gap-3 rounded-2xl bg-orange-500/8 border border-orange-400/20 px-4 py-3">
              <span className="text-lg shrink-0">⚠️</span>
              <div>
                <span className="text-orange-800 dark:text-orange-300/90 text-sm font-bold">{t('dcTrickyTitle')}</span>
                <span className="block text-orange-800 dark:text-orange-200/50 text-xs mt-0.5">{t('dcTrickyHint')}</span>
              </div>
            </div>
          )}

          {/* Question — accent-colored card */}
          <div
            className={`rounded-3xl border p-5 ${clinicalCategory === 'als' ? 'bg-gradient-to-b from-red-100 dark:from-red-950/40 to-page/60 border-red-400/30' : 'bg-gradient-to-b from-amber-100 dark:from-amber-950/40 to-page/60 border-amber-400/30'}`}
          >
            <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{clinicalQuestion.question}</p>
          </div>

          {/* Divider */}
          <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

          <MCQOptions
            options={clinicalQuestion.options}
            correctIndex={clinicalQuestion.correct_index}
            answeredIdx={clinicalAnsweredIdx}
            onAnswer={handleClinicalAnswer}
            stats={globalStats}
          />

          {clinicalIsAnswered && !showClinicalExpl && (
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35 }}>
              <HapticButton onClick={() => setShowClinicalExpl(true)} hapticPattern={10} pressScale={0.96}
                className="w-full flex items-center justify-center gap-2 rounded-2xl bg-amber-400/15 border border-amber-400/35 px-4 py-3.5 text-amber-800 dark:text-amber-300 font-bold text-sm">
                <Brain size={15} />{t('dcShowExplanation')}
              </HapticButton>
            </motion.div>
          )}
        </>
      )}
    </div>
  );

  // ── Block B content ──
  const renderBlockB = () => {
    if (medStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-green-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcGeneratingMed')}</p>
        </div>
      );
    }
    if (medStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton
            onClick={() => { setMedStatus('loading'); setMedData(null); fetchOrCreateBlock<MedOfDay>('med_v4', generateMed).then(med => { setMedData(med); saveCache(CACHE_KEYS.med, med); setMedStatus('ready'); }).catch(() => setMedStatus('error')); }}
            hapticPattern={10} pressScale={0.95}
            className="flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-400/15 border border-emerald-400/30 text-emerald-700 dark:text-emerald-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!medData) return null;

    const medCorrect = medAnsweredIdx === medData.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Drug header — name + class + description */}
        <div dir="rtl" className="rounded-3xl bg-gradient-to-b from-emerald-100 dark:from-emerald-950/55 to-page border border-emerald-500/35 p-5"
          style={{ boxShadow: '0 0 28px rgba(16,185,129,0.14)' }}>
          <div className="flex items-center gap-3 mb-3">
            <div className="w-11 h-11 rounded-xl bg-emerald-400/20 border border-emerald-400/35 flex items-center justify-center shrink-0"
              style={{ boxShadow: '0 0 16px rgba(16,185,129,0.3)' }}>
              <Pill size={20} className="text-emerald-700 dark:text-emerald-400" />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-emerald-700 dark:text-emerald-200 font-black text-xl leading-tight" dir="rtl">
                {medData.name_he ?? medData.name.replace(/\s*\(.*\)/, '').trim()}
              </span>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-emerald-700 dark:text-emerald-300/80 text-[13px] font-semibold leading-tight">
                  {medData.name_en ?? (medData.name.match(/\(([^)]+)\)/)?.[1] ?? '')}
                </span>
                <button
                  onClick={() => {
                    const nameToSpeak = medData.name_en ?? (medData.name.match(/\(([^)]+)\)/)?.[1] ?? medData.name);
                    const utter = new SpeechSynthesisUtterance(nameToSpeak);
                    utter.lang = 'en-US';
                    utter.rate = 0.85;
                    window.speechSynthesis.cancel();
                    window.speechSynthesis.speak(utter);
                  }}
                  className="flex items-center justify-center w-6 h-6 rounded-full bg-emerald-400/15 border border-emerald-400/30 hover:bg-emerald-400/25 active:scale-90 transition-all shrink-0"
                  aria-label={t('dcPronounceMed')}
                >
                  <Volume2 size={12} className="text-emerald-700 dark:text-emerald-400" />
                </button>
              </div>
              <p className="text-emerald-700 dark:text-emerald-400/70 text-[11px] font-semibold mt-0.5 leading-tight" dir="rtl">{medData.drug_class}</p>
            </div>
          </div>
          {medData.description && (
            <>
              <div className="h-px bg-emerald-500/20 mb-3" />
              <p className="text-fg/85 text-[14px] font-medium leading-relaxed" dir="rtl">{medData.description}</p>
            </>
          )}
        </div>

        {/* Participant count */}
        {blockParticipants['B'] !== undefined && blockParticipants['B'] > 0 && (
          <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
            <Users size={11} className="text-fg-muted shrink-0" />
            <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
            <span className="text-[11px] font-black text-fg tabular-nums">{(blockParticipants['B'] ?? 0).toLocaleString(locale)}</span>
          </div>
        )}

        {/* Result banner */}
        {medIsAnswered && (
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${
              medCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'
            }`}
          >
            {medCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${medCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {medCorrect ? t('dcCorrectAnswer') : t('dcWrongAnswer')}
            </span>
          </motion.div>
        )}

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-emerald-100 dark:from-emerald-950/40 to-page/60 border border-emerald-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{medData.question}</p>
        </div>

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={medData.options}
          correctIndex={medData.correct_index}
          answeredIdx={medAnsweredIdx}
          onAnswer={handleMedAnswer}
          stats={medStats}
          accentCorrect="border-emerald-400/55 bg-emerald-500/12 text-emerald-700 dark:text-emerald-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {/* Clinical pearl + emergency note — distinct framed cards */}
        {medIsAnswered && (
          <motion.div
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 }}
            className="flex flex-col gap-3"
          >
            {/* Pearl card */}
            <div className="rounded-2xl overflow-hidden border border-emerald-500/40"
              style={{ boxShadow: '0 0 20px rgba(16,185,129,0.12)' }}>
              <div className="bg-emerald-500/20 px-4 py-2.5 flex items-center gap-2 border-b border-emerald-500/25">
                <Brain size={14} className="text-emerald-700 dark:text-emerald-300 shrink-0" />
                <p className="text-emerald-700 dark:text-emerald-200 text-xs font-black uppercase tracking-widest">{t('dcClinicalPearl')}</p>
              </div>
              <div className="bg-emerald-100/70 dark:bg-emerald-950/30 px-4 py-3.5">
                <p className="text-fg/90 text-[14px] leading-relaxed font-medium" dir="rtl">{medData.clinical_pearl}</p>
              </div>
            </div>
            {/* Emergency note card */}
            <div className="rounded-2xl overflow-hidden border border-amber-500/40"
              style={{ boxShadow: '0 0 20px rgba(245,158,11,0.12)' }}>
              <div className="bg-amber-500/20 px-4 py-2.5 flex items-center gap-2 border-b border-amber-500/25">
                <AlertTriangle size={14} className="text-amber-800 dark:text-amber-300 shrink-0" />
                <p className="text-amber-800 dark:text-amber-200 text-xs font-black uppercase tracking-widest">{t('dcWarning')}</p>
              </div>
              <div className="bg-amber-100/70 dark:bg-amber-950/25 px-4 py-3.5">
                <p className="text-fg/90 text-[14px] leading-relaxed font-medium" dir="rtl">{medData.emergency_note}</p>
              </div>
            </div>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block C content ──
  const renderBlockC = () => {
    if (improvStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-teal-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcGeneratingScenario')}</p>
        </div>
      );
    }
    if (improvStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setImprovStatus('loading'); fetchOrCreateBlock<ImprovisedQ>('improvised', generateImprovised).then(q => { setImprovQuestion(q); saveCache(CACHE_KEYS.improvised, q); setImprovStatus('ready'); }).catch(() => setImprovStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-teal-400/15 border border-teal-400/30 text-teal-700 dark:text-teal-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!improvQuestion) return null;

    const improvCorrect = improvAnsweredIdx === improvQuestion.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Game explanation */}
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-teal-500/8 border border-teal-400/20">
          <Wrench size={14} className="text-teal-700 dark:text-teal-400 shrink-0" />
          <p className="text-teal-700 dark:text-teal-300/80 text-[13px] font-semibold leading-snug">{t('dcImprovIntro')}</p>
        </div>

        {/* Participant count */}
        {blockParticipants['C'] !== undefined && blockParticipants['C'] > 0 && (
          <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
            <Users size={11} className="text-fg-muted shrink-0" />
            <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
            <span className="text-[11px] font-black text-fg tabular-nums">{(blockParticipants['C'] ?? 0).toLocaleString(locale)}</span>
          </div>
        )}

        {/* Scenario card */}
        <div className="rounded-3xl bg-gradient-to-b from-teal-100 dark:from-teal-950/50 to-page border border-teal-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(20,184,166,0.12)' }}>
          <div className="flex items-center gap-2 mb-3">
            <Wrench size={14} className="text-teal-700 dark:text-teal-400 shrink-0" />
            <p className="text-teal-700 dark:text-teal-400 text-[11px] font-black uppercase tracking-widest">{t('dcBlockImprovised')}</p>
          </div>
          <p className="text-fg/90 text-[15px] leading-[1.65] font-medium" dir="rtl">{improvQuestion.scenario}</p>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-teal-100 dark:from-teal-950/40 to-page/60 border border-teal-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{improvQuestion.question}</p>
        </div>

        {/* Result banner */}
        {improvIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${improvCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {improvCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${improvCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {improvCorrect ? t('dcImprovCorrect') : t('dcImprovWrong')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={improvQuestion.options}
          correctIndex={improvQuestion.correct_index}
          answeredIdx={improvAnsweredIdx}
          onAnswer={handleImprovAnswer}
          stats={improvStats}
          accentCorrect="border-teal-400/55 bg-teal-500/12 text-teal-700 dark:text-teal-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {improvIsAnswered && !showImprovExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowImprovExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-teal-400/15 border border-teal-400/35 py-3.5 text-teal-700 dark:text-teal-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block D content ──
  const renderBlockD = () => {
    if (redStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-orange-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcLoadingCase')}</p>
        </div>
      );
    }
    if (redStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setRedStatus('loading'); setRedQuestion(null); fetchOrCreateBlock<RedFlagQ>('red_flag', generateRedFlag).then(q => { setRedQuestion(q); saveCache(CACHE_KEYS.red_flag, q); setRedStatus('ready'); }).catch(() => setRedStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-orange-400/15 border border-orange-400/30 text-orange-800 dark:text-orange-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!redQuestion) return null;

    return (
      <div className="flex flex-col gap-5">
        {/* Participant count */}
        {blockParticipants['D'] !== undefined && blockParticipants['D'] > 0 && (
          <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
            <Users size={11} className="text-fg-muted shrink-0" />
            <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
            <span className="text-[11px] font-black text-fg tabular-nums">{(blockParticipants['D'] ?? 0).toLocaleString(locale)}</span>
          </div>
        )}

        {/* Scenario card */}
        <div className="rounded-3xl bg-gradient-to-b from-orange-100 dark:from-orange-950/50 to-page border border-orange-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(249,115,22,0.12)' }}>
          <div className="flex items-center gap-2 mb-3">
            <OctagonAlert size={14} className="text-orange-700 dark:text-orange-400 shrink-0" />
            <p className="text-orange-700 dark:text-orange-400 text-[11px] font-black uppercase tracking-widest">{t('dcEmergencyCase')}</p>
          </div>
          <p className="text-fg/90 text-[15px] leading-[1.65] font-medium" dir="rtl">{redQuestion.scenario}</p>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-orange-100 dark:from-orange-950/40 to-page/60 border border-orange-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{redQuestion.question}</p>
        </div>

        {/* Result banner */}
        {redIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${redAnsweredIdx === redQuestion.correct_index ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {redAnsweredIdx === redQuestion.correct_index ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${redAnsweredIdx === redQuestion.correct_index ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {redAnsweredIdx === redQuestion.correct_index ? t('dcRedFlagCorrect') : t('dcWrongShort')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={redQuestion.options}
          correctIndex={redQuestion.correct_index}
          answeredIdx={redAnsweredIdx}
          onAnswer={handleRedAnswer}
          stats={redStats}
          accentCorrect="border-orange-400/55 bg-orange-500/12 text-orange-800 dark:text-orange-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {redIsAnswered && !showRedExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowRedExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-orange-400/15 border border-orange-400/35 py-3.5 text-orange-800 dark:text-orange-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowClinicalExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block E content ──
  const renderBlockE = () => {
    if (spotStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-rose-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcGeneratingScenario')}</p>
        </div>
      );
    }
    if (spotStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setSpotStatus('loading'); fetchOrCreateBlock<SpotErrorQ>('spot_error', generateSpotError).then(q => { setSpotQuestion(q); saveCache(CACHE_KEYS.spot_error, q); setSpotStatus('ready'); }).catch(() => setSpotStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-rose-400/15 border border-rose-400/30 text-rose-700 dark:text-rose-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!spotQuestion) return null;

    const spotCorrect = spotAnsweredIdx === spotQuestion.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Game explanation */}
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-rose-500/8 border border-rose-400/20">
          <Search size={14} className="text-rose-700 dark:text-rose-400 shrink-0" />
          <p className="text-rose-700 dark:text-rose-300/80 text-[13px] font-semibold leading-snug">{t('dcSpotIntro')}</p>
        </div>

        {/* Participant count */}
        {blockParticipants['E'] !== undefined && blockParticipants['E'] > 0 && (
          <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
            <Users size={11} className="text-fg-muted shrink-0" />
            <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
            <span className="text-[11px] font-black text-fg tabular-nums">{(blockParticipants['E'] ?? 0).toLocaleString(locale)}</span>
          </div>
        )}

        {/* Scenario card */}
        <div className="rounded-3xl bg-gradient-to-b from-rose-100 dark:from-rose-950/50 to-page border border-rose-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(244,63,94,0.12)' }}>
          {spotQuestion.dispatch_opener ? (
            <>
              <p className="text-rose-700 dark:text-rose-200/90 text-[14px] font-semibold leading-relaxed mb-3" dir="rtl">{spotQuestion.dispatch_opener}</p>
              <div className="h-px bg-rose-500/20 mb-3" />
            </>
          ) : null}
          <p className="text-fg/90 text-[14px] leading-[1.65] font-medium" dir="rtl">{spotQuestion.scenario}</p>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-rose-100 dark:from-rose-950/40 to-page/60 border border-rose-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{spotQuestion.question}</p>
        </div>

        {/* Result banner */}
        {spotIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${spotCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {spotCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${spotCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {spotCorrect ? t('dcSpotCorrect') : t('dcNotQuiteSeeExplanation')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={spotQuestion.options}
          correctIndex={spotQuestion.correct_index}
          answeredIdx={spotAnsweredIdx}
          onAnswer={handleSpotAnswer}
          stats={spotStats}
          accentCorrect="border-rose-400/55 bg-rose-500/12 text-rose-700 dark:text-rose-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {spotIsAnswered && !showSpotExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowSpotExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-rose-400/15 border border-rose-400/35 py-3.5 text-rose-700 dark:text-rose-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowClinicalExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block F content ──
  const renderBlockF = () => {
    if (medBagStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-indigo-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcGeneratingMedBag')}</p>
        </div>
      );
    }
    if (medBagStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setMedBagStatus('loading'); fetchOrCreateBlock<MedBagQ>('med_bag', generateMedBag).then(q => { setMedBagQuestion(q); saveCache(CACHE_KEYS.med_bag, q); setMedBagStatus('ready'); }).catch(() => setMedBagStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-indigo-400/15 border border-indigo-400/30 text-indigo-700 dark:text-indigo-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!medBagQuestion) return null;

    const medBagCorrect = medBagAnsweredIdx === medBagQuestion.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Game explanation */}
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-indigo-500/8 border border-indigo-400/20">
          <Stethoscope size={14} className="text-indigo-700 dark:text-indigo-400 shrink-0" />
          <p className="text-indigo-700 dark:text-indigo-300/80 text-[13px] font-semibold leading-snug">{t('dcMedBagIntro')}</p>
        </div>

        {/* Participant count — always show at least PARTICIPANT_BASE */}
        <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
          <Users size={11} className="text-fg-muted shrink-0" />
          <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
          <motion.span
            key={blockParticipants['F'] ?? getParticipantBase()}
            initial={{ scale: 0.9, opacity: 0.7 }}
            animate={{ scale: 1, opacity: 1 }}
            className="text-[11px] font-black text-fg tabular-nums"
          >
            {(blockParticipants['F'] ?? getParticipantBase()).toLocaleString(locale)}
          </motion.span>
        </div>

        {/* Situation card */}
        <div className="rounded-3xl bg-gradient-to-b from-indigo-100 dark:from-indigo-950/50 to-page border border-indigo-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(99,102,241,0.12)' }}>
          <p className="text-indigo-700 dark:text-indigo-200/70 text-[11px] font-black uppercase tracking-widest mb-2">{t('dcSituation')}</p>
          <p className="text-fg/90 text-[14px] leading-[1.65] font-medium" dir="rtl">{medBagQuestion.situation}</p>
        </div>

        {/* Medications card */}
        <div className="rounded-3xl bg-gradient-to-b from-surface-2 to-page border border-fg/[0.12] p-5">
          <div className="flex items-center justify-between mb-3">
            <p className="text-fg/50 text-[11px] font-black uppercase tracking-widest">{t('dcMedsOnTable')}</p>
            <span className="text-indigo-700 dark:text-indigo-400/60 text-[10px] font-semibold flex items-center gap-1"><Info size={9} />{t('dcTapForDetails')}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {medBagQuestion.medications.map((med, i) => (
              <button
                key={i}
                onClick={() => setActiveMedPopup(activeMedPopup === med ? null : med)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border transition-all active:scale-95 ${activeMedPopup === med ? 'bg-indigo-500/30 border-indigo-400/60' : 'bg-indigo-500/15 border-indigo-400/30'}`}
              >
                <Pill size={12} className="text-indigo-700 dark:text-indigo-300 shrink-0" />
                <span className="text-indigo-700 dark:text-indigo-200 text-[13px] font-bold">{med}</span>
              </button>
            ))}
          </div>
          <AnimatePresence>
            {activeMedPopup && (
              <motion.div
                key={activeMedPopup}
                initial={{ opacity: 0, y: -6, height: 0 }}
                animate={{ opacity: 1, y: 0, height: 'auto' }}
                exit={{ opacity: 0, y: -6, height: 0 }}
                transition={{ duration: 0.2 }}
                className="mt-3 overflow-hidden"
              >
                <div className="rounded-2xl bg-indigo-100/70 dark:bg-indigo-950/70 border border-indigo-400/25 px-4 py-3">
                  <div className="flex items-center gap-2 mb-1.5">
                    <Pill size={11} className="text-indigo-700 dark:text-indigo-300 shrink-0" />
                    <span className="text-indigo-700 dark:text-indigo-200 text-[12px] font-black">{activeMedPopup}</span>
                  </div>
                  {medBagQuestion.med_descriptions?.[activeMedPopup] ? (
                    <p className="text-fg/70 text-[12px] leading-relaxed" dir="rtl">{medBagQuestion.med_descriptions[activeMedPopup]}</p>
                  ) : (
                    <p className="text-fg/35 text-[11px] leading-relaxed">{t('dcDescriptionLater')}</p>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-indigo-100 dark:from-indigo-950/40 to-page/60 border border-indigo-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{medBagQuestion.question}</p>
        </div>

        {/* Result banner */}
        {medBagIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${medBagCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {medBagCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${medBagCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {medBagCorrect ? t('dcMedBagCorrect') : t('dcNotQuiteSeeExplanation')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcCriticalDanger')}</p>

        <MCQOptions
          options={medBagQuestion.options}
          correctIndex={medBagQuestion.correct_index}
          answeredIdx={medBagAnsweredIdx}
          onAnswer={handleMedBagAnswer}
          stats={medBagStats}
          accentCorrect="border-indigo-400/55 bg-indigo-500/12 text-indigo-700 dark:text-indigo-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {medBagIsAnswered && !showMedBagExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowMedBagExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-indigo-400/15 border border-indigo-400/35 py-3.5 text-indigo-700 dark:text-indigo-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block G content ──
  const renderBlockG = () => {
    if (activeDxStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-cyan-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcLoadingDiagnoses')}</p>
        </div>
      );
    }
    if (activeDxStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setActiveDxStatus('loading'); fetchOrCreateBlock<ActiveDxQ>('active_dx', generateActiveDx).then(q => { setActiveDxQuestion(q); saveCache(CACHE_KEYS.active_dx, q); setActiveDxStatus('ready'); }).catch(() => setActiveDxStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-cyan-400/15 border border-cyan-400/30 text-cyan-700 dark:text-cyan-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!activeDxQuestion) return null;

    const activeDxCorrect = activeDxAnsweredIdx === activeDxQuestion.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Game explanation */}
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-cyan-500/8 border border-cyan-400/20">
          <ClipboardList size={14} className="text-cyan-700 dark:text-cyan-400 shrink-0" />
          <p className="text-cyan-700 dark:text-cyan-300/80 text-[13px] font-semibold leading-snug">{t('dcActiveDxIntro')}</p>
        </div>

        {/* Participant count — always show at least PARTICIPANT_BASE */}
        <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
          <Users size={11} className="text-fg-muted shrink-0" />
          <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
          <motion.span
            key={blockParticipants['G'] ?? getParticipantBase()}
            initial={{ scale: 0.9, opacity: 0.7 }}
            animate={{ scale: 1, opacity: 1 }}
            className="text-[11px] font-black text-fg tabular-nums"
          >
            {(blockParticipants['G'] ?? getParticipantBase()).toLocaleString(locale)}
          </motion.span>
        </div>

        {/* Active diagnoses list — plain, like a real medical record printout.
            Tap a term to see its meaning (helps you read/decode the abbreviations). */}
        <div className="rounded-3xl bg-gradient-to-b from-cyan-100 dark:from-cyan-950/50 to-page border border-cyan-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(34,211,238,0.12)' }}>
          <div className="flex items-center justify-between mb-3">
            <p className="text-cyan-700 dark:text-cyan-200/70 text-[11px] font-black uppercase tracking-widest">{t('dcActiveDxList')}</p>
            <span className="text-cyan-700 dark:text-cyan-400/60 text-[10px] font-semibold flex items-center gap-1"><Info size={9} />{t('dcTapForDetails')}</span>
          </div>
          <ul className="flex flex-col gap-1.5">
            {activeDxQuestion.diagnoses.map((dx, i) => (
              <li key={i}>
                <button
                  onClick={() => setActiveDxPopup(activeDxPopup === dx ? null : dx)}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl border transition-all active:scale-[0.99] ${activeDxPopup === dx ? 'bg-cyan-500/20 border-cyan-400/50' : 'border-transparent hover:bg-fg/5'}`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shrink-0" />
                  <span className="text-fg/90 text-[15px] font-bold tracking-wide" dir="ltr">{dx}</span>
                </button>
                <AnimatePresence>
                  {activeDxPopup === dx && (
                    <motion.div
                      initial={{ opacity: 0, y: -4, height: 0 }}
                      animate={{ opacity: 1, y: 0, height: 'auto' }}
                      exit={{ opacity: 0, y: -4, height: 0 }}
                      transition={{ duration: 0.2 }}
                      className="overflow-hidden"
                    >
                      <p className="text-cyan-700 dark:text-cyan-200/90 text-[13px] leading-relaxed px-4 pt-1 pb-2" dir="rtl">
                        {activeDxQuestion.diagnosis_meanings?.[dx] ?? ''}
                      </p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            ))}
          </ul>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-cyan-100 dark:from-cyan-950/40 to-page/60 border border-cyan-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{activeDxQuestion.question}</p>
        </div>

        {/* Result banner */}
        {activeDxIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${activeDxCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {activeDxCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${activeDxCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {activeDxCorrect ? t('dcCorrectAnswer') : t('dcNotQuiteSeeExplanation')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={activeDxQuestion.options}
          correctIndex={activeDxQuestion.correct_index}
          answeredIdx={activeDxAnsweredIdx}
          onAnswer={handleActiveDxAnswer}
          stats={activeDxStats}
          accentCorrect="border-cyan-400/55 bg-cyan-500/12 text-cyan-700 dark:text-cyan-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {activeDxIsAnswered && !showActiveDxExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowActiveDxExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-cyan-400/15 border border-cyan-400/35 py-3.5 text-cyan-700 dark:text-cyan-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block H content ──
  const renderBlockH = () => {
    if (conceptStatus === 'loading') {
      return (
        <div className="flex flex-col items-center gap-3 py-10">
          <div className="w-10 h-10 rounded-full border-2 border-fg/10 border-t-violet-400/60 animate-spin" />
          <p className="text-fg-muted text-xs font-semibold">{t('dcLoadingConcept')}</p>
        </div>
      );
    }
    if (conceptStatus === 'error') {
      return (
        <div className="flex flex-col items-center gap-3 py-8">
          <XCircle size={28} className="text-red-700 dark:text-red-400" />
          <p className="text-fg-muted text-xs text-center">{t('dcLoadError')}</p>
          <HapticButton onClick={() => { setConceptStatus('loading'); fetchOrCreateBlock<ConceptQ>('concept', generateConcept).then(q => { setConceptQuestion(q); saveCache(CACHE_KEYS.concept, q); setConceptStatus('ready'); }).catch(() => setConceptStatus('error')); }} hapticPattern={10} pressScale={0.95} className="flex items-center gap-2 px-4 py-2 rounded-full bg-violet-400/15 border border-violet-400/30 text-violet-700 dark:text-violet-300 font-bold text-xs">
            <RefreshCw size={13} />{t('dcTryAgain')}
          </HapticButton>
        </div>
      );
    }
    if (!conceptQuestion) return null;

    const conceptCorrect = conceptAnsweredIdx === conceptQuestion.correct_index;

    return (
      <div className="flex flex-col gap-5">
        {/* Game explanation */}
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-violet-500/8 border border-violet-400/20">
          <BookOpen size={14} className="text-violet-700 dark:text-violet-400 shrink-0" />
          <p className="text-violet-700 dark:text-violet-300/80 text-[13px] font-semibold leading-snug">{t('dcConceptIntro')}</p>
        </div>

        {/* Participant count */}
        <div className="self-center flex items-center gap-2 rounded-full bg-fg/5 border border-fg/10 px-3.5 py-1.5">
          <Users size={11} className="text-fg-muted shrink-0" />
          <span className="text-[10px] text-fg-muted font-semibold">{t('dcParticipants')}</span>
          <motion.span
            key={blockParticipants['H'] ?? getParticipantBase()}
            initial={{ scale: 0.9, opacity: 0.7 }}
            animate={{ scale: 1, opacity: 1 }}
            className="text-[11px] font-black text-fg tabular-nums"
          >
            {(blockParticipants['H'] ?? getParticipantBase()).toLocaleString(locale)}
          </motion.span>
        </div>

        {/* Topic card */}
        <div className="rounded-3xl bg-gradient-to-b from-violet-100 dark:from-violet-950/50 to-page border border-violet-500/30 p-5"
          style={{ boxShadow: '0 0 26px rgba(167,139,250,0.12)' }}>
          <p className="text-violet-700 dark:text-violet-200/70 text-[11px] font-black uppercase tracking-widest mb-2">{t('dcConceptOfDay')}</p>
          <p className="text-fg/90 text-[16px] leading-[1.5] font-black text-center" dir="rtl">{conceptQuestion.topic}</p>
        </div>

        {/* Question */}
        <div className="rounded-3xl bg-gradient-to-b from-violet-100 dark:from-violet-950/40 to-page/60 border border-violet-400/30 p-5">
          <p className="text-fg font-black text-[17px] leading-[1.55] text-center" dir="rtl">{conceptQuestion.question}</p>
        </div>

        {/* Result banner */}
        {conceptIsAnswered && (
          <motion.div initial={{ opacity: 0, scale: 0.95, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            className={`flex items-center gap-3 rounded-2xl px-5 py-3.5 border ${conceptCorrect ? 'bg-green-500/15 border-green-500/35' : 'bg-red-500/12 border-red-500/30'}`}>
            {conceptCorrect ? <CheckCircle size={20} className="text-green-800 dark:text-green-400 shrink-0" /> : <XCircle size={20} className="text-red-700 dark:text-red-400 shrink-0" />}
            <span className={`font-black text-base ${conceptCorrect ? 'text-green-800 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
              {conceptCorrect ? t('dcCorrectAnswer') : t('dcNotQuiteSeeExplanation')}
            </span>
          </motion.div>
        )}

        <p className="text-center text-fg/25 text-[11px] font-semibold tracking-widest uppercase">{t('dcChooseAnswer')}</p>

        <MCQOptions
          options={conceptQuestion.options}
          correctIndex={conceptQuestion.correct_index}
          answeredIdx={conceptAnsweredIdx}
          onAnswer={handleConceptAnswer}
          stats={conceptStats}
          accentCorrect="border-violet-400/55 bg-violet-500/12 text-violet-700 dark:text-violet-100"
          accentWrong="border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-200"
        />

        {conceptIsAnswered && !showConceptExpl && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <HapticButton onClick={() => setShowConceptExpl(true)} hapticPattern={10} pressScale={0.96}
              className="w-full flex items-center justify-center gap-2 rounded-2xl bg-violet-400/15 border border-violet-400/35 py-3.5 text-violet-700 dark:text-violet-300 font-bold text-sm">
              <Brain size={14} />{t('dcShowExplanation')}
            </HapticButton>
          </motion.div>
        )}
      </div>
    );
  };

  // ── Block status helpers (for grid cards) ──
  const blockStatus = (id: BlockId): LoadStatus => {
    if (id === 'A') return clinicalStatus === 'idle' ? 'ready' : clinicalStatus;
    if (id === 'B') return medStatus;
    if (id === 'C') return improvStatus;
    if (id === 'D') return redStatus;
    if (id === 'E') return spotStatus;
    if (id === 'F') return medBagStatus;
    if (id === 'G') return activeDxStatus;
    return conceptStatus;
  };

  const blockIsAnswered = (id: BlockId): boolean => {
    if (id === 'A') return clinicalIsAnswered;
    if (id === 'B') return medIsAnswered;
    if (id === 'C') return improvIsAnswered;
    if (id === 'D') return redIsAnswered;
    if (id === 'E') return spotIsAnswered;
    if (id === 'F') return medBagIsAnswered;
    if (id === 'G') return activeDxIsAnswered;
    return conceptIsAnswered;
  };

  const blockIsCorrect = (id: BlockId): boolean => {
    if (id === 'A') return clinicalIsAnswered && clinicalAnsweredIdx === clinicalQuestion?.correct_index;
    if (id === 'B') return medIsAnswered && medAnsweredIdx === medData?.correct_index;
    if (id === 'C') return improvIsAnswered && improvAnsweredIdx === improvQuestion?.correct_index;
    if (id === 'D') return redIsAnswered && redAnsweredIdx === redQuestion?.correct_index;
    if (id === 'E') return spotIsAnswered && spotAnsweredIdx === spotQuestion?.correct_index;
    if (id === 'F') return medBagIsAnswered && medBagAnsweredIdx === medBagQuestion?.correct_index;
    if (id === 'G') return activeDxIsAnswered && activeDxAnsweredIdx === activeDxQuestion?.correct_index;
    return conceptIsAnswered && conceptAnsweredIdx === conceptQuestion?.correct_index;
  };

  // ─────────────────────────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-page overflow-hidden" dir={dir}>

      {/* ── Header ── only when on grid overview */}
      {activeBlock === null && <div className="ios-safe-header shrink-0 border-b border-line">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center">
              <Trophy size={18} className="text-amber-800 dark:text-amber-400" />
            </div>
            <div>
              <h2 className="text-fg font-black text-lg leading-none">{t('dcTitle')}</h2>
              <p className="text-fg-muted text-[11px] mt-0.5">
                {new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={onClose}
              className="w-10 h-10 rounded-full bg-surface border border-line flex items-center justify-center active:scale-90 transition-transform text-fg-muted hover:text-fg"
              aria-label={t('dcClose')}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Podium leaderboard */}
        <div className="px-4 pb-2 pt-1 relative overflow-hidden">
          {/* Spotlight animation — only when there are real entries */}
          {leaderboard.length > 0 && (
            <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
              {/* Golden glow pulsing behind 1st place (center) */}
              <div className="absolute left-1/2 bottom-0 w-28 h-16 rounded-full"
                style={{
                  background: 'radial-gradient(ellipse, rgba(251,191,36,0.28) 0%, transparent 70%)',
                  animation: 'podium-glow-pulse 2.6s ease-in-out infinite',
                }}
              />
              {/* Sweeping light beam */}
              <div className="absolute inset-y-0 w-12"
                style={{
                  background: 'linear-gradient(90deg, transparent, rgb(var(--fg) / 0.06), transparent)',
                  animation: 'podium-beam 4.5s ease-in-out infinite',
                }}
              />
              {/* Subtle top sparkle on 1st place */}
              <div className="absolute left-1/2 top-0 w-16 h-6 rounded-full"
                style={{
                  background: 'radial-gradient(ellipse, rgba(251,191,36,0.18) 0%, transparent 80%)',
                  animation: 'podium-sparkle 3.2s ease-in-out infinite',
                }}
              />
            </div>
          )}
          {/* grid-cols-3 guarantees all three columns are exactly 1/3 width */}
          <div dir="ltr" className="grid grid-cols-3 gap-2 items-end w-full">

            {/* 2nd place — left column */}
            <div className="flex flex-col">
              <div className="flex flex-col items-center gap-0.5 justify-end min-h-[68px] pb-1">
                {leaderboard[1] ? (
                  <>
                    <span className="text-xl leading-none">🥈</span>
                    <span className="text-fg font-black text-[9px] text-center leading-tight w-full px-1 break-words whitespace-normal">{leaderboard[1].display_name}</span>
                    {leaderboard[1].city ? <span className="text-fg-muted text-[9px] leading-none break-words whitespace-normal w-full text-center">{leaderboard[1].city}</span> : <span className="h-3" />}
                    <span className="text-slate-600 dark:text-slate-300 text-[10px] font-bold leading-none">{leaderboard[1].correct_answers}/{leaderboard[1].answers_count}</span>
                  </>
                ) : (
                  <>
                    <span className="text-xl leading-none opacity-20">🥈</span>
                    <span className="text-fg-subtle/40 text-[10px]">—</span>
                  </>
                )}
              </div>
              <div className={`h-10 rounded-t-xl flex items-center justify-center ${leaderboard[1] ? 'bg-slate-400/25 dark:bg-slate-500/25 border border-slate-400/30 dark:border-slate-400/30' : 'bg-fg/[0.03] border border-fg/[0.08]'}`}>
                <span className={`text-base font-black ${leaderboard[1] ? 'text-slate-600 dark:text-slate-300' : 'text-fg/15'}`}>2</span>
              </div>
            </div>

            {/* 1st place — center column, tallest bar */}
            <div className="flex flex-col">
              <div className="flex flex-col items-center gap-0.5 justify-end min-h-[68px] pb-1">
                {leaderboard[0] ? (
                  <>
                    <span className="text-2xl leading-none">🥇</span>
                    <span className="text-fg font-black text-[10px] text-center leading-tight w-full px-1 break-words whitespace-normal">{leaderboard[0].display_name}</span>
                    {leaderboard[0].city ? <span className="text-fg-muted text-[9px] leading-none break-words whitespace-normal w-full text-center">{leaderboard[0].city}</span> : <span className="h-3" />}
                    <span className="text-amber-800 dark:text-amber-400 text-[11px] font-black leading-none">{leaderboard[0].correct_answers}/{leaderboard[0].answers_count}</span>
                  </>
                ) : (
                  <>
                    <span className="text-2xl leading-none opacity-20">🥇</span>
                    <span className="text-fg-subtle/40 text-[10px]">—</span>
                  </>
                )}
              </div>
              <div className={`h-16 rounded-t-xl flex items-center justify-center ${leaderboard[0] ? 'bg-amber-400/18 border border-amber-400/35 shadow-[0_0_18px_rgba(251,191,36,0.14)]' : 'bg-fg/[0.03] border border-fg/[0.08]'}`}>
                <span className={`text-2xl font-black ${leaderboard[0] ? 'text-amber-800 dark:text-amber-400' : 'text-fg/15'}`}>1</span>
              </div>
            </div>

            {/* 3rd place — right column */}
            <div className="flex flex-col">
              <div className="flex flex-col items-center gap-0.5 justify-end min-h-[68px] pb-1">
                {leaderboard[2] ? (
                  <>
                    <span className="text-lg leading-none">🥉</span>
                    <span className="text-fg font-bold text-[9px] text-center leading-tight w-full px-1 break-words whitespace-normal">{leaderboard[2].display_name}</span>
                    {leaderboard[2].city ? <span className="text-fg-muted text-[9px] leading-none break-words whitespace-normal w-full text-center">{leaderboard[2].city}</span> : <span className="h-3" />}
                    <span className="text-orange-800 dark:text-orange-300 text-[10px] font-bold leading-none">{leaderboard[2].correct_answers}/{leaderboard[2].answers_count}</span>
                  </>
                ) : (
                  <>
                    <span className="text-lg leading-none opacity-20">🥉</span>
                    <span className="text-fg-subtle/40 text-[10px]">—</span>
                  </>
                )}
              </div>
              <div className={`h-10 rounded-t-xl flex items-center justify-center ${leaderboard[2] ? 'bg-orange-400/15 border border-orange-400/25' : 'bg-fg/[0.03] border border-fg/[0.08]'}`}>
                <span className={`text-base font-black ${leaderboard[2] ? 'text-orange-700 dark:text-orange-400' : 'text-fg/15'}`}>3</span>
              </div>
            </div>

          </div>

          {/* Edit profile link */}
          <div className="flex justify-center mt-1">
            {competitionProfile ? (
              <button
                onClick={openEditProfile}
                className="flex items-center gap-1.5 text-fg-muted/70 text-xs font-semibold hover:text-fg transition-colors py-1.5 px-3 rounded-xl hover:bg-fg/[0.06] active:scale-95"
              >
                <span>✏️</span>
                <span>{t('dcParticipant', { name: competitionProfile.name + (competitionProfile.city ? ` · ${competitionProfile.city}` : '') })}</span>
              </button>
            ) : !isCompetitionOptedOut() ? (
              <button
                onClick={() => setShowCompetitionJoin(true)}
                className="flex items-center gap-1.5 text-amber-800 dark:text-amber-400/60 text-xs font-semibold hover:text-amber-700/90 dark:hover:text-amber-400/90 transition-colors py-1.5 px-3 rounded-xl hover:bg-amber-400/8 active:scale-95"
              >
                <Trophy size={11} />
                <span>{t('dcJoinCompetition')}</span>
              </button>
            ) : (
              <button
                onClick={() => setShowCompetitionJoin(true)}
                className="flex items-center justify-center w-7 h-7 rounded-lg text-fg-muted/35 hover:text-fg-muted/70 hover:bg-fg/[0.06] active:scale-90 transition-all"
                title={t('dcJoinCompetition')}
              >
                <Pencil size={11} />
              </button>
            )}
          </div>
        </div>

        {/* Streak strip — 7 day dots */}
        {(() => {
          const dayLabels = t('dcDayLabels').split(',');
          const days = Array.from({ length: 7 }, (_, i) => {
            const d = new Date();
            d.setDate(d.getDate() - (6 - i));
            const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            return { date, label: dayLabels[d.getDay()], isToday: i === 6 };
          });
          const currentStreak = allAnswered ? streak : streak;
          return (
            <div className="px-4 pb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" style={{ direction: 'ltr' }}>
                {days.map(({ date, label, isToday }) => {
                  const done = completedDates.includes(date) || (isToday && anyAnswered);
                  return (
                    <div key={date} className="flex flex-col items-center gap-0.5">
                      <motion.div
                        animate={done ? { scale: [1, 1.15, 1] } : {}}
                        transition={{ duration: 0.3 }}
                        className={[
                          'w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-black transition-colors duration-300',
                          done
                            ? 'bg-orange-500 text-white'
                            : isToday
                            ? 'border border-orange-400/50 bg-orange-400/10 text-orange-700 dark:text-orange-400/60'
                            : 'bg-fg/[0.06] text-transparent',
                        ].join(' ')}
                      >
                        {done ? '✓' : isToday ? '◦' : ''}
                      </motion.div>
                      <span className={`text-[8px] font-semibold leading-none ${isToday ? 'text-orange-800 dark:text-orange-300/80' : done ? 'text-orange-700 dark:text-orange-400/50' : 'text-fg-subtle'}`}>
                        {label}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Flame size={13} className={currentStreak > 0 ? 'text-orange-700 dark:text-orange-400' : 'text-fg-subtle'} />
                <span className={`font-black text-xs ${currentStreak > 0 ? 'text-orange-800 dark:text-orange-300' : 'text-fg-subtle'}`}>
                  {t('dcStreakDays', { count: currentStreak })}
                </span>
              </div>
            </div>
          );
        })()}

      </div>}

      {/* ── Body ── */}
      <div className="flex-1 min-h-0 relative overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {activeBlock === null ? (
            /* ═══ GRID VIEW ═══ */
            <motion.div
              key="grid"
              variants={gridVariants}
              initial="hidden"
              animate="show"
              exit="exit"
              className="absolute inset-0 p-4"
            >
              <div className="grid grid-cols-2 grid-rows-4 gap-3 h-full">
                {(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as BlockId[]).map((id) => (
                  <GridCard
                    key={id}
                    config={BLOCK_CONFIGS[id]}
                    status={blockStatus(id)}
                    isAnswered={blockIsAnswered(id)}
                    isCorrect={blockIsCorrect(id)}
                    participantCount={blockParticipants[id]}
                    onClick={() => setActiveBlock(id)}
                  />
                ))}
              </div>
            </motion.div>
          ) : (
            /* ═══ EXPANDED BLOCK VIEW ═══ */
            <motion.div
              key={activeBlock}
              variants={expandedVariants}
              initial="hidden"
              animate="show"
              exit="exit"
              className="absolute inset-0 flex flex-col"
            >
              {renderExpandedHeader(activeBlock)}
              <div className="flex-1 overflow-y-auto">
                <div className="p-5 pb-12">
                  {activeBlock === 'A' && renderBlockA()}
                  {activeBlock === 'B' && renderBlockB()}
                  {activeBlock === 'C' && renderBlockC()}
                  {activeBlock === 'D' && renderBlockD()}
                  {activeBlock === 'E' && renderBlockE()}
                  {activeBlock === 'F' && renderBlockF()}
                  {activeBlock === 'G' && renderBlockG()}
                  {activeBlock === 'H' && renderBlockH()}
                </div>
              </div>

              {/* Back to grid — shown after answering */}
              {blockIsAnswered(activeBlock) && (
                <motion.div
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.5 }}
                  className="shrink-0 px-4 pb-6 pt-2 border-t border-line"
                >
                  <HapticButton
                    onClick={() => setActiveBlock(null)}
                    hapticPattern={10}
                    pressScale={0.97}
                    className="w-full py-3 rounded-2xl bg-fg/[0.06] border border-fg/[0.12] text-fg-muted font-bold text-sm flex items-center justify-center gap-2"
                  >
                    <ChevronLeft size={16} />
                    {t('dcBackToList')}
                  </HapticButton>
                </motion.div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Modals ── */}
      <AnimatePresence>
        {showClinicalExpl && clinicalQuestion && clinicalCategory && clinicalAnsweredIdx !== null && (
          <ExplanationModal
            explanation={clinicalQuestion.clinical_explanation}
            category={clinicalCategory}
            isCorrect={clinicalAnsweredIdx === clinicalQuestion.correct_index}
            onClose={() => setShowClinicalExpl(false)}
          />
        )}
        {showMedExpl && medData && medAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={`${medData.clinical_pearl} ${medData.emergency_note}`}
            isCorrect={medAnsweredIdx === medData.correct_index}
            accentColor="green"
            onClose={() => setShowMedExpl(false)}
          />
        )}
        {showImprovExpl && improvQuestion && improvAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={improvQuestion.explanation}
            isCorrect={improvAnsweredIdx === improvQuestion.correct_index}
            accentColor="green"
            onClose={() => setShowImprovExpl(false)}
          />
        )}
        {showRedExpl && redQuestion && redAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={redQuestion.explanation}
            isCorrect={redAnsweredIdx === redQuestion.correct_index}
            accentColor="orange"
            onClose={() => setShowRedExpl(false)}
          />
        )}
        {showSpotExpl && spotQuestion && spotAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={spotQuestion.explanation}
            isCorrect={spotAnsweredIdx === spotQuestion.correct_index}
            accentColor="purple"
            onClose={() => setShowSpotExpl(false)}
          />
        )}
        {showMedBagExpl && medBagQuestion && medBagAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={medBagQuestion.explanation}
            isCorrect={medBagAnsweredIdx === medBagQuestion.correct_index}
            accentColor="purple"
            onClose={() => setShowMedBagExpl(false)}
          />
        )}
        {showActiveDxExpl && activeDxQuestion && activeDxAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={activeDxQuestion.explanation}
            isCorrect={activeDxAnsweredIdx === activeDxQuestion.correct_index}
            accentColor="purple"
            onClose={() => setShowActiveDxExpl(false)}
          />
        )}
        {showConceptExpl && conceptQuestion && conceptAnsweredIdx !== null && (
          <SimpleExplanationModal
            explanation={conceptQuestion.explanation}
            isCorrect={conceptAnsweredIdx === conceptQuestion.correct_index}
            accentColor="purple"
            onClose={() => setShowConceptExpl(false)}
          />
        )}
        {showSuccess && (
          <SuccessScreen
            score={score}
            streak={streak}
            onClose={() => setShowSuccess(false)}
          />
        )}
        {showCompetitionJoin && (
          <motion.div
            key="competition-join"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-sm flex items-center justify-center p-6" // theme-ok: modal scrim
            dir={dir}
            onClick={e => { if (e.target === e.currentTarget) setShowCompetitionJoin(false); }}
          >
            <motion.div
              initial={{ scale: 0.88, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 10 }}
              transition={{ type: 'spring', stiffness: 320, damping: 28 }}
              className="relative bg-page border border-amber-400/25 rounded-3xl p-6 w-full max-w-sm shadow-[0_0_60px_rgba(251,191,36,0.12)]"
            >
              <button
                type="button"
                onClick={() => setShowCompetitionJoin(false)}
                className="absolute top-3 end-3 w-10 h-10 rounded-full bg-surface border border-line flex items-center justify-center text-fg-muted active:scale-90 transition-transform"
                aria-label={t('dcClose')}
              >
                <X size={18} />
              </button>
              <div className="flex flex-col items-center gap-5">
                <div className="w-16 h-16 rounded-2xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center shadow-[0_0_24px_rgba(251,191,36,0.2)]">
                  <Trophy size={30} className="text-amber-800 dark:text-amber-400" />
                </div>
                <div className="text-center">
                  <h3 className="text-fg font-black text-xl leading-tight">
                    {competitionProfile ? t('dcEditDetails') : t('dcDailyCompetition')}
                  </h3>
                  {!competitionProfile && (
                    <>
                      <p className="text-fg/80 text-base font-semibold mt-2 leading-snug">
                        {t('dcCompeteHeadline')}
                      </p>
                      <p className="text-fg-muted text-sm mt-1 leading-relaxed">
                        {t('dcCompeteSub')}
                      </p>
                    </>
                  )}
                </div>
                <div className="flex flex-col gap-3 w-full">
                  <input
                    type="text"
                    placeholder={t('dcNamePlaceholder')}
                    value={competitionJoinName}
                    onChange={e => { setCompetitionJoinName(e.target.value); setCompetitionJoinError(null); }}
                    className="w-full border border-fg/[0.12] rounded-2xl px-4 py-3.5 text-sm focus:outline-none focus:border-amber-400/50 bg-fg/[0.08] text-fg placeholder:text-fg-subtle transition-colors"
                    dir="auto"
                    autoComplete="off"
                  />
                  <input
                    type="text"
                    placeholder={t('dcCityPlaceholder')}
                    value={competitionJoinCity}
                    onChange={e => { setCompetitionJoinCity(e.target.value); setCompetitionJoinError(null); }}
                    className="w-full border border-fg/[0.12] rounded-2xl px-4 py-3.5 text-sm focus:outline-none focus:border-amber-400/50 bg-fg/[0.08] text-fg placeholder:text-fg-subtle transition-colors"
                    dir="auto"
                    autoComplete="off"
                    onKeyDown={e => e.key === 'Enter' && handleJoinCompetition()}
                  />

                  {competitionJoinError && (
                    <p className="text-red-700 dark:text-red-400 text-sm font-bold text-start leading-snug" role="alert">
                      {competitionJoinError}
                    </p>
                  )}

                  {/* Remember me checkbox */}
                  <button
                    onClick={() => setRememberProfile(p => !p)}
                    className="flex items-center gap-3 w-full py-2 text-start"
                  >
                    <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition-colors ${rememberProfile ? 'bg-amber-400 border-amber-400' : 'bg-transparent border-fg/30'}`}>
                      {rememberProfile && <span className="text-amber-950 text-xs font-black leading-none">✓</span>}
                    </div>
                    <div className="text-start flex-1">
                      <p className="text-fg text-sm font-semibold leading-tight">{t('dcRememberMe')}</p>
                      <p className="text-fg-muted text-xs mt-0.5">{t('dcRememberMeHint')}</p>
                    </div>
                  </button>
                </div>
                <HapticButton
                  onClick={handleJoinCompetition}
                  hapticPattern={15}
                  pressScale={0.96}
                  disabled={!competitionJoinName.trim()}
                  className="w-full py-4 rounded-2xl bg-amber-400 text-amber-950 font-black text-base transition-opacity disabled:opacity-35"
                >
                  {competitionProfile ? t('dcSaveChanges') : t('dcJoinCta')}
                </HapticButton>
                <div className="flex items-center gap-4 -mt-1">
                  <button
                    onClick={() => setShowCompetitionJoin(false)}
                    className="text-fg-muted text-sm font-semibold hover:text-fg transition-colors py-1"
                  >
                    {t('dcCancel')}
                  </button>
                  {!competitionProfile && (
                    <>
                      <span className="text-fg-subtle text-xs">|</span>
                      <button
                        onClick={() => {
                          localStorage.setItem(COMPETITION_OPT_OUT_KEY, 'true');
                          setShowCompetitionJoin(false);
                        }}
                        className="text-fg-muted/60 text-sm font-semibold hover:text-fg-muted transition-colors py-1"
                      >
                        {t('dcDontShowAgain')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
