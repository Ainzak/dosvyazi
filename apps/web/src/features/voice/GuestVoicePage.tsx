import { useMutation } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { AccountGate } from '../communities/CommunitiesPage';
import { useI18n } from '../../i18n/LocaleContext';
import { guestHref, roomControls } from '../../api/voice';
import { VoicePanel } from './VoicePanel';

export function GuestVoicePage() {
  const { id = '', channel = '' } = useParams();
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();
  const redeem = useMutation({
    mutationFn: () => roomControls(id, channel).redeem(hash.slice(1)),
    onSuccess: () => navigate(guestHref(id, channel), { replace: true }),
  });
  if (![id, channel].every(value => /^[a-f0-9-]{36}$/i.test(value))) return <p role="alert">{t('Community voice is unavailable.')}</p>;
  return <AccountGate returnTo={pathname + hash}>{user => <div className="voice-room-page">
    {hash ? <section className="voice-panel">
      <h1>{t('Guest invitation')}</h1>
      <p>{t('Accept to access this voice channel only. Your microphone stays off until you join.')}</p>
      <button className="primary-button" disabled={redeem.isPending} onClick={() => redeem.mutate()}>{t('Accept invitation')}</button>
      {redeem.isError && <p role="alert">{t(redeem.error.message)} {redeem.error.message === 'You already have access to this voice channel.' && <Link to={guestHref(id, channel)}>{t('Open voice channel')}</Link>}</p>}
    </section> : <VoicePanel key={user.id + channel} community={id} channel={channel} user={user.id} name={t('Guest access')} focused guestPage />}
  </div>}</AccountGate>;
}
