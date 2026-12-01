import { X, Lightbulb, Stethoscope, GraduationCap, Sparkles, ArrowLeft, ArrowRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import WhatsAppIcon from '../../../components/WhatsAppIcon';
import { useTranslation, useLanguage } from '../../../i18n';
import type { TranslationKey } from '../../../i18n';

const TOPICS: { icon: LucideIcon; key: TranslationKey }[] = [
  { icon: Lightbulb, key: 'hubWaBannerTopicField' },
  { icon: Stethoscope, key: 'hubWaBannerTopicProcedures' },
  { icon: GraduationCap, key: 'hubWaBannerTopicPro' },
  { icon: Sparkles, key: 'hubWaBannerTopicTools' },
];

interface Props {
  onOpen: () => void;
  onDismiss: () => void;
}

/**
 * The WhatsApp channel card at the top of the tools hub. It always sits on
 * WhatsApp's own green, in both themes, so the white text on it is fixed.
 */
export default function WhatsAppBanner({ onOpen, onDismiss }: Props) {
  const t = useTranslation();
  const { lang } = useLanguage();
  const isEn = lang === 'en';
  const reduceMotion = useReducedMotion();
  const Arrow = isEn ? ArrowRight : ArrowLeft;

  return (
    <motion.div
      className="relative shrink-0 rounded-3xl overflow-hidden isolate"
      style={{
        background: 'linear-gradient(150deg, #075E54 0%, #128C7E 55%, #25D366 100%)',
        boxShadow: '0 10px 30px -8px rgba(18,140,126,0.55)',
      }}
      initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
    >
      {/* Drifting glows give the green some depth */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -top-16 -end-12 w-48 h-48 rounded-full blur-3xl -z-10"
        // theme-ok: WhatsApp brand light green / shading on the always-green card
        style={{ background: 'rgba(220,248,198,0.35)' }}
        animate={reduceMotion ? undefined : { x: [0, -24, 0], y: [0, 18, 0] }}
        transition={{ duration: 9, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-20 -start-10 w-52 h-52 rounded-full blur-3xl -z-10"
        style={{ background: 'rgba(37,211,102,0.55)' }}
        animate={reduceMotion ? undefined : { x: [0, 26, 0], y: [0, -14, 0] }}
        transition={{ duration: 11, repeat: Infinity, ease: 'easeInOut' }}
      />
      <button
        type="button"
        onClick={onOpen}
        // theme-ok: white text on the always-green WhatsApp card
        className="w-full text-start text-white p-4 flex flex-col gap-3"
      >
        {/* Header: logo with a live pulse, then the title */}
        <div className="flex items-center gap-3 pe-8">
          <div className="relative shrink-0">
            {!reduceMotion && (
              <motion.span
                aria-hidden="true"
                // theme-ok: white pulse ring around the logo on the green card
                className="absolute inset-0 rounded-2xl border-2 border-white/60"
                animate={{ scale: [1, 1.35], opacity: [0.7, 0] }}
                transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
              />
            )}
            <div
              className="relative w-12 h-12 rounded-2xl flex items-center justify-center"
              // theme-ok: WhatsApp brand light green / shading on the always-green card
              style={{ background: '#25D366', boxShadow: '0 4px 14px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.35)' }}
            >
              <WhatsAppIcon size={28} />
            </div>
          </div>
          <div className="min-w-0">
            <p className="font-black text-[1.05rem] leading-snug [text-wrap:balance]">{t('hubWaBannerTitle')}</p>
          </div>
        </div>

        {/* What you get: four topics, coming in one after another */}
        <div className="grid grid-cols-2 gap-1.5">
          {TOPICS.map(({ icon: Icon, key }, i) => (
            <motion.div
              key={key}
              // theme-ok: translucent white chip on the green card
              className="flex items-center gap-1 rounded-xl bg-white/12 border border-white/15 px-2 py-2 text-[0.72rem] tracking-tight font-semibold leading-tight backdrop-blur-sm"
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.25 + i * 0.08, duration: 0.35, ease: 'easeOut' }}
            >
              <Icon size={14} className="shrink-0 opacity-90" />
              <span className="min-w-0">{t(key)}</span>
            </motion.div>
          ))}
        </div>

        {/* The join button: a soft breathing glow, a light sweep and a nudging arrow */}
        <motion.span
          className="relative overflow-hidden w-full rounded-2xl py-3 flex items-center justify-center gap-2 font-black text-[0.95rem]"
          // theme-ok: white button with WhatsApp-green text on the green card
          style={{ background: '#FFFFFF', color: '#075E54' }}
          animate={reduceMotion ? undefined : {
            boxShadow: [
              '0 0 0 0 rgba(220,248,198,0.0), 0 6px 16px rgba(0,0,0,0.18)',
              '0 0 0 6px rgba(220,248,198,0.35), 0 6px 16px rgba(0,0,0,0.18)',
              '0 0 0 0 rgba(220,248,198,0.0), 0 6px 16px rgba(0,0,0,0.18)',
            ],
          }}
          transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
          whileTap={{ scale: 0.97 }}
        >
          {!reduceMotion && (
            <motion.span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-1/3"
              style={{ background: 'linear-gradient(100deg, transparent 0%, rgba(37,211,102,0.28) 50%, transparent 100%)' }}
              initial={{ left: isEn ? '-40%' : '110%' }}
              animate={{ left: isEn ? '110%' : '-40%' }}
              transition={{ duration: 1.3, repeat: Infinity, repeatDelay: 2.2, ease: 'easeInOut' }}
            />
          )}
          <span className="relative" style={{ color: '#25D366' }}><WhatsAppIcon size={20} /></span>
          <span className="relative">{t('hubWaBannerCta')}</span>
          <motion.span
            className="relative"
            animate={reduceMotion ? undefined : { x: isEn ? [0, 4, 0] : [0, -4, 0] }}
            transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
          >
            <Arrow size={18} strokeWidth={2.75} />
          </motion.span>
        </motion.span>
      </button>

      {/* Close: its own 44px target in the corner. One tap hides the card for good. */}
      <button
        type="button"
        onClick={onDismiss}
        // theme-ok: white icon on the always-green WhatsApp card
        className="absolute top-2 end-2 w-11 h-11 rounded-full flex items-center justify-center text-white/75 hover:text-white active:bg-white/15"
        aria-label={t('hubWaBannerDismiss')}
      >
        <X size={18} />
      </button>
    </motion.div>
  );
}
