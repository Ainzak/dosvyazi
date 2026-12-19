import { callApi as fetchClip } from '../../api/http';
import { allowGameCue } from '../games/gamingMode';
import { AdaptiveMedia, loadLimits, saveLimits, validBudget } from './adaptiveMedia';
import type { MediaLimits, VideoPolicy } from './adaptiveMedia';
import { callState, endCall, heartbeatCall, joinCall } from '../../api/directCalls';
import { DisconnectReason, LocalVideoTrack, ParticipantEvent, Room, RoomEvent, Track } from 'livekit-client';
import type { LocalAudioTrack, LocalTrack, Participant, RemoteAudioTrack, RemoteVideoTrack } from 'livekit-client';
import { AudioActivity } from './AudioActivity';
import { boardEnabled, effects, type Effect, savedVoiceSounds, saveVoiceSounds, VoiceSounds } from './VoiceSounds';
import { microphoneFailure } from './microphoneFailure';
import { qualityPublishOptions, savedMediaQuality, savedScreenContent, screenAudioPublishOptions, screenIntent, screenProfiles, validQuality, videoConstraints } from './mediaQuality';
import { captureScreen } from './screenCapture';
import type { MediaQuality, QualitySource, ScreenContent, ScreenQuality } from './mediaQuality';
import { ConnectionCounter, emptyConnectionStats } from './connectionStats';
import type { ConnectionStats } from './connectionStats';
import { GatedMicrophone, PttMicrophone, peakDb } from './PttMicrophone';
import { nativeMicrophoneShortcutEvent, nativePttEvent, nativePttPressed, nativePttSupported, nativePttTimeoutMs, setNativeMicrophoneShortcut, setNativePtt } from './nativePtt';
import { enhancedNoiseSupported, savedNoiseEngine, saveNoiseEngine } from './enhancedNoise';
import type { NoiseEngine } from './enhancedNoise';
import { defaultShortcuts, matchesShortcut, plainShortcut, sameShortcut, savedShortcuts, saveShortcuts, shortcutEditing, validShortcut } from './voiceShortcuts';
import type { VoiceShortcut, VoiceShortcuts } from './voiceShortcuts';
import { boardPath, playSound, endVoice, getVoice, heartbeatVoice, joinVoice } from '../../api/voice';
import type { VoiceState } from '../../api/voice';
import { ApiError } from '../../api/http';

export type VoiceSnapshot = {
  closingAt?: string | null;
  guestPage: boolean; call: string | null; conversation: string | null; community: string | null; channel: string | null; identity: string | null; name: string; status: string; error: string | null;
  muted: boolean; deafened: boolean; joinMuted: boolean; joinDeafened: boolean; input: string; output: string; canSpeak: boolean;
  devices: MediaDeviceInfo[]; participants: VoiceState['participants']; speakers: string[]; changingAudio: boolean;
  microphones: Record<string, 'enabled' | 'muted'>;
  playbackBlocked: boolean; startingPlayback: boolean; volume: number; voiceSounds: boolean; soundboard: boolean;
  noiseSuppression: boolean; noiseSuppressionSupported: boolean; noiseSuppressionApplied: boolean | null;
  changingNoiseSuppression: boolean; noiseSuppressionError: string | null;
  noiseEngine: NoiseEngine; enhancedNoiseSupported: boolean; enhancedNoiseApplied: boolean; enhancedStarting: boolean; enhancedNoiseError: string | null;
  canShareScreen: boolean; canUseCamera: boolean; camera: boolean; sharing: boolean; changingMedia: boolean;
  cameraDevice: string; mediaError: string | null; videos: VoiceVideo[]; viewingVideo: boolean;
  quality: MediaQuality; changingQuality: QualitySource | null; qualityError: string | null;
  screenContent: ScreenContent; changingScreenContent: boolean; screenContentError: string | null;
  receiving: VideoPolicy; effective: VideoPolicy; limits: MediaLimits; overBudget: boolean; connection: ConnectionStats; receivingError: string | null;
  participantAudio: Record<string, { volume: number; muted: boolean }>;
  /** Viewer-side volume per remote screen share (track id), 0–100. */
  screenVolumes: Record<string, number>;
  /** Outgoing microphone volume in percent (0–300), saved per input device. */
  inputGain: number;
  pushToTalk: boolean; pttHeld: boolean; shortcuts: VoiceShortcuts;
};
export type VoiceVideo = { id: string; identity: string; local: boolean; source: 'camera' | 'screen'; track: LocalVideoTrack | RemoteVideoTrack | undefined; receiving: boolean; audio: 'shared' | 'paused' | 'none'; audioMuted: boolean };
function savedReceiving(): VoiceSnapshot['receiving'] {
  try { const value = localStorage.getItem('dosvyazi-receive-video'); return value === 'screen' || value === 'none' ? value : 'all'; }
  catch { return 'all'; }
}
function savedPtt() {
  try { return { pushToTalk: localStorage.getItem('dosvyazi-push-to-talk') === 'true' }; }
  catch { return { pushToTalk: false }; }
}
function storedJoin() {
  // The state you join with, like a game client's persistent mute/deafen buttons. First use joins unmuted.
  try { return { joinMuted: localStorage.getItem('dosvyazi-join-muted') === 'true', joinDeafened: localStorage.getItem('dosvyazi-join-deafened') === 'true' }; }
  catch { return null; }
}
const savedJoin = () => storedJoin() ?? { joinMuted: false, joinDeafened: false };
function saveJoin(joinMuted: boolean, joinDeafened: boolean) {
  try { localStorage.setItem('dosvyazi-join-muted', String(joinMuted)); localStorage.setItem('dosvyazi-join-deafened', String(joinDeafened)); } catch { /* The preference still applies for this page. */ }
}
function savedInputGain(device: string) {
  try { const stored = localStorage.getItem(`dosvyazi-input-gain:${device}`); const value = stored === null ? 100 : Number(stored); return Number.isFinite(value) && value >= 0 && value <= 300 ? value : 100; }
  catch { return 100; }
}
function savedVolume() {
  try { const stored = localStorage.getItem('dosvyazi-output-volume'); const n = stored === null ? 100 : Number(stored); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 100; }
  catch { return 100; }
}
function savedNoiseSuppression() {
  try { return localStorage.getItem('dosvyazi-noise-suppression') !== 'false'; }
  catch { return true; }
}
function enhancedFailure(error: unknown) {
  return error instanceof DOMException && ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError'].includes(error.name)
    ? microphoneFailure(error) : 'Enhanced noise processing failed. Your microphone is muted. Enable it to retry or turn enhanced processing off.';
}
const microphoneIsLive = (track: LocalAudioTrack) => track.mediaStreamTrack.readyState === 'live';
const initial = (): VoiceSnapshot => ({ guestPage: false, closingAt: null, call: null, conversation: null, community: null, channel: null, identity: null, name: '', status: 'Disconnected', error: null,
  muted: true, deafened: false, ...savedJoin(), inputGain: savedInputGain('default'), input: 'default', output: 'default', canSpeak: true, devices: [], participants: [], speakers: [], microphones: {}, changingAudio: false, playbackBlocked: false, startingPlayback: false, volume: savedVolume(), voiceSounds: savedVoiceSounds(), soundboard: boardEnabled(),
  noiseSuppression: savedNoiseSuppression(), noiseSuppressionSupported: navigator.mediaDevices?.getSupportedConstraints?.().noiseSuppression === true,
  noiseSuppressionApplied: null, changingNoiseSuppression: false, noiseSuppressionError: null,
  noiseEngine: savedNoiseEngine(), enhancedNoiseSupported: enhancedNoiseSupported(), enhancedNoiseApplied: false, enhancedStarting: false, enhancedNoiseError: null,
  canShareScreen: false, canUseCamera: false, camera: false, sharing: false, changingMedia: false, cameraDevice: 'default', mediaError: null, videos: [], viewingVideo: false,
  quality: savedMediaQuality(), changingQuality: null, qualityError: null,
  screenContent: savedScreenContent(), changingScreenContent: false, screenContentError: null,
  receiving: savedReceiving(), effective: savedReceiving(), limits: loadLimits(), overBudget: false, connection: emptyConnectionStats(), receivingError: null, participantAudio: {}, screenVolumes: {}, ...savedPtt(), pttHeld: false, shortcuts: savedShortcuts() });

export class VoiceClient {
  private value = initial();
  private listeners = new Set<() => void>();
  private room: Room | undefined;
  private lease: string | undefined;
  private generation: string | undefined;
  private request = crypto.randomUUID();
  private epoch = 0;
  private user: string | undefined;
  private busy = false;
  private polling = false;
  private lastHeartbeat = 0;
  private lastAttempt = 0;
  private mutedBeforeDeafen = true;
  private audio = new Map<RemoteAudioTrack, { element: HTMLMediaElement; participant: Participant; source: Track.Source }>();
  private ptt: PttMicrophone | undefined;
  private enhanced: GatedMicrophone | undefined;
  private enhancedIntent = 0;
  private pttIntent = 0;
  private pttOpening = false;
  private pttKeyboardHeld = false;
  private nativeActive = false;
  private nativePending = false;
  private nativeLegacy = false;
  private nativeHeld = false;
  private nativeWanted: string | null = null;
  private nativeRequest = crypto.getRandomValues(new Uint32Array(1))[0]!;
  private nativeConfiguration = Promise.resolve();
  private nativeWatchdog: ReturnType<typeof setTimeout> | undefined;
  private speakerSubscriptions = new Map<Participant, () => void>();
  private activity: AudioActivity | undefined;
  private soundSeq = 0;
  private sounds = new VoiceSounds();
  private announcedJoin = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disconnecting: Promise<void> = Promise.resolve();
  private mediaEpoch = 0;
  private noiseEpoch = 0;
  private noiseCapture = new Set<MediaStreamTrack>();
  private capture = new Set<LocalTrack>();
  private qualityCapture = new Set<LocalTrack>();
  private blockedVideo = new Set<string>();
  private mutedScreenShares = new Set<string>();
  private statsTimer: ReturnType<typeof setInterval> | undefined;
  private statsPending: Room | undefined;
  private statsStarted = 0;
  private adaptation = new AdaptiveMedia();
  private counter = new ConnectionCounter();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.value;
  private update(next: Partial<VoiceSnapshot>) { this.value = { ...this.value, ...next }; this.syncNativePtt(); this.listeners.forEach(listener => listener()); }
  /** Arm the shortcut for the current microphone mode. */
  private syncNativePtt() {
    if (!nativePttSupported()) return;
    const action = this.value.pushToTalk ? 'talk' : 'mute';
    const binding = this.room && this.value.status === 'Connected' && this.value.canSpeak && !this.value.deafened
      ? this.value.shortcuts[action] : null;
    const wanted = binding && JSON.stringify([action, binding.code, binding.ctrl, binding.alt, binding.shift]);
    if (wanted === this.nativeWanted) return;
    this.nativeWanted = wanted;
    this.nativeActive = false;
    this.nativeLegacy = false;
    this.nativePending = binding !== null;
    const request = this.nativeRequest = (this.nativeRequest + 1) >>> 0;
    this.nativeConfiguration = this.nativeConfiguration.then(async () => {
      if (request !== this.nativeRequest) return;
      const watching = await setNativeMicrophoneShortcut(action, binding, request);
      if (request !== this.nativeRequest) return;
      const legacyWatching = watching === undefined && await setNativePtt(action === 'talk' ? binding : null);
      if (request !== this.nativeRequest) return;
      this.nativeLegacy = legacyWatching;
      this.nativeActive = binding !== null && (watching === true || legacyWatching);
      this.nativePending = false;
    });
  }
  private nativePtt = (event: Event) => {
    if (this.nativeLegacy) this.handleNativeTalk(nativePttPressed(event));
  };
  private nativeMicrophoneShortcut = (event: Event) => {
    const detail = (event as CustomEvent<{ action?: unknown; pressed?: unknown; revision?: unknown } | null>).detail;
    if (!this.nativeActive || this.nativeLegacy || detail?.revision !== this.nativeRequest || typeof detail.pressed !== 'boolean') return;
    if (detail.action === 'talk' && this.value.pushToTalk) this.handleNativeTalk(detail.pressed);
    else if (detail.action === 'mute' && detail.pressed && !(document.hasFocus() && shortcutEditing(document.activeElement))) this.toggleMicrophoneShortcut();
  };
  private handleNativeTalk(pressed: boolean) {
    if (!pressed) { if (this.nativeHeld) this.releasePtt(); return; }
    if (!this.nativeActive) return;
    // Typing in this window (chat, recording a shortcut) is not talking; heartbeats retry once it ends.
    if (document.hasFocus() && shortcutEditing(document.activeElement)) return;
    if (!this.nativeHeld) { void this.holdToTalk(true, true); this.nativeHeld = this.value.pttHeld; }
    if (this.nativeHeld) {
      clearTimeout(this.nativeWatchdog);
      this.nativeWatchdog = setTimeout(() => { if (this.nativeHeld) this.releasePtt(); }, nativePttTimeoutMs);
    }
  }
  /** Leaving the window ends an in-window hold, but a global (desktop) hold continues, e.g. in a game. */
  private pttBlur = () => { if (!this.nativeHeld) this.releasePtt(); };

