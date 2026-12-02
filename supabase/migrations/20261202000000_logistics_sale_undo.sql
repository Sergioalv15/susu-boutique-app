-- Undo a sale from the logistics screen.
--
-- The 30-second notification flow in the sale screen keeps the original sale and
-- records a reversal so it drops out of the accounting summaries. Logistics needs
-- to be able to clean up older/test sales, so this function removes the sale and
-- its stock movements after restoring the consumed FIFO lots, keeping inventory
-- and accounting consistent.
--
-- If the sale was already reversed from the notification flow its stock was
-- already returned, so in that case only the sale and its movements are removed
-- (restoring again would exceed each lot's received units).

create or replace function public.undo_store_sale_from_logistics(p_sale_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business_id uuid := private.require_business_role('owner');
  v_sale public.store_sales;
  v_existing public.store_sale_reversals;
  v_group record;
  v_locked_group public.store_price_groups;
  v_lot record;
  v_units_restored bigint := 0;
  v_allocation_count integer := 0;
begin
  if p_sale_id is null or p_sale_id <= 0 then
    raise exception using errcode = '22023', message = 'El identificador de venta no es válido.';
  end if;

  select * into v_sale
  from public.store_sales as sale
  where sale.business_id = v_business_id and sale.id = p_sale_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'La venta no está disponible para deshacer.';
  end if;

  select * into v_existing
  from public.store_sale_reversals as reversal
  where reversal.business_id = v_business_id and reversal.sale_id = p_sale_id
  for update;

  if found then
    -- The notification flow already returned the stock.
    v_units_restored := v_existing.units_restored;
  else
    select coalesce(sum(allocation.units_consumed), 0)::bigint, count(*)::integer
    into v_units_restored, v_allocation_count
    from public.store_sale_lot_allocations as allocation
    where allocation.business_id = v_business_id and allocation.sale_id = p_sale_id;
    if v_allocation_count = 0 or v_units_restored <= 0 then
      raise exception using errcode = 'P0001', message = 'La venta no tiene asignaciones FIFO que se puedan restaurar.';
    end if;

    for v_group in
      select allocation.price_group_id,
             sum(allocation.units_consumed)::bigint as units
      from public.store_sale_lot_allocations as allocation
      where allocation.business_id = v_business_id and allocation.sale_id = p_sale_id
      group by allocation.price_group_id
      order by allocation.price_group_id
    loop
      select * into v_locked_group
      from public.store_price_groups as price_group
      where price_group.business_id = v_business_id
        and price_group.id = v_group.price_group_id
      for update;
      if not found then
        raise exception using errcode = 'P0001', message = 'No se puede restaurar el stock porque el grupo ya no existe.';
      end if;
      if v_locked_group.stock_units::bigint + v_group.units > 2147483647 then
        raise exception using errcode = '22003', message = 'La reposición supera el límite de unidades del grupo.';
      end if;
    end loop;

    for v_lot in
      select allocation.stock_lot_id,
             allocation.price_group_id,
             allocation.units_consumed,
             allocation.unit_cost_cents,
             lot.business_id as lot_business_id,
             lot.price_group_id as lot_price_group_id,
             lot.remaining_units,
             lot.received_units,
             lot.unit_cost_cents as lot_unit_cost_cents
      from public.store_sale_lot_allocations as allocation
      join public.store_stock_lots as lot on lot.id = allocation.stock_lot_id
      where allocation.business_id = v_business_id and allocation.sale_id = p_sale_id
      order by allocation.stock_lot_id
      for update of lot
    loop
      if v_lot.lot_business_id is distinct from v_business_id
         or v_lot.lot_price_group_id is distinct from v_lot.price_group_id
         or v_lot.lot_unit_cost_cents is distinct from v_lot.unit_cost_cents then
        raise exception using errcode = 'P0001', message = 'Los lotes ya no coinciden con la venta registrada.';
      end if;
      if v_lot.remaining_units + v_lot.units_consumed > v_lot.received_units then
        raise exception using errcode = 'P0001', message = 'La reposición excedería las unidades recibidas del lote.';
      end if;

      update public.store_stock_lots as lot
      set remaining_units = lot.remaining_units + v_lot.units_consumed
      where lot.business_id = v_business_id and lot.id = v_lot.stock_lot_id;
    end loop;

    for v_group in
      select allocation.price_group_id,
             sum(allocation.units_consumed)::bigint as units
      from public.store_sale_lot_allocations as allocation
      where allocation.business_id = v_business_id and allocation.sale_id = p_sale_id
      group by allocation.price_group_id
      order by allocation.price_group_id
    loop
      update public.store_price_groups as price_group
      set stock_units = price_group.stock_units + v_group.units::integer
      where price_group.business_id = v_business_id
        and price_group.id = v_group.price_group_id;
    end loop;
  end if;

  -- Remove the sale and everything attached to it. Movement history is cleaned
  -- too so test sales leave no trace in the logistics screen.
  delete from public.store_stock_movements as movement
  where movement.business_id = v_business_id and movement.sale_id = p_sale_id;

  delete from public.store_sales as sale
  where sale.business_id = v_business_id and sale.id = p_sale_id;

  return jsonb_build_object(
    'saleId', p_sale_id,
    'status', 'undone',
    'unitsRestored', v_units_restored
  );
end;
$$;
revoke all on function public.undo_store_sale_from_logistics(bigint) from public, anon;
grant execute on function public.undo_store_sale_from_logistics(bigint) to authenticated;
