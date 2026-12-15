import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';

type Props = {
  title: string;
  navigation: ReactNode;
  children: ReactNode;
  back: () => void;
  close: () => void;
  busy?: boolean;
};

export function SettingsFrame({ title, navigation, children, back, close, busy }: Props) {
  const { t } = useI18n();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const page = heading.current?.parentElement;
    page?.scrollTo(0, 0);
    page?.parentElement?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [title]);
  return <div className="settings-layout">
    <nav className="settings-nav" aria-label={t('Settings categories')}>{navigation}</nav>
    <section className="settings-page" aria-labelledby={id}>
      <button type="button" className="settings-back" onClick={back}><ChevronLeft size={18} aria-hidden="true" />{t('Back to settings')}</button>
      <h2 id={id} ref={heading} tabIndex={-1}>{title}</h2>
      {children}
    </section>
    <div className="settings-close">
      <button type="button" className="icon-button" aria-label={t('Close settings')} title={t('Close settings')} disabled={busy} onClick={close}><X size={20} aria-hidden="true" /></button>
      <span aria-hidden="true">ESC</span>
    </div>
  </div>;
}
