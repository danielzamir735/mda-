import { useEffect, useState } from 'react';
import { motion, AnimatePresence, useMotionValue, animate } from 'framer-motion';
import { Heart, X, CheckCircle, HandHeart, Server, Zap, Lock } from 'lucide-react';
import { trackInteraction } from '../utils/analytics';
import { BIT_LINK } from '../utils/donationLinks';
import { useTranslation, type TranslationKey } from '../i18n';

interface Props { isOpen: boolean; onClose: () => void; }

const REASONS: { icon: typeof Server; title: TranslationKey; desc: TranslationKey }[] = [
  { icon: Server, title: 'obSupServers', desc: 'obSupServersDesc' },
  { icon: Zap,    title: 'obSupDev',     desc: 'obSupDevDesc' },
  { icon: Lock,   title: 'obSupFree',    desc: 'obSupFreeDesc' },
];

export default function SupportModal({ isOpen, onClose }: Props) {
  const t = useTranslation();
  const [donationDone, setDonationDone] = useState(false);
  const count = useMotionValue(0);
  const [displayCount, setDisplayCount] = useState(0);

  useEffect(() => {
    if (!isOpen) { count.set(0); setDisplayCount(0); return; }
    const unsubscribe = count.on('change', v => setDisplayCount(Math.round(v)));
    const controls = animate(count, 15000, { duration: 2.5, ease: 'easeOut' });
    return () => { controls.stop(); unsubscribe(); };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) setDonationDone(false);
  }, [isOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    if (isOpen) document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="support-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.28 }}
          className="fixed inset-0 z-[60] h-[100dvh] flex flex-col bg-page"
          // The glow is semi-transparent, so it sits on a solid page colour:
          // a `background` shorthand would reset the colour to transparent and
          // let the home screen show through behind the top of the overlay.
          style={{
            backgroundColor: 'rgb(var(--page))',
            backgroundImage: 'radial-gradient(ellipse at top center, rgb(225 29 72 / 0.28) 0%, rgb(var(--page)) 65%)',
          }}
        >
          <style>{`
            @keyframes shineBtn {
              0%   { transform: translateX(-200%) skewX(-15deg); }
              25%  { transform: translateX(-200%) skewX(-15deg); }
              72%  { transform: translateX(550%)  skewX(-15deg); }
              100% { transform: translateX(550%)  skewX(-15deg); }
            }
          `}</style>

          {/* Close */}
          <div className="ios-safe-header flex justify-start px-4 pt-4 shrink-0">
            <button
              onClick={onClose}
              className="p-2.5 rounded-full bg-fg/10 active:bg-fg/20 transition-colors"
              aria-label={t('close')}
            >
              <X size={20} className="text-fg" />
            </button>
          </div>

          {/* Body – justify-between ממלא את כל הגובה */}
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-between gap-4 px-5 pb-10 pt-2">

            {/* Heart + Title */}
            <div className="flex flex-col items-center gap-3">
              <motion.div
                animate={{ scale: [1, 1.28, 1, 1.16, 1] }}
                transition={{ duration: 1.4, repeat: Infinity, times: [0, 0.14, 0.28, 0.42, 0.56], ease: 'easeInOut' }}
                className="drop-shadow-[0_0_28px_rgba(244,63,94,0.7)] text-rose-700 dark:text-rose-500"
              >
                <Heart size={62} fill="currentColor" />
              </motion.div>
              <h1 className="text-3xl font-black text-fg text-center leading-tight">
                {t('obSupTitle')}<span className="text-rose-700 dark:text-rose-400">+</span>
              </h1>
            </div>

            {/* Social proof counter */}
            <motion.p
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.12, duration: 0.4 }}
              className="text-center text-lg leading-tight text-fg-muted"
            >
              {t('obSupCountBefore')}{' '}
              <span className="text-emerald-700 dark:text-emerald-300 font-black tabular-nums">
                {displayCount.toLocaleString('en-US')}
              </span>
              <span className="text-emerald-700 dark:text-emerald-300 font-bold">+</span>{' '}
              {t('obSupCountAfter')}
            </motion.p>

            {/* 3 reason cards */}
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 }}
              className="w-full max-w-sm grid grid-cols-3 gap-2.5"
            >
              {REASONS.map(({ icon: Icon, title, desc }, i) => (
                <motion.div
                  key={title}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.22 + i * 0.08 }}
                  className="rounded-2xl border border-fg/10 bg-fg/5 flex flex-col items-center gap-1.5 py-4 px-2"
                >
                  <Icon size={18} className="text-fg/40" />
                  <span className="text-fg font-bold text-sm">{t(title)}</span>
                  <span className="text-fg/60 text-[11px] text-center leading-tight">{t(desc)}</span>
                </motion.div>
              ))}
            </motion.div>

            {/* Copy */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.38 }}
              className="text-center space-y-2 max-w-xs"
            >
              <p className="text-fg/80 text-base leading-relaxed">
                {t('obSupBody')}
              </p>
            </motion.div>

            {/* Button + fine print */}
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.48, type: 'spring', stiffness: 260, damping: 20 }}
              className="w-full max-w-sm flex flex-col items-center gap-3"
            >
              <ShinyButton
                label={t('obSupDonate')}
                sublabel={t('obSupDonateSub')}
                gradient="from-rose-500 via-rose-600 to-pink-700"
                done={donationDone}
                doneLabel={t('obSupDone')}
                icon={<HandHeart size={20} />}
                onClick={() => {
                  if (navigator.vibrate) navigator.vibrate(50);
                  trackInteraction('תרומה', 'support'); // i18n-ok: analytics event name
                  setDonationDone(true);
                  window.open('https://links.payboxapp.com/ikLxTdoky1b', '_blank');
                }}
              />
              <ShinyButton
                label={t('obSupBit')}
                gradient="from-violet-600 via-purple-600 to-indigo-700"
                done={false}
                icon={<span className="text-xl leading-none">₪</span>}
                onClick={() => {
                  if (navigator.vibrate) navigator.vibrate(50);
                  trackInteraction('תרומה ביט', 'support'); // i18n-ok: analytics event name
                  window.open(BIT_LINK, '_blank');
                }}
              />
              <p className="text-fg/50 text-xs text-center">
                {t('obSupFinePrint')}
              </p>
            </motion.div>

          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function ShinyButton({ label, sublabel, doneLabel, gradient, done, icon, onClick }: {
  label: string;
  sublabel?: string;
  doneLabel?: string;
  gradient: string;
  done: boolean;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.95 }}
      onClick={onClick}
      className={`relative w-full py-4 px-5 rounded-2xl font-bold text-white overflow-hidden bg-gradient-to-l ${gradient} shadow-xl active:brightness-90 transition-[filter]`}
    >
      <span
        // theme-ok: white shine sweeping across the coloured button
        className="pointer-events-none absolute inset-y-0 left-0 w-20 bg-gradient-to-r from-transparent via-white/40 to-transparent"
        style={{ animation: 'shineBtn 3s ease-in-out infinite' }}
      />
      <AnimatePresence mode="wait">
        {done ? (
          <motion.span key="done" initial={{ scale: 0 }} animate={{ scale: 1 }}
            className="flex items-center justify-center gap-2 relative z-10"
          >
            <CheckCircle size={22} /> <span>{doneLabel}</span>
          </motion.span>
        ) : (
          <motion.span key="label" exit={{ opacity: 0 }} className="relative z-10 flex flex-col items-center gap-0.5">
            <span className="flex items-center gap-2 text-lg leading-tight">
              {icon}
              {label}
            </span>
            {sublabel && (
              // theme-ok: on the coloured gradient button
              <span className="text-white/70 text-sm font-medium">{sublabel}</span>
            )}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}
