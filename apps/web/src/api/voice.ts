import type { components } from './schema';
import { callApi, mutateApi, readJson } from './http';

export type VoiceState = components['schemas']['VoiceStateDto'];
export type VoiceJoin = components['schemas']['VoiceJoinDto'];
export const voiceHref = (id: string, channel = id) => `/communities/${id}/voice${channel === id ? '' : `/${channel}`}`;
const root = (id: string, channel = id) => `/api/v1/communities/${id}/voice${channel === id ? '' : `/channels/${channel}`}`;
export const getVoice = async (id: string, signal?: AbortSignal, leaseId?: string, channel = id) => readJson<VoiceState>(await callApi(root(id, channel) + (leaseId ? `?leaseId=${encodeURIComponent(leaseId)}` : ''), signal ? { signal } : {}));
export const joinVoice = (id: string, clientRequestId: string, channel = id) => mutateApi<VoiceJoin>(`${root(id, channel)}/join`, 'POST', { clientRequestId });
export const endVoice = (id: string, leaseId: string, channel = id) => mutateApi<VoiceState>(`${root(id, channel)}/leave`, 'POST', { leaseId });
export const playSound = (id: string, leaseId: string, sound: string, channel = id) => mutateApi<boolean>(root(id, channel) + '/soundboard', 'POST', { leaseId, sound });
export const heartbeatVoice = (id: string, leaseId: string, channel = id) => mutateApi<boolean>(`${root(id, channel)}/heartbeat`, 'POST', { leaseId });
export const disconnectVoice = (id: string, leaseId: string, channel = id) => mutateApi<boolean>(`${root(id, channel)}/disconnect`, 'POST', { leaseId });

export const guestHref = (id: string, channel: string) => `/voice-guest/${id}/${channel}`;
export const roomControls = (id: string, channel: string) => {
  const path = root(id, channel);
  return {
    capacity: (capacity: number) => mutateApi<boolean>(path + '/capacity', 'POST', { capacity }),
    guests: async () => readJson<components['schemas']['VoicePassInfo'][]>(await callApi(path + '/guests')),
    invite: () => mutateApi<{ code: string }>(path + '/guests/invite', 'POST'),
    redeem: (code: string) => mutateApi<boolean>(path + '/guests/redeem', 'POST', { code }),
    revoke: (pass: string) => mutateApi<boolean>(path + '/guests/' + pass, 'DELETE'),
    move: (leaseId: string, destination: string) => mutateApi<boolean>(path + '/move', 'POST', { leaseId, destination }),
  };
};

export const boardPath = (community: string, channel: string) => root(community, channel) + '/soundboard';
