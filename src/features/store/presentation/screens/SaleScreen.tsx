import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { PrimaryButton } from '../../../../ui/components/PrimaryButton';
import { Screen } from '../../../../ui/components/Screen';
import { Toast } from '../../../../ui/components/Toast';
import { useTheme } from '../../../../core/theme/ThemeProvider';
import { useBusinessRole } from '../../../../core/auth/AuthGate';
import { SaleReceipt, StockCostSubgroup, StoreCategory, StoreStockItem, TodaySalesSummary } from '../../domain/types';
import { describeStockCostSubgroup } from '../../domain/stockCostSubgroups';
import { parseSalePrice } from '../../domain/salePricing';
import { remainingSubgroupUnits } from '../../domain/saleSubgroups';
import { storeService } from '../../infrastructure/container';
import { formatEuros, grossProfitLabel, QuantityStepper, StockCostSubgroupList, StoreCard, StoreMessage } from '../components/StoreComponents';
import { SaleUndoNotification } from '../components/SaleUndoNotification';

type CartLine = { key: number; group: StoreStockItem; subgroup: StockCostSubgroup; subgroupLabel: string; units: number; agreed: boolean; priceCents: number };
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'No se pudo completar la operación.';
}
function saleRequestId(): string {
  return `sale-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const SALE_UNDO_NOTICE_MS = 30_000;

async function loadCostSubgroupsByGroup(stockItems: StoreStockItem[]): Promise<Record<number, StockCostSubgroup[]>> {
  const entries = await Promise.all(stockItems.map(async (item) => [
    item.id,
    await storeService.listStockCostSubgroups(item.id),
  ] as const));
  return Object.fromEntries(entries) as Record<number, StockCostSubgroup[]>;
}

function saleSubgroupLabel(subgroup: StockCostSubgroup, index: number, isOwner: boolean): string {
  const display = describeStockCostSubgroup(subgroup, index, isOwner);
  if (display.unitCostCents === undefined || display.unitCostCents === null) return display.label;
  return `${display.label} · ${formatEuros(display.unitCostCents)} / unidad`;
}

export function SaleScreen() {
  const { theme } = useTheme();
  const isOwner = useBusinessRole() === 'owner';
  const [categories, setCategories] = useState<StoreCategory[]>([]);
  const [stock, setStock] = useState<StoreStockItem[]>([]);
  const [subgroupsByGroup, setSubgroupsByGroup] = useState<Record<number, StockCostSubgroup[]>>({});
  const [category, setCategory] = useState<number | null>(null);
  const [selected, setSelected] = useState<StoreStockItem | null>(null);
  const [selectedSubgroupId, setSelectedSubgroupId] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [editingKey, setEditingKey] = useState<number | null>(null);
  const nextKey = useRef(1);
  const [units, setUnits] = useState(1);
  const [agreed, setAgreed] = useState(false);
  const [price, setPrice] = useState('');
  const [summary, setSummary] = useState<TodaySalesSummary>({ totalCents: 0, unitsSold: 0 });
  const [lastReceipt, setLastReceipt] = useState<SaleReceipt | null>(null);
  const [undoNotice, setUndoNotice] = useState<{ saleId: number; expiresAt: number } | null>(null);
  const [undoConfirmation, setUndoConfirmation] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saleBusy, setSaleBusy] = useState(false);
  const [saleWriteBusy, setSaleWriteBusy] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const busy = saleBusy || undoBusy;
  const locked = useRef(false);
  const undoLocked = useRef(false);
  const refreshGeneration = useRef(0);
  const requestId = useRef(saleRequestId());
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(useCallback(() => {
    let active = true;
    const generation = ++refreshGeneration.current;
    setLoading(true);
    void Promise.all([
      storeService.listCategories(),
      storeService.listStockItems(),
      isOwner ? storeService.getTodaySummary() : Promise.resolve(null),
    ])
      .then(async ([nextCategories, nextStock, today]) => {
        const nextSubgroupsByGroup = await loadCostSubgroupsByGroup(nextStock);
        if (!active || generation !== refreshGeneration.current) return;
        setCategories(nextCategories);
        setStock(nextStock);
        setSubgroupsByGroup(nextSubgroupsByGroup);
        if (today) setSummary(today);
      }).catch((cause) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isOwner]));

  const currentCart = cart.map((line) => ({ ...line, group: stock.find((item) => item.id === line.group.id) ?? line.group }));
  const totalUnits = currentCart.reduce((sum, line) => sum + line.units, 0);
  const totalCents = currentCart.reduce((sum, line) => sum + line.units * (line.agreed ? line.priceCents : line.group.priceCents), 0);
  const baseCents = currentCart.reduce((sum, line) => sum + line.units * line.group.priceCents, 0);
  const selectedGroup = stock.find((item) => item.id === selected?.id) ?? selected;
  const selectedSubgroup = selectedGroup && selectedSubgroupId
    ? (subgroupsByGroup[selectedGroup.id] ?? []).find((subgroup) => subgroup.subgroupId === selectedSubgroupId)
    : undefined;
  const subgroupReservations = currentCart.map((line) => ({ key: line.key, sourceSubgroupId: line.subgroup.subgroupId, units: line.units }));
  const available = remainingSubgroupUnits(selectedSubgroup, subgroupReservations, editingKey);
  const stockChanged = currentCart.some((line) => {
    const group = stock.find((item) => item.id === line.group.id);
    const requestedGroup = currentCart.filter((item) => item.group.id === line.group.id).reduce((sum, item) => sum + item.units, 0);
    const subgroup = (subgroupsByGroup[line.group.id] ?? []).find((item) => item.subgroupId === line.subgroup.subgroupId);
    const requestedSubgroup = currentCart.filter((item) => item.group.id === line.group.id && item.subgroup.subgroupId === line.subgroup.subgroupId)
      .reduce((sum, item) => sum + item.units, 0);
    return !group || requestedGroup > group.stockUnits || !subgroup || requestedSubgroup > subgroup.remainingUnits;
  });
  const unitPrice = agreed ? parseSalePrice(price) : selectedGroup?.priceCents ?? null;
  const validLine = selectedSubgroup !== undefined && units > 0 && units <= available && unitPrice !== null && Number.isSafeInteger(units * unitPrice)
    && Number.isSafeInteger(units * (selectedGroup?.priceCents ?? 0));
  const validCart = currentCart.length > 0 && Number.isSafeInteger(totalCents) && totalCents > 0
    && Number.isSafeInteger(baseCents) && Number.isSafeInteger(totalUnits);

  const openLine = (group: StoreStockItem, line?: CartLine) => {
    if (locked.current || undoLocked.current || busy) return;
    const subgroups = subgroupsByGroup[group.id] ?? [];
    const subgroup = line
      ? subgroups.find((candidate) => candidate.subgroupId === line.subgroup.subgroupId) ?? null
      : subgroups.length === 1 ? subgroups[0] : null;
    setError(null);
    setSelected(group);
    setSelectedSubgroupId(subgroup?.subgroupId ?? null);
    setEditingKey(line?.key ?? null);
    setUnits(line?.units ?? 1);
    setAgreed(line?.agreed ?? false);
    setPrice(((line?.priceCents ?? group.priceCents) / 100).toFixed(2));
  };
  const updateCart = (next: CartLine[]) => {
    if (locked.current || undoLocked.current || busy) return;
    requestId.current = saleRequestId();
    setLastReceipt(null);
    setCart(next);
  };
  const saveLine = () => {
    if (!selectedGroup || !selectedSubgroup || !validLine || unitPrice === null || locked.current || undoLocked.current || busy) return;
    const subgroupIndex = (subgroupsByGroup[selectedGroup.id] ?? []).findIndex((item) => item.subgroupId === selectedSubgroup.subgroupId);
    const line: CartLine = {
      key: editingKey ?? nextKey.current++,
      group: selectedGroup,
      subgroup: selectedSubgroup,
      subgroupLabel: saleSubgroupLabel(selectedSubgroup, Math.max(0, subgroupIndex), isOwner),
      units,
      agreed,
      priceCents: unitPrice,
    };
    updateCart(editingKey === null ? [...currentCart, line] : currentCart.map((item) => item.key === editingKey ? line : item));
    setSelected(null);
    setSelectedSubgroupId(null);
    setEditingKey(null);
    setCategory(null);
  };

  const cancelLine = () => {
    if (locked.current || undoLocked.current || busy) return;
    setSelected(null);
    setSelectedSubgroupId(null);
    setEditingKey(null);
  };
  const completeSale = async () => {
    if (locked.current || undoLocked.current || busy || !validCart || selected) return;
    locked.current = true;
    setSaleBusy(true);
    setSaleWriteBusy(true);
    setError(null);
    let saved = false;
    let refreshVersion = 0;
    try {
      const receipt = await storeService.completeSale({
        requestId: requestId.current,
        items: currentCart.map((line) => ({
          priceGroupId: line.group.id,
          units: line.units,
          sourceSubgroupId: line.subgroup.subgroupId,
          ...(line.agreed ? { unitPriceCents: line.priceCents } : {}),
        })),
      });
      saved = true;
      locked.current = false;
      setSaleWriteBusy(false);
      // Clear the charged cart before any refresh: a failed refresh must never offer to charge it again.
      setCart([]);
      requestId.current = saleRequestId();
      setLastReceipt(receipt);
      setUndoNotice(receipt.undoAvailable ? { saleId: receipt.saleId, expiresAt: Date.now() + SALE_UNDO_NOTICE_MS } : null);
      setCategory(null);
      if (isOwner) {
        setSummary((previous) => {
          const costTotalCents = previous.costTotalCents == null || receipt.costTotalCents == null ? null : previous.costTotalCents + receipt.costTotalCents;
          const nextTotal = previous.totalCents + receipt.totalCents;
          return { totalCents: nextTotal, unitsSold: previous.unitsSold + receipt.unitsSold, costTotalCents, profitCents: costTotalCents === null ? null : nextTotal - costTotalCents };
        });
      }
      refreshVersion = ++refreshGeneration.current;
      const [freshStock, today] = await Promise.all([
        storeService.listStockItems(),
        isOwner ? storeService.getTodaySummary() : Promise.resolve(null),
      ]);
      const freshSubgroups = await loadCostSubgroupsByGroup(freshStock);
      if (refreshGeneration.current === refreshVersion) {
        setStock(freshStock);
        setSubgroupsByGroup(freshSubgroups);
        if (today) setSummary(today);
      }
    } catch (cause) {
      const generation = saved ? refreshVersion : ++refreshGeneration.current;
      if (generation === refreshGeneration.current) {
        setError(saved ? 'Venta guardada. No se pudo actualizar la vista; vuelve a entrar para actualizarla.' : errorMessage(cause));
        const [freshStock, today] = await Promise.all([
          storeService.listStockItems().catch(() => null),
          isOwner ? storeService.getTodaySummary().catch(() => null) : Promise.resolve(null),
        ]);
        if (freshStock) {
          const freshSubgroups = await loadCostSubgroupsByGroup(freshStock).catch(() => null);
          if (generation === refreshGeneration.current) {
            setStock(freshStock);
            if (freshSubgroups) setSubgroupsByGroup(freshSubgroups);
          }
        }
        if (today && generation === refreshGeneration.current) setSummary(today);
      }
    } finally {
      locked.current = false;
      setSaleWriteBusy(false);
      setSaleBusy(false);
    }
  };
  const undoSale = async (saleId: number) => {
    if (undoLocked.current || saleWriteBusy || !undoNotice || undoNotice.saleId !== saleId
      || Date.now() >= undoNotice.expiresAt) return;
    undoLocked.current = true;
    setUndoBusy(true);
    setError(null);
    const generation = ++refreshGeneration.current;
    try {
      await storeService.undoSale(saleId);
      setUndoNotice(null);
      setLastReceipt(null);
      setUndoConfirmation(true);
      try {
        const [freshStock, today] = await Promise.all([
          storeService.listStockItems(),
          isOwner ? storeService.getTodaySummary() : Promise.resolve(null),
        ]);
        const freshSubgroups = await loadCostSubgroupsByGroup(freshStock);
        if (generation === refreshGeneration.current) {
          setStock(freshStock);
          setSubgroupsByGroup(freshSubgroups);
          if (today) setSummary(today);
        }
      } catch {
        if (generation === refreshGeneration.current) {
          setError('La venta se deshizo, pero no se pudo actualizar la vista. Vuelve a entrar para actualizarla.');
        }
      }
    } catch (cause) {
      setError(errorMessage(cause));
      try {
        const [freshStock, today] = await Promise.all([
          storeService.listStockItems().catch(() => null),
          isOwner ? storeService.getTodaySummary().catch(() => null) : Promise.resolve(null),
        ]);
        if (freshStock) {
          const freshSubgroups = await loadCostSubgroupsByGroup(freshStock).catch(() => null);
          if (generation === refreshGeneration.current) {
            setStock(freshStock);
            if (freshSubgroups) setSubgroupsByGroup(freshSubgroups);
          }
        }
        if (today && generation === refreshGeneration.current) setSummary(today);
      } catch {
        // Preserve the undo error; the server operation is idempotent if the response was interrupted.
      }
    } finally {
      undoLocked.current = false;
      setUndoBusy(false);
    }
  };
  const hideUndoNotice = useCallback(() => setUndoNotice(null), []);
  const hideUndoConfirmation = useCallback(() => setUndoConfirmation(false), []);
  const colors = { color: theme.colors.text };

  return (
    <View style={[styles.screenRoot, { backgroundColor: theme.colors.background }]}>
      <Screen contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={[styles.title, colors, { fontFamily: theme.typography.serifFamily }]}>Venta</Text>
        {isOwner ? <>
          <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>Hoy · {formatEuros(summary.totalCents)} · {summary.unitsSold} unidades</Text>
          <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>Coste de lo vendido hoy · {summary.costTotalCents == null ? 'Pendiente' : formatEuros(summary.costTotalCents)}</Text>
          <Text style={[styles.subtitle, { color: summary.profitCents != null && summary.profitCents < 0 ? theme.colors.danger : theme.colors.mutedText }]}>{grossProfitLabel(summary.profitCents)}</Text>
        </> : null}
      </View>
      {lastReceipt ? <View accessibilityLiveRegion="polite" style={[styles.successBanner, { backgroundColor: theme.colors.card, borderRadius: theme.radius.md }]}>
        <Text style={[styles.successTitle, colors]}>Venta registrada</Text>
        <Text style={colors}>{lastReceipt.unitsSold} unidades · {formatEuros(lastReceipt.totalCents)}</Text>
        {lastReceipt.costTotalCents !== undefined || lastReceipt.profitCents !== undefined ? <>
          <Text style={colors}>Coste de compra · {lastReceipt.costTotalCents == null ? 'Pendiente' : formatEuros(lastReceipt.costTotalCents)}</Text>
          <Text style={{ color: lastReceipt.profitCents != null && lastReceipt.profitCents < 0 ? theme.colors.danger : theme.colors.text }}>{grossProfitLabel(lastReceipt.profitCents)}
          </Text>
        </> : null}
      </View> : null}
      {undoConfirmation ? <Toast message="Venta deshecha." onHide={hideUndoConfirmation} /> : null}
      {error ? <StoreMessage message={error} error /> : null}
      {loading ? <ActivityIndicator color={theme.colors.primary} /> : null}
      {!loading && selectedGroup ? <View style={styles.quantityScreen}>
        <Text style={[styles.prompt, colors]}>{selectedGroup.categoryName}</Text>
        <Text style={[styles.selectedPrice, { color: theme.colors.primary }]}>Base · {formatEuros(selectedGroup.priceCents)} / unidad</Text>
        <StockCostSubgroupList
          title="Elige el subgrupo de compra"
          subgroups={subgroupsByGroup[selectedGroup.id] ?? []}
          isOwner={isOwner}
          selectedSubgroupId={selectedSubgroupId}
          onSelect={(subgroup) => setSelectedSubgroupId(subgroup.subgroupId)}
          disabled={busy}
        />
        {selectedSubgroup ? <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>{available} disponibles en este subgrupo</Text> : null}
        <View style={styles.priceOptions} accessibilityRole="radiogroup" accessibilityLabel="Precio por unidad">
          {[false, true].map((option) => <Pressable key={String(option)} accessibilityRole="radio" aria-checked={agreed === option} accessibilityState={{ checked: agreed === option, disabled: busy }} disabled={busy}
            onPress={() => setAgreed(option)} style={[styles.priceOption, { borderColor: agreed === option ? theme.colors.primary : theme.colors.border, backgroundColor: agreed === option ? theme.colors.card : theme.colors.surface, borderRadius: theme.radius.md }]}>
            <Text style={colors}>{option ? 'Precio pactado' : 'Precio base'}</Text>
          </Pressable>)}
        </View>
        {agreed ? <View style={styles.list}>
          <Text style={colors}>Precio pactado por unidad (€)</Text>
          <TextInput accessibilityLabel="Precio pactado por unidad en euros" editable={!busy} keyboardType="decimal-pad" value={price} onChangeText={setPrice}
            placeholder="Ej. 3,00" placeholderTextColor={theme.colors.mutedText} style={[styles.priceInput, colors, { borderColor: theme.colors.border, backgroundColor: theme.colors.surface, borderRadius: theme.radius.md }]} />
          {unitPrice === null ? <StoreMessage message="Escribe un precio mayor que cero, con hasta dos decimales." error /> : null}
        </View> : null}
        <QuantityStepper value={units} onChange={setUnits} max={available} label="unidad" />
        {selectedSubgroup && units > available ? <StoreMessage message="Esta cantidad supera el stock disponible en este subgrupo. Reduce unidades." error /> : null}
        <Text style={[styles.prompt, colors]}>Subtotal · {validLine && unitPrice ? formatEuros(units * unitPrice) : '—'}</Text>
        <PrimaryButton title={editingKey === null ? 'AGREGAR A LA VENTA' : 'GUARDAR CAMBIOS'} onPress={saveLine} disabled={!validLine || busy} />
        <Pressable accessibilityRole="button" onPress={cancelLine} style={styles.textButton}><Text style={{ color: theme.colors.primary }}>Cancelar</Text></Pressable>
      </View> : null}
      {!loading && !selected ? <>
        {currentCart.length > 0 ? <View style={styles.list}>
          <Text style={[styles.prompt, colors]}>Tu venta · {totalUnits} unidades</Text>
          {stockChanged ? <StoreMessage message="El stock cambió. Revisa las cantidades; se comprobarán de nuevo al confirmar." error /> : null}
          {currentCart.map((line, index) => <StoreCard key={line.key}>
            <Text style={[styles.cardTitle, colors]}>{line.group.categoryName} · {line.units} {line.units === 1 ? 'unidad' : 'unidades'}</Text>
            <Text style={[styles.cardHint, { color: theme.colors.mutedText }]}>{line.subgroupLabel}</Text>
            <Text style={[styles.cardHint, { color: theme.colors.mutedText }]}>Base {formatEuros(line.group.priceCents)} / unidad</Text>
            <Text style={colors}>{line.agreed ? 'Pactado' : 'Precio base'} · {formatEuros(line.agreed ? line.priceCents : line.group.priceCents)} / unidad</Text>
            <View style={styles.groupRow}>
              <Text style={[styles.cardTitle, colors]}>{formatEuros(line.units * (line.agreed ? line.priceCents : line.group.priceCents))}</Text>
              <View style={styles.lineActions}>
                <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={`Editar línea ${index + 1}, ${line.group.categoryName}`} onPress={() => openLine(line.group, line)} style={styles.textButton}><Text style={{ color: theme.colors.primary }}>Editar</Text></Pressable>
                <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={`Quitar línea ${index + 1}, ${line.group.categoryName}`} onPress={() => updateCart(currentCart.filter((item) => item.key !== line.key))} style={styles.textButton}><Text style={{ color: theme.colors.danger }}>Quitar</Text></Pressable>
              </View>
            </View>
          </StoreCard>)}
          <View style={[styles.successBanner, { backgroundColor: theme.colors.card, borderRadius: theme.radius.md }]}>
            <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>A precio base · {formatEuros(baseCents)}</Text>
            <Text style={[styles.selectedPrice, colors]}>Total a cobrar · {formatEuros(totalCents)}</Text>
            <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>Los precios pactados solo se aplican a esta venta.</Text>
            {isOwner ? <Text style={[styles.subtitle, { color: theme.colors.mutedText }]}>El beneficio bruto real se muestra al registrarla.</Text> : null}
          </View>
          <PrimaryButton title={`Confirmar venta · ${formatEuros(totalCents)}`} busy={busy} disabled={!validCart || busy} onPress={() => void completeSale()} />
        </View> : <StoreMessage message="Agrega las joyas. Puedes respetar su precio base o pactar otro por unidad." />}
        <View style={styles.list}>
          <Text style={[styles.prompt, colors]}>{currentCart.length ? 'Agregar otra joya' : 'Elige una categoría'}</Text>
          {category !== null ? (
            <Pressable disabled={busy} accessibilityRole="button" onPress={() => setCategory(null)} style={styles.textButton}>
              <Feather name="chevron-left" size={18} color={theme.colors.primary} />
              <Text style={{ color: theme.colors.primary }}>Todas las categorías</Text>
            </Pressable>
          ) : null}
          {category === null ? categories.map((item) => <StoreCard key={item.id} disabled={busy} onPress={() => setCategory(item.id)} accessibilityLabel={`Elegir ${item.name}`}>
            <Text style={[styles.cardTitle, colors]}>{item.name}</Text>
          </StoreCard>) : stock.filter((item) => item.categoryId === category).map((group) => {
            const remaining = Math.max(0, group.stockUnits - currentCart.filter((line) => line.group.id === group.id).reduce((sum, line) => sum + line.units, 0));
            return <StoreCard key={group.id} disabled={remaining === 0 || busy} onPress={() => openLine(group)} accessibilityLabel={`${group.categoryName}, base ${formatEuros(group.priceCents)}, ${remaining} disponibles`}>
              <Text style={[styles.cardTitle, colors]}>{group.categoryName} · {formatEuros(group.priceCents)}</Text>
              <Text style={[styles.cardHint, { color: theme.colors.mutedText }]}>{remaining ? `${remaining} disponibles` : 'Sin stock disponible'}</Text>
            </StoreCard>;
          })}
          {categories.length === 0 ? <StoreMessage message="Agrega categorías desde Tienda." /> : null}
          {category !== null && !stock.some((item) => item.categoryId === category) ? <StoreMessage message="Esta categoría no tiene grupos. Configúralos desde Tienda." /> : null}
        </View>
      </> : null}
      </Screen>
      {undoNotice ? <View pointerEvents="box-none" style={styles.undoNoticeOverlay}>
        <SaleUndoNotification
          key={undoNotice.saleId}
          expiresAt={undoNotice.expiresAt}
          busy={undoBusy || saleWriteBusy}
          onUndo={() => void undoSale(undoNotice.saleId)}
          onHide={hideUndoNotice}
        />
      </View> : null}
    </View>
  );
}
const styles = StyleSheet.create({
  screenRoot: { flex: 1 },
  undoNoticeOverlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    zIndex: 20,
    elevation: 20,
  },
  priceOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  priceOption: { minHeight: 48, padding: 16, borderWidth: 1, flexGrow: 1, alignItems: 'center' },
  priceInput: { minHeight: 52, borderWidth: 1, paddingHorizontal: 16, fontSize: 20 },
  textButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  lineActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  content: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    gap: 20,
    paddingBottom: 32,
  },
  header: {
    gap: 4,
  },
  backButton: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
  },
  backLabel: {
    fontSize: 16,
    fontWeight: '500',
  },
  title: {
    fontSize: 34,
  },
  subtitle: {
    fontSize: 15,
  },
  prompt: {
    fontSize: 22,
    fontWeight: '500',
    marginBottom: 4,
  },
  list: {
    gap: 12,
  },
  cardTitle: {
    fontSize: 20,
    fontWeight: '500',
  },
  cardHint: {
    fontSize: 14,
    marginTop: 4,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  loading: {
    paddingVertical: 32,
  },
  successBanner: {
    padding: 16,
    gap: 4,
  },
  successTitle: {
    fontSize: 16,
    fontWeight: '500',
  },
  quantityScreen: {
    gap: 16,
  },
  selectedPrice: {
    fontSize: 28,
    fontWeight: '500',
  },
  remaining: {
    minHeight: 88,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  remainingLabel: {
    fontSize: 15,
  },
  remainingValue: {
    fontSize: 32,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
});
