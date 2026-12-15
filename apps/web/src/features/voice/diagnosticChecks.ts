import type { VoiceSnapshot } from './VoiceClient';

export type DeviceCheck = {
  microphone: PermissionState | 'unknown';
  camera: PermissionState | 'unknown';
  captureAvailable: boolean;
  input: 'default' | 'listed' | 'missing' | 'unknown';
  online: boolean;
};

async function permission(name: 'microphone' | 'camera') {
  try { return (await navigator.permissions.query({ name: name as PermissionName })).state; }
  catch { return 'unknown' as const; }
}

// Reading permission state never starts capture. Device names and IDs stay out of the report.
export async function inspectDevices(selected: string): Promise<DeviceCheck> {
  const [microphone, camera] = await Promise.all([permission('microphone'), permission('camera')]);
  let input: DeviceCheck['input'] = selected === 'default' ? 'default' : 'unknown';
  if (microphone === 'granted' && input !== 'default') {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      input = devices.some(d => d.kind === 'audioinput' && d.deviceId === selected) ? 'listed' : 'missing';
    } catch { /* Device listing is optional. */ }
  }
  return { microphone, camera, input, online: navigator.onLine, captureAvailable: !!navigator.mediaDevices?.getUserMedia };
}

export const advice = {
  unsupported: 'Microphone capture is unavailable. Use HTTPS and a browser with microphone support.',
  denied: 'Allow microphone access in both site and operating system settings, then repeat the microphone check.',
  missing: 'Reconnect the input or select System default and repeat the microphone check.',
  capture: 'Close other apps using the input. Try the default microphone without enhanced processing.',
  silence: 'Speak near the microphone. Check its hardware mute switch and system input level.',
  camera: 'Check camera access in site and system settings, then close other apps using the camera.',
  share: 'Choose a supported window or display again. Check the audio option in the source picker.',
  role: 'Ask a community administrator for permission to speak in this channel.',
  deafened: 'Turn off deafen to restore playback and enable the microphone.',
  muted: 'Your microphone is muted. Enable it before speaking.',
  ptt: 'Push to Talk is active. Hold the assigned key with the web app in focus.',
  playback: 'Resume playback in the call and check the selected speaker and output volume.',
  offline: 'The browser reports no network. Restore connectivity before retrying.',
  reconnect: 'The call is reconnecting. Check the network and wait for the connection to return.',
  loss: 'Incoming packet loss is elevated. Try adaptive reception or pause incoming video.',
  delay: 'Delay or jitter is elevated. Pause heavy transfers and check your network connection.',
  unavailable: 'No recent media sample. Wait for active media and repeat the check.',
  processing: 'Video processing is falling behind. Reduce video quality or close demanding applications.',
  budget: 'The media budget paused incoming video. Increase or clear the budget to resume.',
};

export function diagnose(state: VoiceSnapshot, check: DeviceCheck, error: string | null, silent: boolean) {
  const findings = new Set<keyof typeof advice>();
  const connected = state.status === 'Connected';
  const stats = state.connection;
  if (!check.online) findings.add('offline');
  if (state.status === 'Reconnecting') findings.add('reconnect');
  if (!check.captureAvailable) findings.add('unsupported');
  else if (check.microphone === 'denied' || error?.startsWith('Microphone access is blocked')) findings.add('denied');
  else if (check.input === 'missing' || error?.startsWith('No microphone')) findings.add('missing');
  else if (error?.includes('microphone') || error?.includes('Microphone') || state.enhancedNoiseError || state.noiseSuppressionError) findings.add('capture');
  if (silent || state.inputGain === 0) findings.add('silence');
  if (check.camera === 'denied' || state.mediaError?.startsWith('Camera')) findings.add('camera');
  else if (state.mediaError) findings.add('share');
  if (connected) {
    if (!state.canSpeak) findings.add('role');
    else if (state.deafened) findings.add('deafened');
    else if (state.pushToTalk && !state.pttHeld) findings.add('ptt');
    else if (state.muted) findings.add('muted');
    if (state.playbackBlocked || state.volume === 0) findings.add('playback');
    if (state.overBudget) findings.add('budget');
    if (stats.status !== 'ready') findings.add('unavailable');
    else {
      if ((stats.lossPercent ?? 0) >= 5) findings.add('loss');
      if ((stats.rttMs ?? 0) >= 300 || (stats.jitterMs ?? 0) >= 50) findings.add('delay');
      if (stats.videos.some(video => video.limitation === 'cpu' || (video.droppedFrames ?? 0) > 5)) findings.add('processing');
    }
  }
  return { check, findings: [...findings], connected, muted: state.muted, deafened: state.deafened, pushToTalk: state.pushToTalk };
}
