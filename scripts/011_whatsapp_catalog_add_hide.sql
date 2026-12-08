-- Run after 010_whatsapp_catalog_update_fields.sql.
create or replace function public.confirm_whatsapp_catalog_change(
  p_sender text, p_token uuid, p_photo_url text default null
) returns text language plpgsql set search_path = '' as $$
declare
  draft jsonb;
  ring_id uuid;
  changed_id uuid;
  field text;
  old_value text;
  new_value text;
  new_code text;
  new_slug text;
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

  if field = 'add' and p_photo_url is not null then
    new_code := draft->>'code';
    new_slug := regexp_replace(lower(new_code), '[[:space:]]+', '-', 'g');
    perform pg_advisory_xact_lock(hashtextextended(
      regexp_replace(lower(new_code), '^anillo[[:space:]]+', ''), 0
    ));
    if exists (
      select 1 from public.rings
      where slug = new_slug
        or regexp_replace(lower(code), '^anillo[[:space:]]+', '') =
           regexp_replace(lower(new_code), '^anillo[[:space:]]+', '')
        or regexp_replace(lower(name), '^anillo[[:space:]]+', '') =
           regexp_replace(lower(new_code), '^anillo[[:space:]]+', '')
    ) then
      delete from public.whatsapp_catalog_drafts where sender = p_sender and token = p_token;
      return 'duplicate';
    end if;

    insert into public.rings (
      code, name, slug, price, metal_type, metal_color,
      main_diamond_points, diamond_points, image_url, featured, is_active, order_index
    ) values (
      new_code, upper(new_code), new_slug, (draft->>'price')::numeric, 'oro', draft->>'gold',
      (draft->>'points')::numeric, (draft->>'points')::numeric, p_photo_url, false, true, 0
    ) returning id into changed_id;
    ring_id := changed_id;
    new_value := new_code;
  elsif field = 'hide' then
    old_value := 'true';
    new_value := 'false';
    update public.rings set is_active = false, updated_at = now()
      where id = ring_id and code = draft->>'code' and is_active is true
      returning id into changed_id;
  elsif field = 'price' then
    new_value := draft->>'price';
    update public.rings set price = new_value::numeric, updated_at = now()
      where id = ring_id and code = draft->>'code'
        and price is not distinct from old_value::numeric returning id into changed_id;
  elsif field = 'gold' then
    new_value := draft->>'value';
    if new_value is null or new_value not in ('amarillo', 'blanco', 'rosa') then return 'expired'; end if;
    update public.rings set metal_color = new_value, updated_at = now()
      where id = ring_id and code = draft->>'code'
        and metal_color is not distinct from old_value returning id into changed_id;
  elsif field = 'diamond' then
    new_value := draft->>'value';
    if new_value is null or new_value !~ '^[0-9]{1,2}([.][0-9]{1,2})?$' then
      return 'expired';
    end if;
    update public.rings set main_diamond_points = new_value::numeric,
      diamond_points = new_value::numeric, updated_at = now()
      where id = ring_id and code = draft->>'code'
        and main_diamond_points is not distinct from old_value::numeric returning id into changed_id;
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
