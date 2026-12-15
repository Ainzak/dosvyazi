import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useI18n } from '../../i18n/LocaleContext';
import { mutateApi } from '../../api/http';
import type { Gathering } from '../../api/gatherings';
import { voiceHref } from '../../api/voice';

export function GatheringRoom({ g, user, now, saved }: { g: Gathering; user: string; now: number; saved: (g: Gathering) => Promise<void> }) {
  const { t } = useI18n();
  const action = useMutation({
    mutationFn: (action: string) => mutateApi<Gathering>(`/api/v1/communities/${g.communityId}/gatherings/${g.id}/room`, 'POST',
      { action, expectedVersion: g.version, clientRequestId: crypto.randomUUID(), checkId: g.readyCheckId }),
    onSuccess: saved,
  });
  const seated = g.invites.filter(i => i.place === 'Confirmed' && i.currentMember);
  const mine = seated.find(i => i.userId === user);
  const eligible = mine || g.organizerId === user;
  if (g.status !== 'Scheduled' || (!g.canManage && !eligible)) return null;
  const open = now >= Date.parse(g.startAt) - 600000;
  return <section className="gathering-surface" aria-label={t('Ready check')}>
    <h3>{t('Ready check')}</h3>
    {g.readyCheckId && <div aria-live="polite">
      <strong>{t('Ready participants')} · {seated.filter(i => i.ready).length}/{seated.length}</strong>
      <ul>{seated.map(i => <li key={i.userId}>{i.name} · {t(i.ready ? 'Ready' : 'Waiting for confirmation')}</li>)}</ul>
    </div>}
    {!g.readyCheckId && !g.canManage && <p>{t('The organizer has not started a ready check yet.')}</p>}
    <div className="gathering-actions">
      {g.canManage && <button className="secondary-button" disabled={action.isPending || !seated.length} onClick={() => action.mutate('check')}>{t(g.readyCheckId ? 'Restart ready check' : 'Start ready check')}</button>}
      {mine && g.readyCheckId && !mine.ready && <button className="primary-button" disabled={action.isPending} onClick={() => action.mutate('ready')}>{t('I am ready')}</button>}
    </div>
    {(g.canEnableVoice || (g.voiceEnabled && eligible)) && <>
      <p className="field-hint">{t('The room opens 10 minutes before the gathering for the organizer and confirmed participants. It closes 5 minutes after completion or cancellation.')}</p>
      {g.canEnableVoice && <button className="secondary-button" disabled={action.isPending} onClick={() => action.mutate('enable')}>{t('Enable gathering voice room')}</button>}
      {g.voiceEnabled && (open ? <Link className="secondary-button" to={voiceHref(g.communityId, g.id)}>{t('Open gathering voice room')}</Link> : <strong>{t('Voice room scheduled')}</strong>)}
    </>}
    {action.error && <p role="alert">{t(action.error.message)}</p>}
  </section>;
}
