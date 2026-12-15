import './botCards.css';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { components } from '../../api/schema';
import { callApi, mutateApi, readJson } from '../../api/http';
import { communityKeys } from '../../api/communities';
import { useI18n } from '../../i18n/LocaleContext';

type Command = components['schemas']['AvailableBotCommand'];
type Invocation = components['schemas']['BotInvocation'];

export function BotCommands({ user, community, channel, draft, clear, focusComposer, source }: {
  user: string; community: string; channel: string; draft: string; source?: components['schemas']['MessageDto']; clear: () => void; focusComposer: () => void;
}) {
  const { t } = useI18n();
  const [selected, select] = useState<Command | null>(null);
  const [invocation, setInvocation] = useState<Invocation | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const formRef = useRef<HTMLFormElement>(null);
  const commandTitle = useId();
  useEffect(() => {
    if (selected) formRef.current?.querySelector<HTMLElement>('input, select, button[type=submit]')?.focus();
  }, [selected]);
  const prefix = /^\/([\p{L}\p{N}_-]*)$/u.exec(draft)?.[1];
  const key = [...communityKeys(user, community), 'channel', channel, 'bot-commands'];
  const path = `/api/v1/communities/${community}/channels/${channel}/bot-commands`;
  const available = useQuery({ queryKey: key, queryFn: ({ signal }) => callApi(path, { signal }).then(readJson<Command[]>),
    enabled: (prefix !== undefined || !!source?.card?.actions.length) && !selected, staleTime: source ? 30_000 : 0, retry: false });
  const choices = source?.card?.actions.find(action => action.command === selected?.definition.name)?.choices;
  const send = useMutation({
    mutationFn: (body: components['schemas']['BotInvocationRequest']) => mutateApi<Invocation>(path, 'POST', body),
    onSuccess: data => { setInvocation(data); select(null); clear(); focusComposer(); },
  });
  const status = useQuery({
    queryKey: [...key, 'invocation', invocation?.id],
    queryFn: ({ signal }) => callApi(`${path}/${invocation!.id}`, { signal }).then(readJson<Invocation>),
    enabled: invocation?.status === 'pending',
    refetchInterval: query => query.state.data && query.state.data.status !== 'pending' ? false : 1500,
    retry: false,
  });
  const latest = status.data ?? invocation;
  const matches = prefix === undefined ? [] : (available.isError ? [] : available.data ?? [])
    .filter(command => command.definition.name.startsWith(prefix.toLowerCase())).slice(0, 20);

  function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const args: Record<string, string | boolean | number> = {};
    for (const parameter of selected.definition.arguments) {
      const value = form.get(parameter.name);
      if (typeof value !== 'string' || value === '') continue;
      args[parameter.name] = parameter.type === 'boolean' ? value === 'true' : parameter.type === 'number' ? Number(value) : value;
    }
    send.mutate({ botId: selected.botId, command: selected.definition.name, requestId, arguments: args, ...(source ? { sourceMessageId: source.id, sourceVersion: source.version } : {}) });
  }

  function cancel() {
    select(null);
    focusComposer();
  }

  return <>
    {source?.card && <section className="bot-message-card">
      <strong>{source.card.title}</strong>
      {source.card.description && <p>{source.card.description}</p>}
      <div>{source.card.actions.map(action => {
        const match = available.data?.find(item => item.botId === source.authorId && item.definition.name === action.command);
        return <button type="button" className="secondary-button" key={action.command} disabled={!match || !!selected || send.isPending}
          onClick={() => { if (match) { send.reset(); setRequestId(crypto.randomUUID()); select(match); } }}>{action.label}</button>;
      })}</div>
    </section>}
    {latest && <section className="draft-references" aria-label={t('Bot command response')}>
      <p role="status">/{latest.command} · {t(status.isError ? 'Bot response is unavailable.' :
        latest.status === 'pending' ? 'Waiting for the bot…' : latest.status === 'expired' ? 'The bot did not answer in time.' :
          latest.messageId ? 'The bot replied in this channel.' : 'Only you can see this reply.')}</p>
      {!status.isError && latest.response && <p>{latest.response}</p>}
      <button className="secondary-button" type="button" onClick={() => setInvocation(null)}>{t('Dismiss bot response')}</button>
    </section>}
    {prefix !== undefined && !selected && matches.length > 0 && <ul className="management-list" aria-label={t('Bot commands')}>
      {matches.map(command => <li key={`${command.botId}/${command.definition.name}`}>
        <button className="secondary-button" type="button" onClick={() => { send.reset(); setRequestId(crypto.randomUUID()); select(command); }}>
          /{command.definition.name} · {command.botName}
        </button><span>{command.definition.description}</span>
      </li>)}
    </ul>}
    {selected && <form ref={formRef} className="bot-command-form" aria-labelledby={commandTitle} onSubmit={run}
      onChange={() => setRequestId(crypto.randomUUID())} onKeyDown={event => {
        if (event.key === 'Escape' && !send.isPending) { event.preventDefault(); cancel(); }
      }}>
      <header>
        <strong id={commandTitle}>/{selected.definition.name} · {selected.botName}</strong>
        <p>{selected.definition.description}</p>
      </header>
      {selected.definition.arguments.length > 0 && <div className="bot-command-fields">
        {selected.definition.arguments.map(parameter => <label key={parameter.name}><span>{parameter.name}</span>
          {choices && Object.hasOwn(choices, parameter.name) ? <select required={parameter.required} name={parameter.name} defaultValue="" disabled={send.isPending}>
            <option value="">—</option>{choices[parameter.name]!.map(value => <option key={value} value={value}>{value}</option>)}
          </select> : parameter.type === 'boolean' ? <select name={parameter.name} required={parameter.required} defaultValue="" disabled={send.isPending}>
            <option value="">—</option><option value="true">{t('Yes')}</option><option value="false">{t('No')}</option></select> :
            <input name={parameter.name} type={parameter.type === 'number' ? 'number' : 'text'} step={parameter.type === 'number' ? 'any' : undefined}
              maxLength={parameter.type === 'string' ? 1000 : undefined} required={parameter.required} disabled={send.isPending} />}
        </label>)}
      </div>}
      {send.error && <p className="form-error" role="alert">{t(send.error.message)}</p>}
      <div className="bot-command-actions">
        <button className="primary-button" type="submit" disabled={send.isPending}>{t('Run bot command')}</button>
        <button className="secondary-button" type="button" disabled={send.isPending} onClick={cancel}>{t('Cancel')}</button>
      </div>
    </form>}
  </>;
}
