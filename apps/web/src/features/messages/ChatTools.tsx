import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, Clock, X } from 'lucide-react';
import { callApi, mutateApi, readJson } from '../../api/http';
import type { components } from '../../api/schema';
import { useI18n } from '../../i18n/LocaleContext';
import './chat-tools.css';

type Target = { scope: { container: string; user: string }; community?: string };
type Result = components['schemas']['PollResult'];
type Item = components['schemas']['ScheduledItem'];
type Mode = 'poll' | 'schedule';
function path({ scope, community }: Target) {
  return '/api/v1/chat-tools/' + (community ? 'channels/' + community : 'groups') + '/' + scope.container;
}

export function PollCard(props: Target & { id: string; version: string; canVote: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const url = path(props) + '/polls/' + props.id;
  const key = ['poll', props.scope.user, url];
  const query = useQuery({ queryKey: [...key, props.version], queryFn: async ({ signal }) =>
    readJson<Result>(await callApi(url, { signal })), gcTime: 0 });
  const action = useMutation({
    mutationFn: (choice: number | 'close') => choice === 'close'
      ? mutateApi<Result>(url + '/close', 'POST')
      : mutateApi<Result>(url + '/vote', 'PUT', { choice }),
    onSettled: () => client.invalidateQueries({ queryKey: key })
  });
  const data = query.data;
  if (query.isError) return <button type="button" className="secondary-button" onClick={() => void query.refetch()}>{t('Retry loading poll')}</button>;
  if (!data) return <small>{t('Loading poll\u2026')}</small>;
  const counts = data.counts.map(Number);
  const total = counts.reduce((a, b) => a + b, 0);
  return <section className="chat-poll" aria-label={t('Poll')}>
    <small>{t(data.voters ? 'Public votes' : 'Anonymous votes')} · {t(data.closed ? 'Voting has ended.' : 'Choose one option')}</small>
    {data.choices.map((choice, index) => {
      const mine = data.mine != null && Number(data.mine) === index;
      const count = counts[index] ?? 0;
      return <div key={index}>
        <button type="button" aria-pressed={mine} disabled={data.closed || !props.canVote || action.isPending}
          onClick={() => action.mutate(index)}>
          <span aria-hidden="true" style={{ width: (total ? 100 * count / total : 0) + '%' }} />
          <span>{mine && '\u2713 '}{choice}</span><strong>{count}</strong>
        </button>
        {!!data.voters?.[index]?.length && <small>{data.voters[index].join(', ')}</small>}
      </div>;
    })}
    {data.canClose && !data.closed && <button className="secondary-button" type="button" disabled={action.isPending}
      onClick={() => action.mutate('close')}>{t('End poll')}</button>}
    {action.error && <p role="alert">{t(action.error.message)}</p>}
  </section>;
}

type ToolsProps = Target & { draft: string; clear: (value: string) => void; refresh: () => void; disabled: boolean };
export function ChatTools(props: ToolsProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode | null>(null);
  return <div className="chat-tool-buttons">
    <button className="secondary-button" type="button" disabled={props.disabled} onClick={() => setMode('poll')}><ChartColumn size={18}/>{t('Create poll')}</button>
    <button className="secondary-button" type="button" disabled={props.disabled} onClick={() => setMode('schedule')}><Clock size={18}/>{t('Schedule message')}</button>
    {mode && createPortal(<ToolDialog {...props} mode={mode} close={() => setMode(null)} />, document.body)}
  </div>;
}

function ToolDialog(props: ToolsProps & { mode: Mode; close: () => void }) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const poll = props.mode === 'poll';
  const [content, setContent] = useState(poll ? '' : props.draft);
  const [due, setDue] = useState('');
  const [choices, setChoices] = useState(['', '']);
  const [publicVotes, setPublic] = useState(false);
  const receipt = useRef({ hash: '', id: '' });
  const url = path(props) + (poll ? '/polls' : '/scheduled');
  const list = useQuery({ queryKey: ['scheduled', props.scope.user, url], enabled: !poll,
    queryFn: async ({ signal }) => readJson<Item[]>(await callApi(url, { signal })), refetchInterval: 5000, gcTime: 0 });
  const cancel = useMutation({ mutationFn: (id: string) => mutateApi<boolean>(url + '/' + id, 'DELETE'),
    onSettled: () => list.refetch() });
  const create = useMutation({
    mutationFn: async () => {
      const body = poll ? { question: content, choices, publicVotes } : { content, dueAt: new Date(due).toISOString() };
      const hash = JSON.stringify(body);
      if (receipt.current.hash !== hash) receipt.current = { hash, id: crypto.randomUUID() };
      await mutateApi(url, 'POST', { ...body, clientRequestId: receipt.current.id });
    },
    onSuccess: () => {
      if (poll) { props.refresh(); props.close(); }
      else { props.clear(content); setContent(''); setDue(''); void list.refetch(); }
    }
  });
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || !dialog.current?.open) return;
      event.stopPropagation();
      event.preventDefault();
      if (!create.isPending) dialog.current.close();
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [create.isPending]);
  const title = t(poll ? 'Create poll' : 'Schedule message');
  const normalized = choices.map(x => x.trim().toLowerCase());
  const invalid = poll ? normalized.includes('') || new Set(normalized).size !== normalized.length : !due;
  const error = create.error ?? cancel.error;
  return <dialog className="chat-tool-dialog" ref={dialog} aria-label={title} onClose={props.close}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { if (create.isPending) event.preventDefault(); }}>
    <header><h2>{title}</h2><button className="icon-button" type="button" aria-label={t('Close')} disabled={create.isPending} onClick={props.close}><X size={20}/></button></header>
    <form onSubmit={event => {
      event.stopPropagation(); event.preventDefault();
      if (!invalid && content.trim() && !create.isPending) create.mutate();
    }}>
      <fieldset disabled={create.isPending}>
        <label>{t(poll ? 'Question' : 'Message')}<textarea required rows={poll ? 2 : 4} maxLength={poll ? 240 : 4000} value={content}
          onChange={event => setContent(event.target.value)} /></label>
        {poll ? <>
          {choices.map((value, i) => <div className="chat-choice" key={i}>
            <label>{t('Option')} {i + 1}<input required maxLength={100} value={value}
              onChange={event => setChoices(choices.map((x, j) => i === j ? event.target.value : x))} /></label>
            {choices.length > 2 && <button type="button" className="icon-button" aria-label={t('Remove option') + ' ' + (i + 1)}
              onClick={() => setChoices(choices.filter((_, j) => i !== j))}><X size={18}/></button>}
          </div>)}
          {new Set(normalized.filter(Boolean)).size < normalized.filter(Boolean).length && <small>{t('Options must be different.')}</small>}
          {choices.length < 10 && <button type="button" className="secondary-button" onClick={() => setChoices([...choices, ''])}>{t('Add option')}</button>}
          <label className="chat-public"><input type="checkbox" checked={publicVotes} onChange={event => setPublic(event.target.checked)} />{t('Show who voted for each option')}</label>
          <small>{t(publicVotes ? 'Public votes' : 'Anonymous votes')}</small>
        </> : <>
          <label>{t('Send at (local time)')}<input type="datetime-local" step="1" required value={due} onChange={event => setDue(event.target.value)} /></label>
          <small>{t('Text only. Choose a future time within 30 days.')}</small>
        </>}
        <button className="primary-button" disabled={invalid || !content.trim()}>{t(poll ? 'Publish poll' : 'Schedule')}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{t(error.message)}</p>}
    {!poll && <section>
      <h3>{t('Your scheduled messages')}</h3>
      {list.isError ? <button className="secondary-button" type="button" onClick={() => void list.refetch()}>{t('Try again')}</button>
        : !list.data ? <small>{t('Loading\u2026')}</small> : !list.data.length && <small>{t('No scheduled messages here.')}</small>}
      {list.data?.map(item => <article key={item.id}>
        <time>{new Date(item.dueAt).toLocaleString(locale)}</time>
        {item.status === 'Failed' && <strong>{t('Delivery failed')}</strong>}
        <p>{item.content}</p>
        <button type="button" className="secondary-button" disabled={cancel.isPending} onClick={() => cancel.mutate(item.id)}>
          {t(item.status === 'Failed' ? 'Dismiss' : 'Cancel scheduled message')}</button>
      </article>)}
    </section>}
  </dialog>;
}
