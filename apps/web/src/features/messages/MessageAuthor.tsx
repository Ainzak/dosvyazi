import { Link } from 'react-router';
import { useI18n } from '../../i18n/LocaleContext';
import type { Message } from '../../api/messages';

export function MessageAuthor({ message, grouped = false }: { message: Message; grouped?: boolean }) {
  const { t } = useI18n();
  if (message.authorKind === 'bot') return <details className="bot-message-author">
    <summary tabIndex={grouped ? -1 : undefined}><strong>{message.authorName}</strong> <small>{t('Bot')}</small></summary>
    <p>{t('Posted by a community integration.')}</p>
  </details>;
  return <Link to={`/profiles/${message.authorId}`} tabIndex={grouped ? -1 : undefined}><strong>{message.authorName}</strong></Link>;
}
