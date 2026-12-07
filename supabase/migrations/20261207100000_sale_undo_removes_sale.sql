-- Undo a sale from the sale-screen notification by removing it completely.
--
-- Previously the 30-second notification undo kept the sale and its 'venta'
-- movement, adding compensating 'ajuste' movements and a store_sale_reversals
-- row. Client movement summaries ("Ventas cobradas") still counted that sale,
-- while the logistics undo (undo_store_sale_from_logistics) deletes the sale.
-- The notification undo now behaves like the logistics undo: it restores the
-- consumed FIFO lots and price group stock, then deletes the sale and its
-- stock movements (lot allocations and reversals cascade). Permissions stay
-- unchanged: any business member, only their own sale, within 30 seconds.
--
-- Sales reversed by the previous implementation already had their stock
-- returned, so for those only the sale and its movements are removed.

create or replace function public.undo_store_sale(p_sale_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business_id uuid := private.current_business_id();
  v_user_id uuid := auth.uid();
  v_sale public.store_sales;
  v_existing public.store_sale_reversals;
  v_group record;
  v_locked_group public.store_price_groups;
  v_lot record;
  v_units_restored bigint := 0;
begin
  if v_business_id is null or v_user_id is null or not private.is_business_member(v_business_id) then
    raise exception using errcode = '42501', message = 'Se requiere una cuenta activa del negocio.';
  end if;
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
  if v_sale.created_by_user_id is distinct from v_user_id then
    raise exception using errcode = '42501', message = 'Solo quien registró la venta puede deshacerla desde su aviso.';
  end if;

  select * into v_existing
  from public.store_sale_reversals as reversal
  where reversal.business_id = v_business_id and reversal.sale_id = p_sale_id
  for update;

  if found then
    -- Legacy reversal: the stock was already returned.
    v_units_restored := v_existing.units_restored;
  else
    if v_sale.sold_at <= now() - interval '30 seconds' then
      raise exception using errcode = 'P0001', message = 'El aviso para deshacer la venta ya caducó.';
    end if;

    select coalesce(sum(allocation.units_consumed), 0)::bigint
    into v_units_restored
    from public.store_sale_lot_allocations as allocation
    where allocation.business_id = v_business_id and allocation.sale_id = p_sale_id;
    if v_units_restored <= 0 then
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
        and price_group.is_active
      for update;
      if not found then
        raise exception using errcode = 'P0001', message = 'No se puede restaurar el stock porque el grupo ya no está activo.';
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
        and price_group.id = v_group.price_group_id
        and price_group.is_active;
    end loop;
  end if;

  -- Remove the sale and its movements; lot allocations and reversals cascade.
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
revoke all on function public.undo_store_sale(bigint) from public, anon;
grant execute on function public.undo_store_sale(bigint) to authenticated;
