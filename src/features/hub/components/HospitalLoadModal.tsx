import { useEffect, useState } from 'react';
import { X, Gauge, Building2, Pencil, Check, Clock, AlertCircle } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useModalBackHandler } from '../../../hooks/useModalBackHandler';
import HapticButton from '../../../components/HapticButton';
import { supabase } from '../../../lib/supabase';
import { trackInteraction } from '../../../utils/analytics';
import { useTranslation, useLanguage, translate, type TranslationKey } from '../../../hooks/useTranslation';
import {
  ER_LOAD_HOSPITALS,
  ER_DEPARTMENTS,
  ER_LOAD_LEVELS,
  type ErDepartment,
  type ErLoadLevel,
} from '../data/erLoadHospitals';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const FAVORITES_KEY = 'er_load_favorites_v1';
const RATE_LIMIT_KEY = 'er_load_last_report_v1';
const RATE_LIMIT_MS = 30 * 60 * 1000; // one report per hospital+department per 30 min
const STALE_MS = 3 * 60 * 60 * 1000; // reports older than 3h are shown as stale

// English display names; the Hebrew name stays the stored/database key.
const HOSPITAL_BY_NAME = new Map(ER_LOAD_HOSPITALS.map(h => [h.name, h]));
const MAJOR_HOSPITALS = ER_LOAD_HOSPITALS.filter(h => h.major);
const OTHER_HOSPITALS = ER_LOAD_HOSPITALS.filter(h => !h.major);
const DEPT_KEY: Record<ErDepartment, TranslationKey> = { general: 'refErGeneral', pediatric: 'refErPediatric' };
const LEVEL_KEY: Record<ErLoadLevel, TranslationKey> = { 1: 'refLoadLight', 2: 'refLoadMedium', 3: 'refLoadHeavy' };

function getSessionId(): string {
  const key = 'medic_session_id';
  let id = localStorage.getItem(key);
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(key, id); }
  return id;
}

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveFavorites(names: string[]) {
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(names));
}

