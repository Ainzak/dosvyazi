import type { VoiceShortcut } from './voiceShortcuts';

/**
 * Bridge to the desktop shell's global push-to-talk. The shell watches one key outside the window and
 * reports it as a `dosvyazi:native-ptt` DOM event ({ pressed }), repeating "pressed" every 250 ms while
 * the key is held. In a normal browser there is no shell and nothing here does anything.
 */
export const nativePttEvent = 'dosvyazi:native-ptt';
export const nativeMicrophoneShortcutEvent = 'dosvyazi:native-microphone-shortcut';
/** No heartbeat for this long means the shell stopped reporting: release instead of talking forever. */
export const nativePttTimeoutMs = 1000;

type TauriInternals = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;

export const nativePttSupported = () => typeof internals()?.invoke === 'function';

export async function setNativeMicrophoneShortcut(action: 'talk' | 'mute', binding: VoiceShortcut | null, revision: number): Promise<boolean | undefined> {
  try {
    const watching = await internals()?.invoke('set_microphone_shortcut_v2', { action, binding, revision });
    return watching === true;
  } catch {
    return undefined;
  }
}

/** Asks the shell to watch `binding` (or nothing). Resolves to whether a key is being watched now. */
export async function setNativePtt(binding: VoiceShortcut | null): Promise<boolean> {
  const bridge = internals();
  if (!bridge) return false;
  try {
    const watching = await bridge.invoke('set_push_to_talk', { binding: binding && { code: binding.code, ctrl: binding.ctrl, alt: binding.alt, shift: binding.shift } });
    return watching === true;
  } catch {
    return false;
  }
}

export const nativePttPressed = (event: Event) => (event as CustomEvent<{ pressed?: unknown } | null>).detail?.pressed === true;
