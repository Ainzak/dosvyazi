import { useState } from 'react';
import { useI18n } from '../i18n/LocaleContext';
import type { Theme } from './theme';
import { saveTheme, storedTheme } from './theme';

export function ThemeSwitcher() {
  const { t } = useI18n();
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const choose = (next: Theme) => { setTheme(next); saveTheme(next); };
  return <div className="language-switcher theme-switcher" role="group" aria-label={t('Theme')}>
    <button type="button" aria-pressed={theme === 'classic'} onClick={() => choose('classic')}>{t('Classic')}</button>
    <button type="button" aria-pressed={theme === 'graphite'} onClick={() => choose('graphite')}>{t('Graphite')}</button>
  </div>;
}