  attach(user: string | undefined) {
    if (this.user !== user) { this.epoch++; this.disconnect(); this.sounds.close(); this.announcedJoin = false; this.lease = undefined; this.generation = undefined; this.value = initial(); this.user = user; this.update({}); }
    this.timer ??= setInterval(() => { void this.poll(); }, 2000);
    window.addEventListener('offline', this.offline);
    window.addEventListener('online', this.online);
    navigator.mediaDevices?.addEventListener('devicechange', this.deviceChange);
    window.addEventListener('keydown', this.pttDown); window.addEventListener('keyup', this.pttUp, true);
    window.addEventListener('blur', this.pttBlur); document.addEventListener('visibilitychange', this.pttVisibility);
    window.addEventListener(nativePttEvent, this.nativePtt);
    window.addEventListener(nativeMicrophoneShortcutEvent, this.nativeMicrophoneShortcut);
    document.addEventListener('focusin', this.shortcutFocus);
    document.addEventListener('compositionstart', this.releasePtt);
  }
  detach() {
    clearInterval(this.timer); this.timer = undefined;
    window.removeEventListener('offline', this.offline); window.removeEventListener('online', this.online);
    navigator.mediaDevices?.removeEventListener('devicechange', this.deviceChange);
    window.removeEventListener('keydown', this.pttDown); window.removeEventListener('keyup', this.pttUp, true);
    window.removeEventListener('blur', this.pttBlur); document.removeEventListener('visibilitychange', this.pttVisibility);
    window.removeEventListener(nativePttEvent, this.nativePtt);
    window.removeEventListener(nativeMicrophoneShortcutEvent, this.nativeMicrophoneShortcut);
    document.removeEventListener('focusin', this.shortcutFocus);
    document.removeEventListener('compositionstart', this.releasePtt);
    this.epoch++; this.disconnect(); this.sounds.close(); this.announcedJoin = false;
  }
  private offline = () => { if (this.value.community || this.value.call) { this.disconnect(); this.update({ status: 'Offline', speakers: [] }); } };
  private online = () => { if (this.value.community || this.value.call) { this.update({ status: 'Reconnecting' }); void this.poll(); } };
  private deviceChange = () => { void this.devices(); };
  private disconnect() {
    this.soundSeq++; this.sounds.stopClip();
    const old = this.room; this.room = undefined;
    this.pttIntent++; this.ptt?.dispose(); this.ptt = undefined; this.pttOpening = false; this.pttKeyboardHeld = false; this.nativeHeld = false; clearTimeout(this.nativeWatchdog);
    this.enhancedIntent++; this.enhanced?.dispose(); this.enhanced = undefined;
    this.releaseLevelTap();
    clearInterval(this.statsTimer); this.statsTimer = undefined; this.blockedVideo.clear(); this.mutedScreenShares.clear();
    this.adaptation = new AdaptiveMedia();
    this.update({ effective: this.value.receiving, overBudget: false, connection: emptyConnectionStats(), receivingError: null, participantAudio: {}, screenVolumes: {}, pttHeld: false });
    for (const track of this.qualityCapture) track.stop(); this.qualityCapture.clear();
    this.noiseEpoch++;
    for (const track of this.noiseCapture) track.stop(); this.noiseCapture.clear();
    this.stopMedia(old);
    this.activity?.dispose(); this.activity = undefined;
    this.update({ changingAudio: false, speakers: [], microphones: {}, playbackBlocked: false, startingPlayback: false,
      changingNoiseSuppression: false, noiseSuppressionApplied: null, noiseSuppressionError: null, changingQuality: null, qualityError: null,
      enhancedNoiseApplied: false, enhancedStarting: false, enhancedNoiseError: null, changingScreenContent: false, screenContentError: null });
    for (const [participant, listener] of this.speakerSubscriptions) participant.off(ParticipantEvent.IsSpeakingChanged, listener);
    this.speakerSubscriptions.clear();
    for (const { element } of this.audio.values()) element.remove();
    this.audio.clear();
    if (old) { old.removeAllListeners(); this.disconnecting = old.disconnect().catch(() => {}); }
  }
  private moderated() {
    this.epoch++; this.disconnect(); this.lease = undefined; this.generation = undefined;
    this.request = crypto.randomUUID();
    this.update({ ...initial(), error: 'A moderator disconnected you from voice. Select Join voice when you are ready to return.' });
  }
  private observeSpeakers(room: Room, participant: Participant) {
    if (this.speakerSubscriptions.has(participant)) return;
    const sync = () => this.syncSpeakers(room);
    participant.on(ParticipantEvent.IsSpeakingChanged, sync);
    this.speakerSubscriptions.set(participant, sync);
  }
  private syncSpeakers(room: Room) {
    if (this.room !== room) return;
    const participants = [room.localParticipant, ...room.remoteParticipants.values()];
    const microphones: VoiceSnapshot['microphones'] = Object.fromEntries(participants.map(p => [p.identity,
      p.isMicrophoneEnabled && (p !== room.localParticipant || (!this.value.muted && !this.value.deafened)) ? 'enabled' : 'muted']));
    const active = (p: Participant) => {
      const track = p.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      return (track ? this.activity?.speaking(track) : undefined) ?? p.isSpeaking;
    };
    const speakers = participants.filter(p => active(p) && p.isMicrophoneEnabled &&
      (p !== room.localParticipant || (!this.value.muted && !this.value.deafened))).map(p => p.identity);
    if (speakers.length !== this.value.speakers.length || speakers.some(id => !this.value.speakers.includes(id)) ||
      Object.keys(microphones).length !== Object.keys(this.value.microphones).length || Object.entries(microphones).some(([id, value]) => this.value.microphones[id] !== value)) this.update({ speakers, microphones });
  }
  private denied(error: unknown) { return error instanceof ApiError && [401, 403, 404].includes(error.status); }
  private fail(error: unknown) {
    if (this.denied(error)) {
      this.epoch++; this.disconnect(); this.lease = undefined;
      this.generation = undefined; this.request = crypto.randomUUID();
      this.update({ ...initial(), error: this.value.call ? 'Call ended.' : 'Voice access ended. Sign in or check your community membership.' });
    } else this.update({ error: error instanceof ApiError ? error.message : 'Voice connection failed. Check your network and try again.', status: 'Connection interrupted' });
  }

  enableBoard(enabled: boolean) {
    this.soundSeq++; this.sounds.stopClip();
    this.update({ soundboard: enabled });
    try { localStorage.setItem('dosvyazi-soundboard', enabled ? 'on' : 'off'); } catch { /* Session only. */ }
    if (enabled) this.sounds.unlock();
    else if (!this.value.voiceSounds) this.sounds.close();
  }

  async sendEffect(sound: string) {
    const { community, channel, status, canSpeak, deafened } = this.value;
    if (!community || !this.lease || !canSpeak || deafened || status !== 'Connected') throw new Error('Voice session ended. Rejoin the room.');
    this.prepareVoiceSounds();
    await playSound(community, this.lease, sound, channel ?? community);
    return Date.now() + 5000;
  }

  private async receiveEffect(room: Room, bytes: Uint8Array) {
    const state = this.value;
    if (this.room !== room || !state.community || state.status !== 'Connected' || state.deafened ||
        !state.soundboard || bytes.length > 128) return;
    try {
      const { sound, sender } = JSON.parse(new TextDecoder().decode(bytes));
      if (typeof sound !== 'string' || typeof sender !== 'string') return;
      const remote = sender !== room.localParticipant.identity;
      if ((remote && !room.remoteParticipants.has(sender)) || !allowGameCue('soundboard', remote)) return;
      const level = state.participantAudio[sender];
      if (level?.muted || !state.volume || level?.volume === 0) return;
      const seq = ++this.soundSeq;
      const volume = state.volume * (level?.volume ?? 100) / 100;
      if (Object.hasOwn(effects, sound)) {
        this.sounds.stopClip();
        await this.sounds.play(sound as Effect, state.output, volume, true);
      } else if (/^[0-9a-f]{32}$/i.test(sound)) {
        const response = await fetchClip(boardPath(state.community, state.channel ?? state.community) + '/' + sound, {}, 3500);
        if (!response.ok) return;
        await this.sounds.playClip(await response.arrayBuffer(), state.output, volume, () =>
          seq === this.soundSeq && this.room === room && this.value.status === 'Connected' && !this.value.deafened &&
          this.value.soundboard && !this.value.participantAudio[sender]?.muted);
      }
    } catch { /* Ignore malformed packets. */ }
  }

  prepareVoiceSounds() {
    if (this.value.voiceSounds || this.value.soundboard) this.sounds.unlock();
  }

