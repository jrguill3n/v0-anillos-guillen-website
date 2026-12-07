create table public.whatsapp_catalog_drafts (
  sender text primary key,
  token uuid not null,
  state jsonb not null,
  expires_at timestamptz not null
);

create table public.whatsapp_catalog_changes (
  token uuid primary key,
  sender text not null,
  ring_id uuid not null,
  field text not null,
  previous_value text,
  new_value text not null,
  changed_at timestamptz not null default now()
);

alter table public.whatsapp_catalog_drafts enable row level security;
alter table public.whatsapp_catalog_changes enable row level security;
revoke all on public.whatsapp_catalog_drafts, public.whatsapp_catalog_changes from anon, authenticated;
grant select, insert, update, delete on public.whatsapp_catalog_drafts to service_role;
grant select, insert on public.whatsapp_catalog_changes to service_role;

create function public.confirm_whatsapp_catalog_change(
  p_sender text, p_token uuid, p_photo_url text default null
) returns text language plpgsql set search_path = '' as $$
declare
  draft jsonb;
  ring_id uuid;
  changed_id uuid;
  field text;
  old_value text;
  new_value text;
begin
  select state into draft from public.whatsapp_catalog_drafts
    where sender = p_sender and token = p_token and expires_at > now()
    for update;
  if not found then
    if exists (select 1 from public.whatsapp_catalog_changes where token = p_token and sender = p_sender) then
      return 'saved';
    end if;
    return 'expired';
  end if;
  if draft->>'step' <> 'confirm' then return 'expired'; end if;
  ring_id := (draft->>'ringId')::uuid;
  field := draft->>'field';
  old_value := draft->>'previous';

  if field = 'price' then
    new_value := draft->>'price';
    update public.rings set price = new_value::numeric, updated_at = now()
      where id = ring_id and code = draft->>'code'
        and price is not distinct from old_value::numeric returning id into changed_id;
  elsif field = 'photo' and p_photo_url is not null then
    new_value := p_photo_url;
    update public.rings set image_url = new_value, updated_at = now()
      where id = ring_id and code = draft->>'code'
        and image_url is not distinct from old_value returning id into changed_id;
  else
    return 'expired';
  end if;

  delete from public.whatsapp_catalog_drafts where sender = p_sender and token = p_token;
  if changed_id is null then return 'conflict'; end if;
  insert into public.whatsapp_catalog_changes (token, sender, ring_id, field, previous_value, new_value)
    values (p_token, p_sender, ring_id, field, old_value, new_value);
  return 'saved';
end;
$$;

revoke all on function public.confirm_whatsapp_catalog_change(text, uuid, text) from public, anon, authenticated;
grant execute on function public.confirm_whatsapp_catalog_change(text, uuid, text) to service_role;
