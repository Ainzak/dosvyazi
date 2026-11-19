import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { ChevronLeft, Info, X } from 'lucide-react';
import type { UserProfile } from '../../api/accounts';
import { useI18n } from '../../i18n/LocaleContext';
import { LanguageSwitcher } from '../../i18n/LanguageProvider';
import { ThemeSwitcher } from '../../layout/ThemeSwitcher';
import { initials } from '../../layout/workspaceNames';
import { KeybindSettings, StreamingSettings, VoiceVideoSettings } from '../voice/VoiceSettingsSections';
import { SettingsContext } from './SettingsContext';
import type { SettingsSection } from './SettingsContext';

const groups: { label: string; items: { id: SettingsSection; label: string }[] }[] = [
  { label: 'User settings', items: [{ id: 'account', label: 'My account' }] },
  { label: 'App settings', items: [{ id: 'voice', label: 'Voice & Video' }, { id: 'keybinds', label: 'Keybinds' }, { id: 'streaming', label: 'Streaming' }, { id: 'appearance', label: 'Appearance' }, { id: 'language', label: 'Language' }] },
];
const titles = Object.fromEntries(groups.flatMap(group => group.items).map(item => [item.id, item.label])) as Record<SettingsSection, string>;

/**
 * Full-screen settings like Discord's user settings: categories on the left, a wide page on the right,
 * Esc or the close button to leave. On phones the category list comes first and each page has Back.
 * A modal <dialog> keeps it above the phone navigation drawer and traps focus.
 */
export function SettingsProvider({ user, children }: { user: UserProfile | null | undefined; children: ReactNode }) {
  const { t } = useI18n();
  // Settings belong to the page they were opened on: following a link (account, about) closes them.
  const location = useLocation();
  const [opened, setOpened] = useState<{ section: SettingsSection; path: string } | null>(null);
  const section = opened && opened.path === location.pathname ? opened.section : null;
  const setSection = useCallback((next: SettingsSection | null) => setOpened(next ? { section: next, path: location.pathname } : null), [location.pathname]);
  const [list, setList] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = useCallback((next?: SettingsSection) => { setSection(next ?? 'account'); setList(!next); }, [setSection]);
  const close = useCallback(() => setSection(null), [setSection]);
  const control = useMemo(() => ({ section, open, close }), [section, open, close]);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (section && !element.open) element.showModal();
    if (!section && element.open) element.close();
  }, [section]);
  return <SettingsContext.Provider value={control}>{children}
    <dialog ref={dialog} id="voice-settings" className="settings-window" data-view={list ? 'list' : 'page'} aria-label={t('Settings')}
      onCancel={event => {
        // Escape while recording a shortcut cancels the recording, not the window.
        if (document.activeElement?.closest('[data-voice-shortcut-recording]')) { event.preventDefault(); return; }
        event.preventDefault(); close();
      }} onClose={() => setSection(null)}>
      {section && <SettingsContent user={user} section={section} choose={next => { setSection(next); setList(false); }} back={() => setList(true)} close={close} />}
    </dialog>
  </SettingsContext.Provider>;
}

function SettingsContent({ user, section, choose, back, close }: { user: UserProfile | null | undefined; section: SettingsSection; choose: (section: SettingsSection) => void; back: () => void; close: () => void }) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [section]);
  return <div className="settings-layout">
    <nav className="settings-nav" aria-label={t('Settings categories')}>
      {groups.map(group => <div key={group.label} className="settings-nav-group"><h2>{t(group.label)}</h2>
        {group.items.map(item => <button key={item.id} type="button" className="settings-nav-item" aria-current={item.id === section ? 'page' : undefined} onClick={() => choose(item.id)}>{t(item.label)}</button>)}
      </div>)}
      <div className="settings-nav-group"><Link className="settings-nav-item" to="/about"><Info size={16} aria-hidden="true" />{t('About this build')}</Link></div>
    </nav>
    <section className="settings-page" aria-labelledby="settings-page-title">
      <button type="button" className="settings-back" onClick={back}><ChevronLeft size={18} aria-hidden="true" />{t('Back to settings')}</button>
      <h2 id="settings-page-title" ref={heading} tabIndex={-1}>{t(titles[section])}</h2>
      {section === 'account' && (user ? <div className="settings-account"><span className="workspace-avatar" aria-hidden="true">{initials(user.displayName)}</span>
        <div><strong>{user.displayName}</strong><p className="field-hint">{t('Your profile, email and account security are on your account page.')}</p>
          <Link className="secondary-button" to="/account">{t('Open account page')}</Link></div></div>
        : <div className="settings-account"><p>{t('Sign in to manage your account. Appearance and language work without an account.')}</p><Link className="secondary-button" to="/login">{t('Sign in')}</Link></div>)}
      {section === 'voice' && <VoiceVideoSettings />}
      {section === 'keybinds' && <KeybindSettings />}
      {section === 'streaming' && <StreamingSettings />}
      {section === 'appearance' && <><h3>{t('Theme')}</h3><ThemeSwitcher /></>}
      {section === 'language' && <><h3>{t('Interface language')}</h3><LanguageSwitcher /></>}
    </section>
    <div className="settings-close"><button type="button" className="icon-button" aria-label={t('Close settings')} title={t('Close settings')} onClick={close}><X size={20} aria-hidden="true" /></button><span aria-hidden="true">ESC</span></div>
  </div>;
}