function loadRateLimits(): Record<string, number> {
  try {
    const raw = localStorage.getItem(RATE_LIMIT_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function saveRateLimit(key: string) {
  const all = loadRateLimits();
  all[key] = Date.now();
  localStorage.setItem(RATE_LIMIT_KEY, JSON.stringify(all));
}

interface LatestReport {
  load_level: ErLoadLevel;
  created_at: string;
}

type ReportsMap = Record<string, LatestReport | undefined>; // key: `${hospital}::${department}`

function reportKey(hospital: string, department: ErDepartment) {
  return `${hospital}::${department}`;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return translate('now');
  if (mins < 60) return translate('refMinAgo', { n: mins });
  const hours = Math.floor(mins / 60);
  return hours === 1 ? translate('refHourAgo') : translate('refHoursAgo', { n: hours });
}

function formatHHMM(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function HospitalLoadModal({ isOpen, onClose }: Props) {
  useModalBackHandler(isOpen, onClose);
  const t = useTranslation();
  const { isEn } = useLanguage();
  const hospitalName = (name: string) => (isEn && HOSPITAL_BY_NAME.get(name)?.en?.[0]) || name;
  const cityOf = (name: string, city: string) => (isEn && HOSPITAL_BY_NAME.get(name)?.en?.[1]) || city;

  const [favorites, setFavorites] = useState<string[]>(() => loadFavorites());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSelection, setPickerSelection] = useState<string[]>([]);
  const [reports, setReports] = useState<ReportsMap>({});
  const [loading, setLoading] = useState(false);
  const [reportSheet, setReportSheet] = useState<{ hospital: string; department: ErDepartment } | null>(null);
  const [submitState, setSubmitState] = useState<'idle' | 'saving' | 'saved' | 'error' | 'rate-limited'>('idle');

  const fetchReports = async (hospitalNames: string[]) => {
    if (hospitalNames.length === 0) { setReports({}); return; }
    setLoading(true);
    const since = new Date(Date.now() - STALE_MS).toISOString();
    const { data, error } = await supabase
      .from('er_load_reports')
      .select('hospital_name, department, load_level, created_at')
      .in('hospital_name', hospitalNames)
      .gte('created_at', since)
      .order('created_at', { ascending: false });
    setLoading(false);
    if (error) { console.error('[HospitalLoadModal] fetchReports failed:', error.message); return; }
    const map: ReportsMap = {};
    for (const row of data ?? []) {
      const key = reportKey(row.hospital_name, row.department as ErDepartment);
      // rows are ordered newest-first, so the first hit per key is the latest
      if (!map[key]) map[key] = { load_level: row.load_level as ErLoadLevel, created_at: row.created_at as string };
    }
    setReports(map);
  };

  // Escape closes the report sheet
  useEffect(() => {
    if (!reportSheet) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setReportSheet(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reportSheet]);

  useEffect(() => {
    if (!isOpen) return;
    setReportSheet(null); // a sheet left open when the screen was closed does not come back
    trackInteraction('עומסים בבתי חולים', 'emergency_info'); // i18n-ok: analytics label, kept stable
    const favs = loadFavorites();
    setFavorites(favs);
    if (favs.length === 0) {
      setPickerSelection([]);
      setPickerOpen(true);
    } else {
      fetchReports(favs);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const openPickerToEdit = () => {
    setPickerSelection(favorites);
    setPickerOpen(true);
  };

  const confirmPicker = () => {
    saveFavorites(pickerSelection);
    setFavorites(pickerSelection);
    setPickerOpen(false);
    fetchReports(pickerSelection);
  };

  const togglePick = (name: string) => {
    setPickerSelection(prev => prev.includes(name) ? prev.filter(n => n !== name) : [...prev, name]);
  };

  const submitReport = async (level: ErLoadLevel) => {
    if (!reportSheet) return;
    const { hospital, department } = reportSheet;
    const key = reportKey(hospital, department);
    const limits = loadRateLimits();
    const last = limits[key];
    if (last && Date.now() - last < RATE_LIMIT_MS) {
      setSubmitState('rate-limited');
      return;
    }
    setSubmitState('saving');
    const { error } = await supabase.from('er_load_reports').insert({
      hospital_name: hospital,
      department,
      load_level: level,
      session_id: getSessionId(),
    });
    if (error) {
      console.error('[HospitalLoadModal] submitReport failed:', error.message);
      setSubmitState('error');
      return;
    }
    saveRateLimit(key);
    setSubmitState('saved');
    setReports(prev => ({ ...prev, [key]: { load_level: level, created_at: new Date().toISOString() } }));
    setTimeout(() => { setReportSheet(null); setSubmitState('idle'); }, 700);
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-page">
      {/* Header */}
      <div className="ios-safe-header shrink-0 flex items-center justify-between px-4 py-3 border-b border-line">
        <div className="flex items-center gap-2">
          <Gauge size={20} className="text-cyan-700 dark:text-cyan-400" />
          <h2 className="text-fg font-bold text-xl">{t('refErLoadTitle')}</h2>
        </div>
        <div className="flex items-center gap-2">
          {!pickerOpen && (
            <button
              onClick={openPickerToEdit}
              className="w-10 h-10 rounded-full bg-cyan-500/10 border border-cyan-400/30 flex items-center justify-center text-cyan-700 dark:text-cyan-400 active:scale-90 transition-all"
              aria-label={t('refEditFavorites')}
            >
              <Pencil size={16} />
            </button>
          )}
          <HapticButton
            onClick={onClose}
            pressScale={0.88}
            className="w-10 h-10 rounded-full bg-surface-2 border border-line
                       flex items-center justify-center
                       text-fg-muted hover:text-fg"
            aria-label={t('close')}
          >
            <X size={20} />
          </HapticButton>
        </div>
      </div>

      {pickerOpen ? (
        // ── Favorites picker ──────────────────────────────────────────────
        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
          <p className="text-fg-muted text-sm leading-relaxed px-1">
            {t('refPickHospitalsIntro')}
          </p>
          {([
            ['refErMajorHospitals', MAJOR_HOSPITALS],
            ['refErMoreHospitals', OTHER_HOSPITALS],
          ] as const).map(([titleKey, list]) => (
            <div key={titleKey} className="flex flex-col gap-2">
              <p className="text-fg-muted text-xs font-bold px-1 mt-1">{t(titleKey)}</p>
              {list.map(({ name, city }) => {
                const picked = pickerSelection.includes(name);
                return (
                  <button
                    key={name}
                    onClick={() => togglePick(name)}
                    className={`flex items-center justify-between w-full rounded-2xl border p-4 transition-colors text-start
                      ${picked
                        ? 'border-cyan-400/50 bg-cyan-400/10'
                        : 'border-line bg-surface'}`}
                  >
                    <div>
                      <p className="text-fg font-bold text-sm">{hospitalName(name)}</p>
                      <p className="text-fg-muted text-xs mt-0.5">{cityOf(name, city)}</p>
                    </div>
                    <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0
                      ${picked ? 'border-cyan-400 bg-cyan-400' : 'border-line-strong'}`}>
                      {/* theme-ok: white check on the cyan circle */}
                      {picked && <Check size={14} className="text-white" />}
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ) : (
        // ── Dashboard ─────────────────────────────────────────────────────
        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3">
          {loading && favorites.length > 0 && (
            <p className="text-fg-muted text-xs text-center">{t('refLoadingUpdates')}</p>
          )}
          {favorites.length === 0 ? (
            <p className="text-fg-muted text-sm text-center mt-8">
              {t('refNoFavorites')}
            </p>
          ) : (
            favorites.map(hospital => (
              <div
                key={hospital}
                className="shrink-0 bg-surface border border-cyan-400/20 rounded-2xl overflow-hidden shadow-sm"
              >
                {/* Emphasized hospital header */}
                <div className="flex items-center gap-3 px-4 py-3.5 bg-cyan-500/8 dark:bg-cyan-500/10 border-b border-cyan-400/15">
                  <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center shrink-0">
                    <Building2 size={18} className="text-cyan-700 dark:text-cyan-400" />
                  </div>
                  <p className="text-fg font-black text-lg leading-tight">{hospitalName(hospital)}</p>
                </div>

                <div className="divide-y divide-line">
                  {ER_DEPARTMENTS.map(({ key }) => {
                    const report = reports[reportKey(hospital, key)];
                    const levelInfo = report ? ER_LOAD_LEVELS.find(l => l.level === report.load_level) : undefined;
                    return (
                      <div key={key} className="flex flex-col gap-2 px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="text-fg text-sm font-bold">{t(DEPT_KEY[key])}</span>
                          {levelInfo && (
                            <span className={`flex items-center gap-1 text-xs font-bold ${levelInfo.color} ${levelInfo.bg} border ${levelInfo.border} rounded-full px-2 py-0.5`}>
                              <span>{levelInfo.emoji}</span>
                              {t(LEVEL_KEY[levelInfo.level])}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1 text-fg-muted text-[11px]">
                            {report ? (
                              <>
                                <Clock size={11} />
                                {t('refLastUpdate', { ago: timeAgo(report.created_at), time: formatHHMM(report.created_at) })}
                              </>
                            ) : (
                              t('refNoRecentReport')
                            )}
                          </span>
                          <button
                            onClick={() => { setReportSheet({ hospital, department: key }); setSubmitState('idle'); }}
                            className="shrink-0 text-xs font-bold text-cyan-700 dark:text-cyan-400 bg-cyan-500/10 border border-cyan-400/30 rounded-full px-3 py-1.5 active:scale-90 transition-all"
                          >
                            {t('refReport')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}

          <p className="text-fg-muted text-[11px] text-center leading-relaxed mt-2 px-2">
            {t('refUserReportsDisclaimer')}
          </p>
        </div>
      )}

      {/* Sticky bottom action */}
      {pickerOpen ? (
        <div className="shrink-0 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),1rem)] border-t border-line">
          <button
            onClick={confirmPicker}
            disabled={pickerSelection.length === 0}
            className="w-full py-3.5 rounded-xl bg-emt-green text-white font-bold text-lg transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('save')}
          </button>
        </div>
      ) : null}

      {/* Report sheet — full-screen, centered, "experience" style */}
      <AnimatePresence>
        {reportSheet && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[70] flex flex-col bg-page/90 backdrop-blur-md"
            onClick={e => { if (e.target === e.currentTarget) setReportSheet(null); }}
          >
            {/* above the content below, which is pulled up and would otherwise cover the X */}
            <div className="ios-safe-header relative z-10 shrink-0 flex justify-end px-4 py-3">
              <button
                onClick={() => setReportSheet(null)}
                className="w-10 h-10 rounded-full bg-fg/10 flex items-center justify-center text-fg/80 active:scale-90 transition-all"
                aria-label={t('close')}
              >
                <X size={20} />
              </button>
            </div>

            <div
              className="flex-1 flex flex-col items-center justify-center gap-8 px-6 -mt-10"
              onClick={e => { if (e.target === e.currentTarget) setReportSheet(null); }}
            >
              <div className="text-center">
                <p className="text-fg-muted text-sm font-medium mb-1">
                  {t(DEPT_KEY[reportSheet.department])}
                </p>
                <p className="text-fg font-black text-2xl">{hospitalName(reportSheet.hospital)}</p>
                <p className="text-fg-muted text-sm mt-3">{t('refLoadQuestion')}</p>
              </div>

              <div className="flex items-center justify-center gap-4 sm:gap-6">
                {ER_LOAD_LEVELS.map(({ level, emoji, color, bg, border }, i) => (
                  <motion.button
                    key={level}
                    initial={{ opacity: 0, y: 16, scale: 0.8 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ delay: i * 0.07, type: 'spring', stiffness: 300, damping: 20 }}
                    whileTap={{ scale: 0.88 }}
                    onClick={() => submitReport(level)}
                    disabled={submitState === 'saving'}
                    className="flex flex-col items-center gap-3 disabled:opacity-50"
                  >
                    <div className={`w-24 h-24 sm:w-28 sm:h-28 rounded-full border-2 ${bg} ${border} flex items-center justify-center text-5xl shadow-lg`}>
                      {emoji}
                    </div>
                    <span className={`text-base font-bold ${color}`}>{t(LEVEL_KEY[level])}</span>
                  </motion.button>
                ))}
              </div>

              <div className="min-h-[1.5rem] text-center">
                {submitState === 'saving' && <p className="text-fg-muted text-sm">{t('refSending')}</p>}
                {submitState === 'saved' && <p className="text-emt-green text-sm font-bold">{t('refReportSaved')}</p>}
                {submitState === 'error' && <p className="text-emt-red text-sm">{t('refSendFailed')}</p>}
                {submitState === 'rate-limited' && (
                  <p className="flex items-center justify-center gap-1.5 text-amber-800 dark:text-amber-400 text-sm">
                    <AlertCircle size={14} />
                    {t('refRateLimited')}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setReportSheet(null)}
                className="w-full max-w-xs py-3.5 rounded-xl bg-surface-2 border border-line text-fg font-bold text-base active:scale-95 transition-transform"
              >
                {t('cancel')}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
