import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { missedCalls } from '../../api/directCalls';
import { useI18n } from '../../i18n/LocaleContext';

export function MissedCalls({ user }: { user: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: ['private', user, 'missed-calls'], queryFn: ({ signal }) => missedCalls(signal),
    enabled: open, refetchInterval: open ? 15000 : false, retry: false });
  return <details className="direct-missed" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('Missed calls')}</summary>
    {history.isLoading && <p role="status">{t('Loading…')}</p>}
    {history.isError && <p role="alert">{t(history.error.message)} <button className="secondary-button" onClick={() => void history.refetch()}>{t('Try again')}</button></p>}
    {history.data?.length === 0 && <p className="field-hint">{t('No missed calls.')}</p>}
    <nav aria-label={t('Missed calls')}>{history.data?.map(item => <Link key={item.id} to={'/messages/' + item.conversationId}>
      <span>{item.callerName}</span><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}</time>
    </Link>)}</nav>
  </details>;
}
