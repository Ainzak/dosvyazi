import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Users, X } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import { profile } from '../../api/completeness';
import { changeGroup, createGroup, directKeys, type Conversation } from '../../api/direct';
import { targetId } from './targetId';
import './groupDialog.css';

type Person = { id: string; name: string };
type Props = { user: string; contacts: Conversation[]; conversation?: Conversation };

export function GroupDialog(props: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const group = props.conversation?.group;
  return <>
    <button className="secondary-button group-trigger" onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      <Users size={16} aria-hidden />{group ? t('Members ({value})', { value: group.members.length }) : t('New group')}
    </button>
    <dialog className="dm-group" aria-labelledby={group ? 'group-members' : 'group-new'} ref={dialog} onClose={() => setOpen(false)}>
      {open && <GroupForm {...props} close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

function GroupForm({ user, contacts, conversation, close }: Props & { close: () => void }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const group = conversation?.group;
  const owner = group?.ownerId === user;
  const [name, setName] = useState('');
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState<Person[]>([]);
  const [removing, setRemoving] = useState<Person>();
  const command = useRef({ hash: '', id: crypto.randomUUID() });
  const excluded = new Set([user, ...group?.members.map(m => m.id) ?? [], ...selected.map(m => m.id)]);
  const recent = contacts.filter(c => !c.group && !c.contactUnavailable && !excluded.has(c.otherUserId));
  const pick = (person: Person) => { setSelected(items => [...items, person]); setInput(''); };
  const lookup = useMutation({
    mutationFn: async () => {
      const id = targetId(input).toLowerCase();
      if (excluded.has(id)) throw new Error('Already in this group.');
      const result = await profile(id, new AbortController().signal);
      return { id: result.id, name: result.displayName };
    },
    onSuccess: pick,
  });
  const save = useMutation({
    mutationFn: async () => {
      const ids = selected.map(p => p.id);
      const hash = JSON.stringify([name, ids, removing?.id]);
      if (hash !== command.current.hash) command.current = { hash, id: crypto.randomUUID() };
      if (!conversation) return (await createGroup(name.trim(), ids, command.current.id)).id;
      await changeGroup(conversation.id, removing?.id ?? ids[0]!, !!removing, command.current.id);
      return removing?.id === user ? '' : conversation.id;
    },
    onSuccess: id => {
      close();
      if (!id && conversation) cache.removeQueries({ queryKey: [...directKeys(user), conversation.id] });
      void cache.invalidateQueries({ queryKey: directKeys(user) });
      if (!conversation || !id) void navigate(id ? '/messages/' + id : '/messages', { replace: !id });
    },
  });
  const pending = lookup.isPending || save.isPending;
  return <section>
    <header><h2 id={group ? 'group-members' : 'group-new'}>{conversation?.otherName ?? t('New group')}</h2>
      <button className="icon-button" aria-label={t('Close')} onClick={close}><X size={18} /></button></header>
    {removing ? <>
      <p>{removing.id === user ? t('Leave this group and lose access to its history?') : t('Remove {value} from this group?', { value: removing.name })}</p>
      {removing.id === user && owner && group && group.members.length > 1 && <p>{t('New owner: {value}', { value: group.members.find(m => m.id !== user)!.name })}</p>}
      <button className="secondary-button" disabled={pending} onClick={() => { setRemoving(undefined); save.reset(); }}>{t('Cancel')}</button>
      <button className="primary-button" disabled={pending} onClick={() => save.mutate()}>{t(removing.id === user ? 'Leave group' : 'Remove')}</button>
    </> : <>
      {group ? <ul>{group.members.map(m => <li key={m.id}>
        <Link to={'/profiles/' + m.id}>{m.name}</Link>
        {m.id === group.ownerId && <small>{t('Owner')}</small>}
        {(owner || m.id === user) && <button className="secondary-button" disabled={pending} onClick={() => setRemoving(m)}>{t(m.id === user ? 'Leave group' : 'Remove')}</button>}
      </li>)}</ul> : <label>{t('Group name')}<input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={80} /></label>}
      <p>{t('Anyone added joins immediately and can read all earlier messages and files.')}</p>
      {(!group || owner && group.members.length < 16) && <>
        {!group && <small>{t('Select 2–15 people')}</small>}
        <ul>{selected.map(p => <li key={p.id}><span>{p.name}</span><button className="secondary-button" disabled={pending}
          onClick={() => setSelected(selected.filter(item => item.id !== p.id))}>{t('Deselect')}</button></li>)}</ul>
        {selected.length < (group ? 1 : 15) && <>
          <form onSubmit={e => { e.preventDefault(); lookup.mutate(); }}>
            <label>{t('Profile link or user ID')}<input required maxLength={500} disabled={pending} value={input} onChange={e => { setInput(e.target.value); lookup.reset(); }} /></label>
            <button className="secondary-button" disabled={pending || !input.trim()}>{t('Select')}</button>
          </form>
          {lookup.isError && <p role="alert">{t(lookup.error.message)}</p>}
          {recent.length > 0 && <div className="group-recent">{recent.map(c => <button key={c.id} disabled={pending} className="secondary-button"
            onClick={() => pick({ id: c.otherUserId, name: c.otherName })}>{c.otherName}</button>)}</div>}
        </>}
        <button className="primary-button" disabled={pending || (group ? !selected.length : !name.trim() || selected.length < 2)}
          onClick={() => save.mutate()}>{t(group ? 'Add to group' : 'Create group')}</button>
      </>}
    </>}
    {save.isError && <p role="alert">{t(save.error.message)}</p>}
  </section>;
}
