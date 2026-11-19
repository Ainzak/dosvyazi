import { createContext, useContext } from 'react';

export type SettingsSection = 'account' | 'voice' | 'keybinds' | 'streaming' | 'appearance' | 'language';
export type SettingsControl = {
  /** Currently shown section, or null while closed. */
  section: SettingsSection | null;
  /** Opens the full-screen settings. Without a section, phones show the category list first. */
  open: (section?: SettingsSection) => void;
  close: () => void;
};

export const SettingsContext = createContext<SettingsControl>({ section: null, open: () => {}, close: () => {} });
export const useSettings = () => useContext(SettingsContext);