  voiceSounds(enabled: boolean) {
    saveVoiceSounds(enabled);
    this.update({ voiceSounds: enabled });
    if (enabled) this.prepareVoiceSounds();
    else if (!this.value.soundboard) this.sounds.close();
  }

  private playVoiceSound(sound: 'closing' | 'join' | 'leave' | 'mute' | 'unmute', otherParticipant = false) {
    if (this.value.voiceSounds && !this.value.deafened && allowGameCue(sound, otherParticipant)) void this.sounds.play(sound, this.value.output, this.value.volume, otherParticipant);
  }

  async join(community: string, name: string, fresh = false, channel = community, guestPage = false) {
    if (!this.value.community && !this.value.call && !this.busy) this.update({ guestPage });
    this.prepareVoiceSounds();
    return this.connect(community, name, fresh, channel, null);
  }
  async joinDirect(call: string, conversation: string, name: string) {
    this.prepareVoiceSounds();
    return this.connect(call, name, true, call, conversation);
  }
  async reconnect() {
    if (this.value.call && this.value.conversation) return this.connect(this.value.call, this.value.name, true, this.value.call, this.value.conversation);
    if (this.value.community) return this.join(this.value.community, this.value.name, true, this.value.channel ?? this.value.community);
  }
  private async connect(community: string, name: string, fresh: boolean, channel: string, conversation: string | null) {
    if (this.busy || !this.user) return;
    if ((this.value.community || this.value.call) && ((this.value.community ?? this.value.call) !== community || this.value.channel !== channel || !!this.value.call !== !!conversation)) { this.update({ error: 'Leave the current voice room before joining another.' }); return; }
    this.busy = true;
    const epoch = this.epoch;
    this.lastAttempt = Date.now();
    if (fresh) this.request = crypto.randomUUID();
    const starting = !this.value.community && !this.value.call;
    if (starting) this.announcedJoin = false;
    // Re-read storage so a choice made in another tab applies; keep the in-memory choice if storage is unavailable.
    if (starting) { this.update(storedJoin() ?? {}); this.mutedBeforeDeafen = this.value.joinMuted || this.value.pushToTalk; }
    this.update({ community: conversation ? null : community, call: conversation ? community : null, conversation, channel, name, status: 'Joining', error: null,
      ...(starting ? { muted: this.value.joinMuted || this.value.joinDeafened || this.value.pushToTalk, deafened: this.value.joinDeafened } : {}) });
    try {
      const grant = await (conversation ? joinCall(community, this.request) : joinVoice(community, this.request, channel));
      if (epoch !== this.epoch) return;
      this.lease = grant.leaseId; this.generation = grant.generation;
      this.update({ identity: grant.identity, canSpeak: grant.canSpeak, canShareScreen: grant.canShareScreen, canUseCamera: grant.canUseCamera, ...(grant.canSpeak ? {} : { muted: true }) });
      this.disconnect();
      await this.disconnecting;
      if (epoch !== this.epoch) return;
      const room = new Room({ adaptiveStream: true, dynacast: true }); this.room = room;
      this.activity = new AudioActivity(() => this.syncSpeakers(room));
      this.observeSpeakers(room, room.localParticipant);
      room.on(RoomEvent.DataReceived, (bytes, participant, _kind, topic) => {
        if (!participant && topic === 'dosvyazi.sound.v1') void this.receiveEffect(room, bytes);
      });
      room.on(RoomEvent.ParticipantConnected, participant => {
        if (this.room !== room) return;
        if (this.value.status === 'Connected') this.playVoiceSound('join', true);
        this.observeSpeakers(room, participant); this.syncSpeakers(room);
      });
      room.on(RoomEvent.ParticipantDisconnected, participant => {
        if (this.room !== room) return;
        if (this.value.status === 'Connected') this.playVoiceSound('leave', true);
        const listener = this.speakerSubscriptions.get(participant);
        if (listener) participant.off(ParticipantEvent.IsSpeakingChanged, listener);
        this.speakerSubscriptions.delete(participant);
        for (const source of [Track.Source.Camera, Track.Source.ScreenShare]) this.blockedVideo.delete(`${participant.identity}:${source}`);
        const levels = { ...this.value.participantAudio }; delete levels[participant.identity]; this.update({ participantAudio: levels });
        this.syncSpeakers(room); this.syncMedia(room);
      });
      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (this.room !== room) return;
        if (track.kind === Track.Kind.Video) { this.syncMedia(room); return; }
        if (track.kind !== Track.Kind.Audio) return;
        const audioTrack = track as RemoteAudioTrack;
        const element = document.createElement('audio');
        element.muted = true;
        this.audio.set(audioTrack, { element, participant, source: publication.source });
        audioTrack.attach(element);
        this.applyPlayback();
        element.hidden = true; document.body.append(element);
        if (publication.source === Track.Source.Microphone) this.activity?.observe(audioTrack);
      });
      room.on(RoomEvent.TrackUnsubscribed, track => { const audioTrack = track as RemoteAudioTrack; this.audio.get(audioTrack)?.element.remove(); this.audio.delete(audioTrack); this.activity?.remove(audioTrack); this.syncSpeakers(room); this.syncMedia(room); });
      room.on(RoomEvent.TrackPublished, () => { this.applyReceiving(room); this.syncSpeakers(room); this.syncMedia(room); });
      room.on(RoomEvent.TrackUnpublished, publication => { this.mutedScreenShares.delete(publication.trackSid); this.applyReceiving(room); this.syncSpeakers(room); this.syncMedia(room); });
      room.on(RoomEvent.TrackSubscriptionFailed, () => { if (this.room === room) this.update({ receivingError: 'A media subscription failed. Retry receiving or reconnect if it persists.' }); });
      room.on(RoomEvent.LocalTrackPublished, publication => { if (this.room === room && publication.source === Track.Source.Microphone && publication.track?.kind === Track.Kind.Audio) this.activity?.observe(publication.track as LocalAudioTrack); this.syncSpeakers(room); this.syncMedia(room); });
      room.on(RoomEvent.LocalTrackUnpublished, publication => { if (publication.track?.kind === Track.Kind.Audio) this.activity?.remove(publication.track as LocalAudioTrack); this.syncSpeakers(room); this.syncMedia(room); });
      const interrupt = () => { if (this.room === room) { this.soundSeq++; this.sounds.stopClip(); this.releasePtt(); this.stopMedia(room); this.update({ status: 'Reconnecting', speakers: [] }); } };
      room.on(RoomEvent.Reconnecting, interrupt);
      room.on(RoomEvent.SignalReconnecting, interrupt);
      room.on(RoomEvent.Reconnected, () => { if (this.room === room) { this.update({ status: 'Connected' }); this.applyReceiving(room); this.syncMedia(room); this.syncSpeakers(room); void this.poll(); } });
      room.on(RoomEvent.Disconnected, reason => {
        if (this.room !== room) return;
        if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
          // The SFU uses this reason for both moderation and permission/session
          // revocation. Only the authenticated lease state identifies moderation.
          this.disconnect(); this.update({ status: 'Reconnecting', muted: true, speakers: [] }); void this.poll();
        }
        else if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
          this.moderated(); this.update({ error: 'This voice session was opened on another device. Select Join voice to return here.' });
        }
        else { this.releasePtt(); this.stopMedia(room); this.update({ status: 'Reconnecting', speakers: [] }); }
      });
      room.on(RoomEvent.ActiveSpeakersChanged, () => this.syncSpeakers(room));
      const syncTrackState = (publication: { source: Track.Source }) => {
        if (publication.source === Track.Source.ScreenShare) this.applyReceiving(room);
        this.syncSpeakers(room); this.syncMedia(room);
      };
      room.on(RoomEvent.TrackMuted, syncTrackState);
      room.on(RoomEvent.TrackUnmuted, syncTrackState);
      room.on(RoomEvent.AudioPlaybackStatusChanged, playing => { if (this.room === room) this.update({ playbackBlocked: !playing }); });
      await room.connect(grant.url, grant.token, { autoSubscribe: false });
      if (epoch !== this.epoch || this.room !== room) { await room.disconnect(); return; }
      this.update({ status: 'Connected' });
      if (!this.announcedJoin) { this.announcedJoin = true; this.playVoiceSound('join'); }
      this.applyReceiving(room);
      this.syncSpeakers(room);
      this.counter = new ConnectionCounter();
      this.statsStarted = Date.now();
      this.statsTimer = setInterval(() => { void this.sampleConnection(room); }, 2000);
      void this.sampleConnection(room);
      for (const participant of room.remoteParticipants.values()) if (!this.speakerSubscriptions.has(participant)) this.observeSpeakers(room, participant);
      this.syncSpeakers(room);
      this.syncMedia(room);
      await room.startAudio().catch(() => { if (this.room === room) this.update({ playbackBlocked: true }); });
      if (this.room !== room) return;
      this.update({ playbackBlocked: !room.canPlaybackAudio });
      if (!this.value.muted && !this.value.deafened) await this.microphone(false);
      await this.devices();
      this.lastHeartbeat = 0;
    } catch (error) {
      if (epoch === this.epoch) {
        if (error instanceof ApiError && error.code === 'voice_join_stale') {
          this.disconnect(); this.request = crypto.randomUUID();
          this.update({ status: 'Join failed', error: 'Your previous voice session ended. Select Reconnect voice to start a new session.' });
        }
        else if (error instanceof ApiError && error.status === 409) { this.request = crypto.randomUUID(); this.update({ status: 'Access updating', error: error.message }); }
        else this.fail(error);
      }
    } finally { this.busy = false; }
  }

  async leave() {
    if (this.busy || !(this.value.community || this.value.call)) return;
    const community = (this.value.community ?? this.value.call)!; const call = this.value.call; const channel = this.value.channel ?? community; const lease = this.lease;
    if (this.announcedJoin) this.playVoiceSound('leave');
    this.announcedJoin = false;
    this.busy = true; const epoch = ++this.epoch; this.disconnect(); this.update({ status: 'Leaving', participants: [], speakers: [] });
    try {
      if (call) await endCall(call); else if (lease) await endVoice(community, lease, channel);
      if (epoch !== this.epoch) return;
      this.lease = undefined; this.generation = undefined; this.request = crypto.randomUUID(); this.update(initial());
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (this.denied(error)) { this.lease = undefined; this.update(initial()); }
      else this.update({ status: 'Leave not confirmed', error: 'You are disconnected locally. Retry leaving to close the server session.' });
    } finally { this.busy = false; }
  }

  private async poll() {
    const community = this.value.community ?? this.value.call; const call = this.value.call;
    if (!community || this.polling || this.busy || !navigator.onLine || ['Leave not confirmed', 'Join failed'].includes(this.value.status)) return;
    this.polling = true; const epoch = this.epoch;
    try {
      const state = await (call ? callState(call) : getVoice(community, undefined, this.lease, this.value.channel ?? community));
      if (epoch !== this.epoch) return;
      if (!call && state.move) {
        this.epoch++;
        this.disconnect();
        this.lease = undefined;
        this.generation = undefined;
        this.mutedBeforeDeafen = true;
        this.update({ channel: state.move.id, name: state.move.name, muted: true, camera: false, sharing: false,
          participants: [], speakers: [], status: 'Reconnecting' });
        await this.connect(community, state.move.name, true, state.move.id, null);
        return;
      }
      if (state.disconnectedByModerator) { this.moderated(); return; }
      const closingAt = !call && 'closingAt' in state && typeof state.closingAt === 'string' ? state.closingAt : null;
      if (closingAt && closingAt !== this.value.closingAt) this.playVoiceSound('closing');
      this.update({ participants: state.participants, closingAt });
      if (!state.canConnect) { this.disconnect(); this.update({ ...initial(), error: call ? 'Call ended.' : 'Voice access was revoked.' }); this.lease = undefined; return; }
      if (!state.canSpeak && !this.value.muted) await this.microphone(true);
      if (epoch !== this.epoch) return;
      if ((!state.canShareScreen && this.value.sharing) || (!state.canUseCamera && this.value.camera)) this.stopMedia(this.room);
      this.update({ canSpeak: state.canSpeak, canShareScreen: state.canShareScreen, canUseCamera: state.canUseCamera });
      if (state.status === 'Pending') {
        this.disconnect(); this.update({ status: 'Access updating', error: state.controlUnavailable ? 'Voice service is unavailable. Access changes remain pending.' : null, speakers: [] });
      } else if (state.controlUnavailable) {
        this.update({ error: 'Voice service check is unavailable. Try again shortly.' });
      } else if (state.generation !== this.generation || state.myLeaseId !== this.lease || ['Reconnecting', 'Access updating', 'Connection interrupted'].includes(this.value.status)) {
        const changed = (this.generation !== undefined && state.generation !== this.generation) ||
          (this.lease !== undefined && state.myLeaseId !== this.lease);
        if (Date.now() - this.lastAttempt >= 10000) await this.connect(community, this.value.name, changed, this.value.channel ?? community, this.value.conversation);
      } else if (this.lease && Date.now() - this.lastHeartbeat >= 10000) {
        await (call ? heartbeatCall(call, this.lease) : heartbeatVoice(community, this.lease, this.value.channel ?? community)); this.lastHeartbeat = Date.now();
      }
      if (this.value.error === 'Voice access check interrupted. Retrying…' || this.value.error === 'Voice service check is unavailable. Try again shortly.') this.update({ error: null });
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (error instanceof ApiError && error.status === 409) { this.disconnect(); this.update({ status: 'Reconnecting', speakers: [] }); }
      else if (this.denied(error)) this.fail(error);
      else this.update({ error: 'Voice access check interrupted. Retrying…' });
    } finally { this.polling = false; }
  }

  async devices() {
    const epoch = this.epoch;
    try { const devices = await Room.getLocalDevices(undefined, false); if (epoch === this.epoch) this.update({ devices }); }
    catch { if (epoch === this.epoch) this.update({ error: 'Audio devices could not be listed.' }); }
  }
  volume(percent: number) {
    if (!Number.isFinite(percent)) return;
    const volume = Math.max(0, Math.min(100, percent));
    this.update({ volume }); this.applyPlayback();
    try { localStorage.setItem('dosvyazi-output-volume', String(volume)); } catch { /* Volume remains usable without browser storage. */ }
  }
  inputPreference(id: string) { if (!this.room) this.update({ input: id, inputGain: savedInputGain(id) }); }
  participantLevel(identity: string, volume: number, muted: boolean) {
    if (!this.room?.remoteParticipants.has(identity) || !Number.isFinite(volume)) return;
    if (muted || !volume) { this.soundSeq++; this.sounds.stopClip(); }
    this.update({ participantAudio: { ...this.value.participantAudio, [identity]: { volume: Math.max(0, Math.min(100, volume)), muted } } });
    this.applyPlayback();
  }
  private applyPlayback() {
    if (this.value.deafened || !this.value.volume) { this.soundSeq++; this.sounds.stopClip(); }
    for (const { element, participant, source } of this.audio.values()) {
      const level = source === Track.Source.Microphone ? this.value.participantAudio[participant.identity] : undefined;
      const screen = participant.getTrackPublication(Track.Source.ScreenShare);
      const streamLevel = source === Track.Source.ScreenShareAudio && screen ? this.value.screenVolumes[screen.trackSid] ?? 100 : 100;
      element.volume = this.value.volume * (level?.volume ?? 100) * streamLevel / 1000000;
      element.muted = this.value.deafened || level?.muted === true || (source === Track.Source.ScreenShareAudio &&
        (!this.wantsScreenAudio(participant) || (screen !== undefined && this.mutedScreenShares.has(screen.trackSid))));
    }
  }
  private pttDown = (event: KeyboardEvent) => {
    const binding = this.value.shortcuts.talk;
    if (this.pttKeyboardHeld && binding && (event.ctrlKey !== binding.ctrl || event.altKey !== binding.alt || event.shiftKey !== binding.shift || event.metaKey)) this.releasePtt();
    if (!this.room || this.value.status !== 'Connected' || event.defaultPrevented || event.isComposing || event.repeat || document.hidden || shortcutEditing(event.target)) return;
    if (this.value.pushToTalk) {
      // The desktop shell reports this key globally; handling it here too would end holds on key-repeat quirks.
      if (this.nativeActive || this.nativePending || this.value.pttHeld || !matchesShortcut(event, binding)) return;
      this.pttKeyboardHeld = true; event.preventDefault(); void this.holdToTalk(true);
    } else if (!this.nativeActive && !this.nativePending && matchesShortcut(event, this.value.shortcuts.mute) && this.toggleMicrophoneShortcut()) {
      event.preventDefault();
    }
  };
  private toggleMicrophoneShortcut() {
    const state = this.value;
    if (!this.room || state.status !== 'Connected' || !state.shortcuts.mute || state.pushToTalk || state.deafened || !state.canSpeak || state.changingAudio || state.changingQuality || state.changingNoiseSuppression) return false;
    void this.toggleMicrophone(!state.muted);
    return true;
  }
  private pttUp = (event: KeyboardEvent) => {
    const binding = this.value.shortcuts.talk;
    if (this.pttKeyboardHeld && (!binding || event.code === binding.code || event.ctrlKey !== binding.ctrl || event.altKey !== binding.alt || event.shiftKey !== binding.shift || event.metaKey)) this.releasePtt();
  };
  private shortcutFocus = (event: FocusEvent) => { if (shortcutEditing(event.target)) this.releasePtt(); };
  private pttVisibility = () => { if (document.hidden && !this.nativeHeld) this.releasePtt(); };
  private releasePtt = () => {
    this.pttKeyboardHeld = false; this.nativeHeld = false; clearTimeout(this.nativeWatchdog);
    if (!this.room && !this.ptt && !this.value.pttHeld) return;
    if (!this.value.pushToTalk && !this.ptt) return;
    this.pttIntent++; this.ptt?.close();
    if (this.pttOpening && this.value.noiseEngine !== 'browser') { this.ptt?.dispose(); this.ptt = undefined; }
    const track = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
    if (track) { track.mediaStreamTrack.enabled = false; void track.mute().catch(() => {}); }
    for (const pending of this.qualityCapture) if (pending.source === Track.Source.Microphone) { pending.mediaStreamTrack.enabled = false; void (pending as LocalAudioTrack).mute().catch(() => {}); }
    this.update({ pttHeld: false, muted: true });
    if (this.room) this.syncSpeakers(this.room);
  };
  pttKey(value: 'KeyV' | 'KeyB' | 'ControlRight') {
    if (!['KeyV', 'KeyB', 'ControlRight'].includes(value)) return null;
    return this.shortcut('talk', plainShortcut(value));
  }
  shortcut(action: keyof VoiceShortcuts, binding: VoiceShortcut | null): string | null {
    if (binding !== null && !validShortcut(binding)) return 'This shortcut is reserved or unsupported. Choose another combination.';
    if (sameShortcut(binding, this.value.shortcuts[action === 'talk' ? 'mute' : 'talk'])) return 'This shortcut is already assigned to the other microphone action.';
    this.releasePtt();
    const shortcuts = { ...this.value.shortcuts, [action]: binding === null ? null : { ...binding } };
    this.update({ shortcuts }); saveShortcuts(shortcuts); return null;
  }
  resetShortcuts() {
    this.releasePtt(); const shortcuts = defaultShortcuts(); this.update({ shortcuts }); saveShortcuts(shortcuts);
  }
  microphoneModeBusy() {
    const state = this.value;
    return (!!(state.community || state.call) && (state.status !== 'Connected' || !this.room))
      || state.changingAudio || !!state.changingQuality || state.changingNoiseSuppression;
  }
  async pushToTalk(enabled: boolean) {
    if (this.microphoneModeBusy() || enabled === this.value.pushToTalk) return;
    if (enabled && (!this.value.canSpeak || typeof AudioContext === 'undefined' || !navigator.mediaDevices?.getUserMedia)) return;
    try { localStorage.setItem('dosvyazi-push-to-talk', String(enabled)); } catch { /* Session setting remains usable. */ }
    const room = this.room;
    if (!room) { this.update({ pushToTalk: enabled }); return; }
    this.enhancedIntent++; this.enhanced?.dispose(); this.enhanced = undefined;
    this.update({ enhancedNoiseApplied: false, enhancedStarting: false });
    this.update({ pushToTalk: enabled, changingAudio: true, muted: true, pttHeld: false, noiseSuppressionApplied: null });
    this.pttIntent++; this.ptt?.dispose(); this.ptt = undefined;
    try {
      const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (track) { track.stop(); await room.localParticipant.unpublishTrack(track); }
    } catch { if (this.room === room) this.update({ error: 'Microphone mode could not change. Leave voice and try again.' }); }
    finally { if (this.room === room) this.update({ changingAudio: false }); }
  }
  /** `global`: the desktop shell's key watcher, which keeps working while the window is hidden or minimized. */
  async holdToTalk(held: boolean, global = false) {
    if (!held) { this.releasePtt(); return; }
    const room = this.room;
    if (!this.value.pushToTalk || this.value.pttHeld || this.pttOpening || !room || room.state !== 'connected' || !this.value.canSpeak || this.value.deafened || this.value.changingAudio || this.value.changingQuality || this.value.changingNoiseSuppression || (document.hidden && !global)) return;
    const intent = ++this.pttIntent;
    const engine = this.value.noiseEngine;
    const current = () => this.room === room && room.state === 'connected' && this.value.pushToTalk && this.value.pttHeld && this.pttIntent === intent && this.value.canSpeak && !this.value.deafened;
    this.update({ pttHeld: true, changingAudio: true, error: null, enhancedNoiseError: null }); this.pttOpening = true;
    let gate = this.ptt;
    try {
      if (!gate?.live) {
        gate?.dispose(); gate = new PttMicrophone(() => {
          if (this.room !== room || this.ptt !== gate) return;
          this.releasePtt(); gate?.dispose(); this.ptt = undefined;
          if (gate) void room.localParticipant.unpublishTrack(gate.publicationTrack).catch(() => {});
          this.update({ error: 'Microphone stopped. Hold the button again to retry.' });
        }); this.ptt = gate;
        await gate.capture({ echoCancellation: true, autoGainControl: true,
          ...(this.value.input === 'default' ? {} : { deviceId: { exact: this.value.input } }),
          ...(this.value.noiseSuppressionSupported || engine !== 'browser' ? { noiseSuppression: engine === 'browser' && this.value.noiseSuppression } : {}) }, engine);
        if (!current()) { gate.dispose(); if (this.ptt === gate) this.ptt = undefined; return; }
        gate.setGain(this.value.inputGain);
        await gate.track.mute();
        if (!current()) { gate.dispose(); if (this.ptt === gate) this.ptt = undefined; return; }
        await room.localParticipant.publishTrack(gate.publicationTrack, { ...qualityPublishOptions('audio', this.value.quality), source: Track.Source.Microphone });
      }
      if (!current()) {
        gate.close(); await gate.track.mute();
        if (this.room !== room || !gate.live) { gate.dispose(); await room.localParticipant.unpublishTrack(gate.publicationTrack).catch(() => {}); }
        return;
      }
      await gate.resume();
      if (!current()) { gate.close(); return; }
      await gate.track.unmute();
      if (!current()) { gate.close(); gate.track.mediaStreamTrack.enabled = false; await gate.track.mute(); return; }
      if (room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack !== gate.track || !gate.open())
        throw new DOMException('Microphone publication is unavailable', 'NotReadableError');
      this.update({ muted: false, noiseSuppressionApplied: engine === 'browser' ? gate.settings?.noiseSuppression ?? null : null, enhancedNoiseApplied: engine !== 'browser' }); this.syncSpeakers(room); void this.devices();
    } catch (error) {
      gate?.dispose(); if (this.ptt === gate) this.ptt = undefined;
      if (gate) await room.localParticipant.unpublishTrack(gate.publicationTrack).catch(() => {});
      if (this.room === room && this.pttIntent === intent) this.update({ pttHeld: false, muted: true, enhancedNoiseApplied: false,
        ...(engine !== 'browser' ? { enhancedNoiseError: enhancedFailure(error) } : { error: microphoneFailure(error) }) });
    } finally { if (this.room === room) { this.pttOpening = false; this.update({ changingAudio: false }); } }
  }
  async quality(source: QualitySource, level: ScreenQuality) {
    if (!validQuality(source, level) || this.value.changingScreenContent || this.value.changingQuality || this.value.changingMedia || this.value.changingAudio || this.value.changingNoiseSuppression) return;
    if (this.value.quality[source] === level && !this.value.qualityError) return;
    const next: MediaQuality = { ...this.value.quality, [source]: level };
    const save = () => {
      this.update({ quality: next, qualityError: null });
      try { localStorage.setItem(`dosvyazi-quality-${source}`, level); } catch { /* Keep the current session usable without storage. */ }
    };
    const room = this.room;
    const trackSource = source === 'audio' ? Track.Source.Microphone : source === 'camera' ? Track.Source.Camera : Track.Source.ScreenShare;
    const publication = room?.localParticipant.getTrackPublication(trackSource);
    const track = publication?.track;
    // Choosing an inactive source's profile must never start capture or request permission.
    if (!track || track.mediaStreamTrack.readyState !== 'live') { save(); return; }
    if (!room || room.state !== 'connected') return;
    const epoch = this.mediaEpoch;
    const current = () => this.room === room && this.mediaEpoch === epoch && room.state === 'connected' && track.mediaStreamTrack.readyState === 'live' &&
      (source === 'audio' ? this.value.canSpeak : source === 'camera' ? this.value.canUseCamera : this.value.canShareScreen);
    const constraints = track.mediaStreamTrack.getConstraints();
    const contentHint = track.mediaStreamTrack.contentHint;
    this.qualityCapture.add(track);
    this.update({ changingQuality: source, qualityError: null, ...(source === 'audio' ? { changingAudio: true } : { changingMedia: true }) });
    let unpublished = false;
    const discard = async () => { track.stop(); if (this.ptt?.track === track) { this.ptt.dispose(); this.ptt = undefined; this.releasePtt(); } if (this.enhanced?.track === track) { this.enhanced.dispose(); this.enhanced = undefined; this.update({ enhancedNoiseApplied: false }); } this.capture.delete(track); await room.localParticipant.unpublishTrack(track).catch(() => {}); };
    try {
      if (source !== 'audio') {
        if (source === 'screen') track.mediaStreamTrack.contentHint = screenIntent(this.value.screenContent, next.screen).hint;
        await track.mediaStreamTrack.applyConstraints({ ...constraints, ...videoConstraints(source, next) });
        if (!current()) { await discard(); return; }
        const applied = track.mediaStreamTrack.getSettings();
        const limits = videoConstraints(source, next);
        // Some browsers resolve applyConstraints without honoring a requested cap.
        for (const key of ['width', 'height', 'frameRate'] as const) {
          const maximum = (limits[key] as ConstrainDoubleRange).max;
          if (maximum !== undefined && applied[key] !== undefined && applied[key]! > maximum + 0.5) throw new Error('Unconfirmed media constraint');
        }
      }
      // Public SDK operations, one source only. Keep the capture alive; never republish all tracks.
      await room.localParticipant.unpublishTrack(track, false); unpublished = true;
      if (!current()) { await discard(); return; }
      if (source === 'audio' && (this.value.muted || this.value.deafened)) await (track as LocalAudioTrack).mute();
      if (!current()) { await discard(); return; }
      await room.localParticipant.publishTrack(track, { ...publication.options, ...qualityPublishOptions(source, next, this.value.screenContent), source: trackSource });
      if (source === 'screen' && track instanceof LocalVideoTrack) await this.confirmScreenPriority(room, track, next.screen);
      if (!current()) { await discard(); return; }
      save(); this.syncMedia(room); this.syncSpeakers(room);
    } catch {
      if (!current()) { await discard(); return; }
      try {
        // A rejected publish can leave its CID pending in the SFU. Do not retry
        // that same capture automatically: stop only this source for explicit recovery.
        if (unpublished) throw new Error('Publication must be restarted explicitly');
        if (source !== 'audio') {
          track.mediaStreamTrack.contentHint = contentHint;
          await track.mediaStreamTrack.applyConstraints(constraints);
        }
        if (!current()) { await discard(); return; }
        this.update({ qualityError: 'Quality could not be changed. The previous setting is kept. Try again.' });
      } catch {
        await discard();
        if (this.room === room) this.update({ ...(source === 'audio' ? { muted: true } : {}), qualityError: 'Quality could not be restored. Enable the affected source to try again.' });
      }
      if (this.room === room) { this.syncMedia(room); this.syncSpeakers(room); }
    } finally {
      this.qualityCapture.delete(track);
      if (this.room === room && this.mediaEpoch === epoch) this.update({ changingQuality: null, ...(source === 'audio' ? { changingAudio: false } : { changingMedia: false }) });
    }
  }
  private async confirmScreenPriority(room: Room, track: LocalVideoTrack, level: ScreenQuality) {
    const epoch = this.mediaEpoch, next = screenIntent(this.value.screenContent, level);
    const current = () => this.room === room && this.mediaEpoch === epoch && this.value.canShareScreen && track.mediaStreamTrack.readyState === 'live';
    if (!current()) return;
    try {
      track.mediaStreamTrack.contentHint = next.hint;
      await track.setDegradationPreference(next.degradationPreference);
      if (!current()) return;
      if (track.mediaStreamTrack.contentHint !== next.hint || track.sender?.getParameters().degradationPreference !== next.degradationPreference) throw new Error('Unconfirmed initial preference');
      this.update({ screenContentError: null });
    } catch { if (current()) this.update({ screenContentError: 'Your browser could not confirm the selected screen priority. The screen is shared; actual motion and detail may differ.' }); }
  }
  async screenContent(content: ScreenContent) {
    if (!['auto', 'detail', 'motion'].includes(content) || !this.value.canShareScreen || this.value.changingScreenContent || this.value.changingMedia || this.value.changingQuality || this.value.changingAudio) return;
    const room = this.room;
    if (!room || room.state !== 'connected') return;
    const track = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack;
    const save = () => { this.update({ screenContent: content, screenContentError: null }); try { localStorage.setItem('dosvyazi-screen-content', content); } catch { /* Current-session preference still works. */ } };
    if (!track || track.mediaStreamTrack.readyState !== 'live') { save(); return; }
    const epoch = this.mediaEpoch, hint = track.mediaStreamTrack.contentHint;
    const oldPreference = screenIntent(this.value.screenContent, this.value.quality.screen).degradationPreference;
    const current = () => this.room === room && room.state === 'connected' && this.mediaEpoch === epoch && track.mediaStreamTrack.readyState === 'live' && room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack === track;
    this.update({ changingScreenContent: true, screenContentError: null });
    try {
      const next = screenIntent(content, this.value.quality.screen);
      track.mediaStreamTrack.contentHint = next.hint;
      await track.setDegradationPreference(next.degradationPreference);
      if (!current()) return;
      // SDK2.22 logs setParameters failures instead of throwing. Confirm readback.
      if (track.mediaStreamTrack.contentHint !== next.hint || track.sender?.getParameters().degradationPreference !== next.degradationPreference) throw new Error('Unconfirmed screen preference');
      save();
    } catch {
      if (!current()) return;
      track.mediaStreamTrack.contentHint = hint;
      await track.setDegradationPreference(oldPreference).catch(() => {});
      if (current()) this.update({ screenContentError: 'Screen motion preference could not be confirmed. The previous choice is kept; your screen remains shared.' });
    } finally { if (this.room === room && this.mediaEpoch === epoch) this.update({ changingScreenContent: false }); }
  }
  async setNoiseEngine(engine: NoiseEngine) {
    const room = this.room;
    if (this.microphoneModeBusy() || this.value.pttHeld || (engine !== 'browser' && (!this.value.enhancedNoiseSupported || (room && !this.value.canSpeak))) || engine === this.value.noiseEngine) return;
    saveNoiseEngine(engine);
    if (!room) { this.update({ noiseEngine: engine, enhancedNoiseError: null }); return; }
    this.releasePtt(); this.ptt?.dispose(); this.ptt = undefined;
    this.enhancedIntent++; this.enhanced?.dispose(); this.enhanced = undefined;
    const old = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
    old?.stop();
    this.update({ noiseEngine: engine, enhancedNoiseApplied: false, enhancedNoiseError: null, noiseSuppressionError: null,
      noiseSuppressionApplied: null, muted: true, changingAudio: true });
    try {
      if (old) await room.localParticipant.unpublishTrack(old);
    } catch { if (this.room === room) this.update({ enhancedNoiseError: 'Microphone processing could not change. Leave voice and try again.' }); }
    finally { if (this.room === room) { this.update({ changingAudio: false }); this.syncSpeakers(room); } }
  }
  private cancelEnhancedMicrophone() {
    this.enhancedIntent++; this.enhanced?.dispose(); this.enhanced = undefined;
    this.update({ muted: true, enhancedStarting: false, enhancedNoiseApplied: false });
    if (this.room) this.syncSpeakers(this.room);
  }
  private async setEnhancedMicrophone(room: Room, muted: boolean) {
    if (muted) {
      this.enhanced?.close();
      const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      if (track) { track.mediaStreamTrack.enabled = false; await track.mute(); }
      if (this.room === room) { this.update({ muted: true }); this.syncSpeakers(room); }
      return true;
    }
    const engine = this.value.noiseEngine;
    const enhanced = engine !== 'browser';
    if (!this.value.canSpeak || this.value.deafened || (enhanced && !this.value.enhancedNoiseSupported)) return false;
    const intent = ++this.enhancedIntent;
    this.update({ enhancedStarting: enhanced, enhancedNoiseError: null });
    let graph = this.enhanced;
    const current = () => this.room === room && room.state === 'connected' && this.enhancedIntent === intent && this.value.noiseEngine === engine && this.value.canSpeak && !this.value.deafened;
    try {
      if (!graph?.live) {
        graph?.dispose();
        const old = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
        if (old) { old.stop(); await room.localParticipant.unpublishTrack(old); }
        if (!current()) return false;
        graph = new GatedMicrophone(() => {
          if (this.room !== room || this.enhanced !== graph) return;
          this.enhancedIntent++; graph?.dispose(); this.enhanced = undefined;
          if (graph) void room.localParticipant.unpublishTrack(graph.publicationTrack).catch(() => {});
          this.update({ muted: true, enhancedStarting: false, enhancedNoiseApplied: false, ...(enhanced ? { enhancedNoiseError: 'Enhanced noise processing stopped. Your microphone is muted. Enable it to retry or turn enhanced processing off.' } : { error: 'Microphone stopped. Enable it to try again.' }) });
          this.syncSpeakers(room);
        });
        this.enhanced = graph;
        await graph.capture({ echoCancellation: true, autoGainControl: true,
          ...(this.value.noiseSuppressionSupported || enhanced ? { noiseSuppression: enhanced ? false : this.value.noiseSuppression } : {}),
          ...(this.value.input === 'default' ? {} : { deviceId: { exact: this.value.input } }) }, engine);
        if (!current()) return false;
        graph.setGain(this.value.inputGain);
        await graph.track.mute();
      }
      if (!current() || !graph.live) return false;
      if (room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack !== graph.track)
        await room.localParticipant.publishTrack(graph.publicationTrack, { ...qualityPublishOptions('audio', this.value.quality), source: Track.Source.Microphone });
      if (!current()) return false;
      await graph.resume();
      if (!current()) return false;
      await graph.track.unmute();
      if (!current() || !graph.open()) return false;
      this.update({ muted: false, error: null, enhancedNoiseApplied: enhanced, noiseSuppressionApplied: enhanced ? null : graph.settings?.noiseSuppression ?? null }); this.syncSpeakers(room); void this.devices();
      return true;
    } catch (error) {
      if (current()) this.update({ muted: true, enhancedNoiseApplied: false, ...(enhanced ? { enhancedNoiseError: enhancedFailure(error) } : { error: microphoneFailure(error) }) });
      return false;
    } finally {
      if (!current() || !graph?.live || this.value.muted) {
        graph?.dispose(); if (this.enhanced === graph) this.enhanced = undefined;
        if (graph) await room.localParticipant.unpublishTrack(graph.publicationTrack).catch(() => {});
      }
      if (this.room === room) this.update({ enhancedStarting: false });
    }
  }
  async noiseSuppression(enabled: boolean) {
    if (this.value.pushToTalk || this.value.noiseEngine !== 'browser') return;
    const room = this.room;
    if (!room || room.state !== 'connected' || !this.value.canSpeak || !this.value.noiseSuppressionSupported || this.value.changingAudio || this.value.changingNoiseSuppression) return;
    this.update({ noiseSuppression: enabled, noiseSuppressionError: null });
    try { localStorage.setItem('dosvyazi-noise-suppression', String(enabled)); } catch { /* Keep this session's preference when storage is unavailable. */ }
    // Our input-volume chain captures with the browser setting, so a change needs a fresh capture.
    if (this.enhanced) { await this.restartGraph(room); return; }
    await this.applyNoiseSuppression(room);
  }
  /** Recreates the input-volume chain (new device or browser processing) and restores the mic if it was on. */
  private async restartGraph(room: Room) {
    const live = !this.value.muted;
    this.update({ changingAudio: true });
    try {
      this.enhancedIntent++; const graph = this.enhanced; this.enhanced = undefined; graph?.dispose();
      if (graph) await room.localParticipant.unpublishTrack(graph.publicationTrack).catch(() => {});
      if (this.room !== room) return;
      this.update({ muted: true });
      if (live && room.state === 'connected') await this.setEnhancedMicrophone(room, false);
    } finally { if (this.room === room) this.update({ changingAudio: false }); }
  }
  /** Sets outgoing mic volume (0–300 %) for the current input device and remembers it. */
  async setInputGain(percent: number) {
    if (!Number.isFinite(percent)) return;
    const inputGain = Math.max(0, Math.min(300, Math.round(percent)));
    this.update({ inputGain });
    try { localStorage.setItem(`dosvyazi-input-gain:${this.value.input}`, String(inputGain)); } catch { /* Applies for this page only. */ }
    this.enhanced?.setGain(inputGain); this.ptt?.setGain(inputGain);
    // The plain path has no gain stage: switch a live microphone onto our chain the first time it is needed.
    const room = this.room;
    if (room && !this.enhanced && !this.value.pushToTalk && !this.value.muted && inputGain !== 100 && room.state === 'connected' && !this.value.changingAudio) {
      this.update({ changingAudio: true });
      try { await this.setMicrophone(room, true); if (this.room === room) await this.setEnhancedMicrophone(room, false); }
      finally { if (this.room === room) this.update({ changingAudio: false }); }
    }
  }
  private levelTap: { context: AudioContext; analyser: AnalyserNode; track: MediaStreamTrack; samples: Float32Array<ArrayBuffer> } | undefined;
  /** Outgoing microphone peak level in dBFS for the meter; −100 when the mic is off. */
  inputLevel() {
    if (this.value.muted || this.value.deafened) return -100;
    const graph = this.enhanced ?? this.ptt;
    if (graph) return graph.level();
    const track = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack?.mediaStreamTrack;
    if (!track || track.readyState !== 'live') return -100;
    if (this.levelTap?.track !== track) {
      void this.levelTap?.context.close().catch(() => {});
      const context = new AudioContext(); const analyser = context.createAnalyser(); analyser.fftSize = 4096;
      // Read-only tap: it never feeds back into what is sent to the call.
      context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
      this.levelTap = { context, analyser, track, samples: new Float32Array(4096) };
    }
    const tap = this.levelTap; tap.analyser.getFloatTimeDomainData(tap.samples);
    return peakDb(tap.samples);
  }
  releaseLevelTap() { void this.levelTap?.context.close().catch(() => {}); this.levelTap = undefined; }
  private async applyNoiseSuppression(room: Room) {
    if (this.room !== room || this.value.noiseEngine !== 'browser' || this.enhanced) return;
    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
    if (!this.value.noiseSuppressionSupported || !track || !microphoneIsLive(track)) {
      this.update({ noiseSuppressionApplied: null, noiseSuppressionError: null }); return;
    }
    const epoch = ++this.noiseEpoch;
    const current = () => this.room === room && epoch === this.noiseEpoch && room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack === track;
    this.update({ changingNoiseSuppression: true });
    try {
      // Preserve device/echo/gain constraints because native applyConstraints replaces them.
      if (track.mediaStreamTrack.getSettings().noiseSuppression !== this.value.noiseSuppression)
        await track.applyConstraints({ ...track.mediaStreamTrack.getConstraints(), noiseSuppression: this.value.noiseSuppression });
      if (!current()) return;
      if (track.mediaStreamTrack.getSettings().noiseSuppression !== this.value.noiseSuppression) {
        // Some browsers accept processing constraints but only apply them on new capture.
        // Never reacquire a muted/deafened microphone just to change this preference.
        if (this.value.muted || this.value.deafened || !this.value.canSpeak || room.state !== 'connected') {
          this.update({ noiseSuppressionApplied: null, noiseSuppressionError: null }); return;
        }
        const source = track.mediaStreamTrack;
        // Chromium can share the old source's processing with a parallel capture.
        // Release only this voice track before requesting the new processing mode.
        source.stop();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: {
          ...source.getConstraints(), noiseSuppression: this.value.noiseSuppression,
        }, video: false });
        const replacement = stream.getAudioTracks()[0];
        for (const other of stream.getTracks()) if (other !== replacement) other.stop();
        if (!replacement) throw new Error('No microphone track');
        replacement.enabled = false; this.noiseCapture.add(replacement);
        try {
          if (!current() || track.mediaStreamTrack !== source) return;
          if (this.value.muted || this.value.deafened || !this.value.canSpeak || room.state !== 'connected') {
            this.update({ noiseSuppressionApplied: null, noiseSuppressionError: null }); return;
          }
          if (replacement.getSettings().noiseSuppression === this.value.noiseSuppression) {
            await track.replaceTrack(replacement, { userProvidedTrack: false });
            if (!current() || room.state !== 'connected' || !this.value.canSpeak) { replacement.stop(); return; }
            // Respect mute/deafen changes made while replaceTrack was pending.
            replacement.enabled = !track.isMuted && !this.value.muted && !this.value.deafened;
            this.activity?.remove(track); this.activity?.observe(track); void this.activity?.resume();
          } else throw new Error('Unconfirmed microphone processing');
        } finally {
          this.noiseCapture.delete(replacement);
          if (track.mediaStreamTrack !== replacement) replacement.stop();
        }
      }
      if (!current()) return;
      const applied = track.mediaStreamTrack.getSettings().noiseSuppression;
      this.update({ noiseSuppressionApplied: applied ?? null,
        noiseSuppressionError: applied === this.value.noiseSuppression ? null : 'Your browser could not confirm the requested noise suppression setting.' });
    } catch {
      if (current()) {
        if (!microphoneIsLive(track)) {
          await track.mute();
          if (current()) this.update({ muted: true, noiseSuppressionApplied: null,
            noiseSuppressionError: 'Microphone refresh failed. Your microphone is muted. Enable it to try again.' });
        } else this.update({ noiseSuppressionApplied: track.mediaStreamTrack.getSettings().noiseSuppression ?? null,
          noiseSuppressionError: 'Noise suppression could not be changed. Your microphone keeps its previous setting.' });
      }
    } finally { if (this.room === room && epoch === this.noiseEpoch) this.update({ changingNoiseSuppression: false }); }
  }
  /** User panel mic button: works before joining and remembers the choice for the next join. */
  async preferMicrophone(muted: boolean) {
    const joinDeafened = muted ? this.value.joinDeafened : false;
    saveJoin(muted, joinDeafened); this.update({ joinMuted: muted, joinDeafened });
    if (!this.room) return;
    if (!muted && this.value.deafened) await this.deafen(false);
    else await this.toggleMicrophone(muted);
  }
  /** User panel deafen button: works before joining and remembers the choice for the next join. */
  async preferDeafen(deafened: boolean) {
    const joinMuted = this.value.joinMuted;
    saveJoin(joinMuted, deafened); this.update({ joinDeafened: deafened, joinMuted });
    if (this.room) await this.deafen(deafened);
  }
  async toggleMicrophone(muted: boolean) {
    const room = this.room;
    const previous = this.value.muted;
    this.prepareVoiceSounds();
    await this.microphone(muted);
    if (room && room === this.room && this.value.status === 'Connected' && previous !== muted && this.value.muted === muted)
      this.playVoiceSound(muted ? 'mute' : 'unmute');
  }

  async microphone(muted: boolean) {
    if (muted && this.value.enhancedStarting) { this.cancelEnhancedMicrophone(); return; }
    if (this.value.pushToTalk) { if (muted) this.releasePtt(); else return; }
    const room = this.room;
    if (room && muted && this.value.changingQuality === 'audio') { await this.muteQualityCapture(room); return; }
    if (!room || room.state !== 'connected' || this.value.changingAudio) return;
    if (!muted && !this.value.canSpeak) { this.update({ muted: true, error: 'SpeakVoice is denied. You can listen.' }); return; }
    this.update({ changingAudio: true });
    try { await this.setMicrophone(room, muted); }
    finally { if (this.room === room) this.update({ changingAudio: false }); }
  }
  private async muteQualityCapture(room: Room) {
    this.enhanced?.close();
    this.update({ muted: true });
    for (const track of this.qualityCapture) if (track.source === Track.Source.Microphone) {
      track.mediaStreamTrack.enabled = false;
      await (track as LocalAudioTrack).mute().catch(() => {});
    }
    if (this.room === room) this.syncSpeakers(room);
  }
  private async setMicrophone(room: Room, muted: boolean) {
    // Client-side noise suppression and non-default input volume use the gated capture graph.
    if (this.value.noiseEngine !== 'browser' || this.enhanced || this.value.inputGain !== 100) return this.setEnhancedMicrophone(room, muted);
    try {
      const previous = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      if (!muted && previous && !previous.isMuted && !microphoneIsLive(previous))
        await room.localParticipant.unpublishTrack(previous.mediaStreamTrack);
      if (this.room !== room || room.state !== 'connected') return false;
      const publication = await room.localParticipant.setMicrophoneEnabled(!muted, {
        ...(this.value.input === 'default' ? {} : { deviceId: this.value.input }),
        ...(this.value.noiseSuppressionSupported ? { noiseSuppression: this.value.noiseSuppression } : {}),
      }, qualityPublishOptions('audio', this.value.quality));
      if (!muted && (!publication?.audioTrack || !microphoneIsLive(publication.audioTrack)))
        throw new DOMException('Microphone capture did not provide a live track', 'NotReadableError');
      if (this.room === room) await this.activity?.resume();
      if (this.room === room) { this.update({ muted, error: null }); if (!muted) void this.applyNoiseSuppression(room); this.syncSpeakers(room); await this.devices(); }
      return true;
    } catch (error) {
      if (this.room === room) {
        // Do not retain an ended, unmuted SDK publication after a failed capture:
        // a later enable can otherwise unmute that publication without reacquiring.
        const failed = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
        if (failed) { failed.stop(); await room.localParticipant.unpublishTrack(failed).catch(() => {}); }
        if (this.room === room) this.update({ muted: true, error: microphoneFailure(error) });
      }
      return false;
    }
  }
  async deafen(deafened: boolean) {
    if (deafened) this.releasePtt();
    const room = this.room;
    if (room && deafened && this.value.enhancedStarting) {
      this.cancelEnhancedMicrophone(); this.mutedBeforeDeafen = true; this.update({ deafened: true }); this.applyPlayback();
      await room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack?.mute().catch(() => {}); return;
    }
    if (room && deafened && this.value.pushToTalk && this.value.changingAudio) {
      this.mutedBeforeDeafen = true; this.update({ deafened: true }); this.applyPlayback();
      await room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack?.mute().catch(() => {});
      return;
    }
    if (room && deafened && this.value.changingQuality === 'audio' && !this.value.deafened) {
      this.mutedBeforeDeafen = this.value.muted;
      for (const { element } of this.audio.values()) element.muted = true;
      this.update({ deafened: true });
      await this.muteQualityCapture(room);
      if (this.room === room) await room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack?.mute().catch(() => {});
      return;
    }
    if (!room || room.state !== 'connected' || this.value.changingAudio || this.value.deafened === deafened) return;
    this.update({ changingAudio: true });
    try {
      if (deafened) {
        this.mutedBeforeDeafen = this.value.muted;
        if (!await this.setMicrophone(room, true)) return;
      }
      if (this.room !== room) return;
      this.update({ deafened });
      const screenAudio = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack;
      if (screenAudio) { if (deafened) await screenAudio.mute(); else await screenAudio.unmute(); }
      this.applyPlayback();
      if (!deafened && !this.mutedBeforeDeafen && this.value.canSpeak && !this.value.pushToTalk) await this.setMicrophone(room, false);
      this.syncSpeakers(room);
    } finally { if (this.room === room) this.update({ changingAudio: false }); }
  }
  async device(kind: 'audioinput' | 'audiooutput', id: string) {
    if (kind === 'audioinput' && this.value.pushToTalk) return;
    const room = this.room;
    if (!room || this.value.changingQuality) return;
    if (kind === 'audioinput' && this.value.noiseEngine === 'browser' && this.enhanced) {
      if (this.value.changingAudio) return;
      this.update({ input: id, inputGain: savedInputGain(id) }); await this.restartGraph(room); return;
    }
    if (kind === 'audioinput' && this.value.noiseEngine !== 'browser') {
      if (!this.value.muted || this.value.changingAudio) return;
      this.enhancedIntent++; const graph = this.enhanced; this.enhanced = undefined; graph?.dispose();
      if (graph) await room.localParticipant.unpublishTrack(graph.publicationTrack).catch(() => {});
      if (this.room === room) this.update({ input: id, inputGain: savedInputGain(id), enhancedNoiseApplied: false, enhancedNoiseError: null });
      return;
    }
    try {
      if (!await room.switchActiveDevice(kind, id)) throw new Error();
      if (this.room === room) this.update(kind === 'audioinput' ? { input: id, inputGain: savedInputGain(id), error: null } : { output: id, error: null });
      if (kind === 'audioinput' && this.room === room) await this.applyNoiseSuppression(room);
    } catch (error) {
      if (this.room !== room) return;
      const failed = kind === 'audioinput' ? room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack : undefined;
      if (failed && !microphoneIsLive(failed)) {
        await room.localParticipant.unpublishTrack(failed.mediaStreamTrack).catch(() => {});
        if (this.room === room) this.update({ muted: true });
      }
      if (this.room === room) this.update({ error: kind === 'audioinput' ? microphoneFailure(error) : 'The selected audio device is unavailable in this browser. Use the default device or try another.' });
    }
  }
  async playback() {
    const room = this.room;
    if (!room || this.value.startingPlayback) return;
    this.prepareVoiceSounds();
    this.update({ startingPlayback: true });
    try {
      await room.startAudio();
      if (this.room === room) await this.activity?.resume();
      if (this.room === room) this.update({ playbackBlocked: !room.canPlaybackAudio, error: room.canPlaybackAudio ? null : 'Playback could not start. Check your browser audio settings.' });
    }
    catch { if (this.room === room) this.update({ error: 'Playback could not start. Check your browser audio settings.' }); }
    finally { if (this.room === room) this.update({ startingPlayback: false }); }
  }

  mediaLimits(limits: MediaLimits) {
    if (!validBudget(limits.budgetMiB)) return;
    if (limits.adaptive !== this.value.limits.adaptive) this.adaptation = new AdaptiveMedia();
    saveLimits(limits);
    this.update({ limits, ...this.adaptation.resolve(this.value.receiving, limits, this.value.connection) });
    if (this.room) { this.applyReceiving(this.room); this.syncMedia(this.room); }
  }
  receiving(value: VoiceSnapshot['receiving']) {
    if (!['all', 'screen', 'none'].includes(value)) return;
    this.update({ receiving: value, receivingError: null, ...this.adaptation.resolve(value, this.value.limits, this.value.connection) });
    try { localStorage.setItem('dosvyazi-receive-video', value); } catch { /* Session preference still applies. */ }
    if (this.room) { this.applyReceiving(this.room, true); this.syncMedia(this.room); }
  }
  viewVideo(viewingVideo: boolean) {
    if (this.value.viewingVideo === viewingVideo) return;
    this.update({ viewingVideo });
    if (this.room) this.applyReceiving(this.room);
  }
  /** Sets how loud a remote screen share's sound plays for this viewer only. */
  screenVolume(id: string, volume: number) {
    if (!Number.isFinite(volume) || !this.value.videos.some(video => video.id === id && !video.local && video.source === 'screen')) return;
    this.update({ screenVolumes: { ...this.value.screenVolumes, [id]: Math.max(0, Math.min(100, Math.round(volume))) } });
    this.applyPlayback();
  }
  muteScreenAudio(id: string, muted: boolean) {
    const room = this.room;
    if (!room || !this.value.videos.some(video => video.id === id && !video.local && video.source === 'screen')) return;
    if (muted) this.mutedScreenShares.add(id); else this.mutedScreenShares.delete(id);
    this.applyPlayback();
    this.syncMedia(room);
  }
  receiveVideo(id: string, receive: boolean) {
    const room = this.room;
    const participant = room && [...room.remoteParticipants.values()].find(p => p.videoTrackPublications.has(id));
    const publication = participant?.videoTrackPublications.get(id);
    if (!room || !participant || !publication) return;
    const key = `${participant.identity}:${publication.source}`;
    if (receive) this.blockedVideo.delete(key); else this.blockedVideo.add(key);
    this.update({ receivingError: null }); this.applyReceiving(room); this.syncMedia(room);
  }
  private wantsVideo(source: Track.Source, identity: string) {
    return !this.blockedVideo.has(`${identity}:${source}`) && this.value.effective !== 'none' && (this.value.effective === 'all' || source === Track.Source.ScreenShare);
  }
  private wantsScreenAudio(participant: Participant) {
    const screen = participant.getTrackPublication(Track.Source.ScreenShare);
    return this.value.viewingVideo && !!screen && !screen.isMuted && this.wantsVideo(Track.Source.ScreenShare, participant.identity);
  }
  private applyReceiving(room: Room, retry = false) {
    if (this.room !== room) return;
    this.applyPlayback();
    for (const participant of room.remoteParticipants.values()) for (const publication of participant.trackPublications.values()) {
      const wanted = publication.source === Track.Source.ScreenShareAudio ? this.wantsScreenAudio(participant)
        : publication.kind !== Track.Kind.Video || this.wantsVideo(publication.source, participant.identity);
      if (publication.isDesired !== wanted || (retry && wanted && !publication.isSubscribed)) publication.setSubscribed(wanted);
    }
  }
  private async sampleConnection(room: Room) {
    if (this.room !== room) return;
    if (this.statsPending === room || room.state !== 'connected') {
      if (room.state !== 'connected' || Date.now() - (this.value.connection.sampledAt ?? this.statsStarted) > 6000)
        this.update({ connection: { ...this.value.connection, status: 'unavailable', sendBps: null, receiveBps: null, rttMs: null, jitterMs: null, lossPercent: null, videos: [] } });
      return;
    }
    this.statsPending = room;
    try {
      const tracks = [room.localParticipant, ...room.remoteParticipants.values()].flatMap(p => [...p.trackPublications.values()].flatMap(publication => publication.track ? [publication.track] : []));
      const reports = await Promise.all(tracks.map(track => track.getRTCStatsReport()));
      if (this.room !== room || room.state !== 'connected') return;
      if (tracks.length && reports.every(report => !report)) throw new Error('Media counters unsupported');
      const connection = this.counter.sample(reports.filter((report): report is RTCStatsReport => !!report));
      this.adaptation.sample(connection, this.value.limits.adaptive, tracks.length === 0);
      const policy = this.adaptation.resolve(this.value.receiving, this.value.limits, connection);
      const changed = policy.effective !== this.value.effective;
      this.update({ connection, ...policy });
      if (changed) { this.applyReceiving(room); this.syncMedia(room); }
    } catch {
      if (this.room === room) this.update({ connection: { ...this.value.connection, status: 'unavailable', sendBps: null, receiveBps: null, rttMs: null, jitterMs: null, lossPercent: null, videos: [] } });
    } finally { if (this.statsPending === room) this.statsPending = undefined; }
  }
  connectionReport() {
    return { version: 4, limits: this.value.limits, effective: this.value.effective, scope: 'This browser voice connection; RTP payload only', quality: { ...this.value.quality }, receiving: this.value.receiving, screenContent: this.value.screenContent, enhancedNoise: this.value.noiseEngine !== 'browser',
      connection: { ...this.value.connection }, excludes: ['HTTP/signaling', 'transport overhead', 'other applications', 'host CPU/RAM/disk'],
      reset: 'Counters reset on a new voice connection. Export contains no names, room IDs, tokens, addresses or raw WebRTC reports.' };
  }
  private syncMedia(room: Room) {
    if (this.room !== room) return;
    const videos: VoiceVideo[] = [];
    for (const participant of [room.localParticipant, ...room.remoteParticipants.values()]) {
      for (const publication of participant.videoTrackPublications.values()) {
        const track = publication.videoTrack;
        const local = participant === room.localParticipant;
        if ((local && (!track || track.mediaStreamTrack.readyState === 'ended')) || publication.isMuted || ![Track.Source.Camera, Track.Source.ScreenShare].includes(publication.source)) continue;
        const audio = participant.getTrackPublication(Track.Source.ScreenShareAudio);
        const hasAudio = !!audio && (!local || audio.audioTrack?.mediaStreamTrack.readyState === 'live');
        videos.push({ id: publication.trackSid, identity: participant.identity, local: participant === room.localParticipant,
          source: publication.source === Track.Source.Camera ? 'camera' : 'screen', track, receiving: local || this.wantsVideo(publication.source, participant.identity),
          audio: publication.source !== Track.Source.ScreenShare || !hasAudio ? 'none' : audio.isMuted ? 'paused' : 'shared',
          audioMuted: this.mutedScreenShares.has(publication.trackSid) });
      }
    }
    const sharing = videos.some(video => video.local && video.source === 'screen');
    const clearAudioNotice = !sharing && this.value.sharing && this.value.mediaError === 'This source or browser did not provide screen audio. Your screen is still shared.';
    if (videos.length === 0) this.viewVideo(false);
    this.update({ videos, camera: videos.some(video => video.local && video.source === 'camera'), sharing, ...(clearAudioNotice ? { mediaError: null } : {}) });
  }

  // Stop physical tracks synchronously; pending picker results are rejected by the epoch guard.
  private stopMedia(room: Room | undefined) {
    this.mediaEpoch++;
    this.viewVideo(false);
    for (const track of this.capture) track.stop();
    this.capture.clear();
    if (room) for (const publication of room.localParticipant.trackPublications.values()) {
      if (![Track.Source.Camera, Track.Source.ScreenShare, Track.Source.ScreenShareAudio].includes(publication.source) || !publication.track) continue;
      publication.track.stop(); void room.localParticipant.unpublishTrack(publication.track).catch(() => {});
    }
    this.update({ camera: false, sharing: false, changingMedia: false, videos: [], mediaError: null, changingQuality: null, changingScreenContent: false, screenContentError: null });
  }

  cameraDevice(id: string) { if (!this.value.camera && !this.value.changingMedia) this.update({ cameraDevice: id }); }
  clearMediaError() { this.update({ mediaError: null }); }

  async media(source: 'camera' | 'screen', enabled: boolean, screenAudio = false, systemAudio = false) {
    const room = this.room;
    if (!room || room.state !== 'connected' || this.value.changingMedia || (enabled && this.value.changingScreenContent)) return;
    if (enabled && !(source === 'camera' ? this.value.canUseCamera : this.value.canShareScreen)) return;
    const epoch = this.mediaEpoch;
    this.update({ changingMedia: true, mediaError: null });
    const tracks: LocalTrack[] = [];
    let captureEnded = false;
    const current = () => this.room === room && epoch === this.mediaEpoch && room.state === 'connected' && !captureEnded;
    try {
      if (!enabled) {
        const outgoing = [...room.localParticipant.trackPublications.values()].flatMap(publication => publication.track &&
          (source === 'camera' ? publication.source === Track.Source.Camera : [Track.Source.ScreenShare, Track.Source.ScreenShareAudio].includes(publication.source)) ? [publication.track] : []);
        // End all captured sources before awaiting any signaling/negotiation.
        for (const track of outgoing) { track.stop(); this.capture.delete(track); }
        for (const track of outgoing) await room.localParticipant.unpublishTrack(track);
      } else {
        // Capture starts before the first await, preserving getDisplayMedia's user gesture.
        tracks.push(...await (source === 'screen' ? captureScreen(screenAudio, systemAudio, screenProfiles[this.value.quality.screen], screenIntent(this.value.screenContent, this.value.quality.screen).hint)
          : navigator.mediaDevices.getUserMedia({ audio: false, video: { ...videoConstraints('camera', this.value.quality),
            ...(this.value.cameraDevice === 'default' ? {} : { deviceId: { exact: this.value.cameraDevice } }) } }).then(stream => stream.getVideoTracks().map(track => {
              // User-provided tracks prevent SDK reconnect/background recovery from acquiring a camera silently.
              const local = new LocalVideoTrack(track, undefined, true); local.source = Track.Source.Camera; return local;
            }))));
        if (!current()) { for (const track of tracks) track.stop(); return; }
        for (const track of tracks) this.capture.add(track);
        for (const track of tracks) {
          track.mediaStreamTrack.addEventListener('ended', () => {
            // The browser may end video without ending its paired audio track.
            // Stop both synchronously, including not-yet-published capture results.
            const ended = track.source === Track.Source.ScreenShare ? tracks : [track];
            if (track.source === Track.Source.ScreenShare) captureEnded = true;
            for (const acquired of ended) {
              acquired.stop(); this.capture.delete(acquired);
              if (this.room === room) void room.localParticipant.unpublishTrack(acquired).then(() => this.syncMedia(room)).catch(() => {});
            }
            this.syncMedia(room);
          }, { once: true });
          if (track.source === Track.Source.ScreenShare) {
            // Picker hints are not capture ceilings. Apply the selected limits after
            // capture, with ended handlers already protecting paired screen audio.
            const limits = videoConstraints('screen', this.value.quality);
            await track.mediaStreamTrack.applyConstraints({ ...track.mediaStreamTrack.getConstraints(), ...limits });
            if (!current()) { for (const acquired of tracks) acquired.stop(); return; }
            const applied = track.mediaStreamTrack.getSettings();
            for (const key of ['width', 'height', 'frameRate'] as const) {
              const maximum = (limits[key] as ConstrainDoubleRange).max;
              if (maximum !== undefined && applied[key] !== undefined && applied[key]! > maximum + .5) throw new Error('Unconfirmed initial capture ceiling');
            }
          }
          if (track.source === Track.Source.ScreenShareAudio) {
            track.mediaStreamTrack.contentHint = 'music';
            if (this.value.deafened) await (track as LocalAudioTrack).mute();
          }
          if (!current()) { for (const acquired of tracks) acquired.stop(); return; }
          await room.localParticipant.publishTrack(track, { source: track.source,
            ...(track.source === Track.Source.ScreenShareAudio ? screenAudioPublishOptions : qualityPublishOptions(source, this.value.quality, this.value.screenContent)) });
          if (track.source === Track.Source.ScreenShare && track instanceof LocalVideoTrack) await this.confirmScreenPriority(room, track, this.value.quality.screen);
          if (!current()) { for (const acquired of tracks) { acquired.stop(); this.capture.delete(acquired); } await room.localParticipant.unpublishTrack(track); return; }
        }
        if (screenAudio && source === 'screen' && !tracks.some(track => track.source === Track.Source.ScreenShareAudio)) {
          this.update({ mediaError: 'This source or browser did not provide screen audio. Your screen is still shared.' });
        }
      }
      if (current()) { this.syncMedia(room); await this.devices(); }
    } catch (error) {
      for (const track of tracks) { track.stop(); this.capture.delete(track); void room.localParticipant.unpublishTrack(track).catch(() => {}); }
      if (current()) {
        this.syncMedia(room);
        if (!(source === 'screen' && error instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(error.name))) {
          this.update({ mediaError: source === 'screen' ? 'Screen sharing could not start. Choose a source and try again.' : 'Camera unavailable. Allow camera access and check the selected device, then try again.' });
        }
      }
    } finally { if (this.room === room && epoch === this.mediaEpoch) this.update({ changingMedia: false }); }
  }
}
