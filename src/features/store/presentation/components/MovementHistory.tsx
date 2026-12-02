import { Feather } from '@expo/vector-icons';
import { Alert, GestureResponderEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../../../core/theme/ThemeProvider';
import { summarizeMovements } from '../../domain/movementHistory';
import type { StockMovement, StockMovementType } from '../../domain/types';
import { formatEuros } from './StoreComponents';
import { storeService } from '../../infrastructure/container';

const KINDS: Record<StockMovementType, { label: string; icon: keyof typeof Feather.glyphMap }> = {
  venta: { label: 'Venta', icon: 'shopping-bag' },
  entrada: { label: 'Compra', icon: 'truck' },
  ajuste: { label: 'Ajuste', icon: 'sliders' },
};

export const MOVEMENT_FILTERS = [
  { key: 'todo', label: 'Todo' },
  { key: 'venta', label: 'Ventas' },
  { key: 'entrada', label: 'Compras' },
  { key: 'ajuste', label: 'Ajustes' },
] as const;

export type MovementFilter = (typeof MOVEMENT_FILTERS)[number]['key'];

function isSameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

function toDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayOf(value: string): Date {
  return new Date(`${value}T00:00:00`);
}

export function movementTimeLabel(iso: string): string {
  const date = toDate(iso);
  return date ? date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : iso;
}

/** "Hoy · 14:32" in the compact panel, where movements are not grouped by day. */
export function movementWhenLabel(iso: string): string {
  const date = toDate(iso);
  if (!date) return iso;
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameDay(date, today)) return `Hoy · ${movementTimeLabel(iso)}`;
  if (isSameDay(date, yesterday)) return `Ayer · ${movementTimeLabel(iso)}`;
  return `${date.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })} · ${movementTimeLabel(iso)}`;
}

/** "Hoy", "Ayer" or the full weekday date for the history day headers. */
export function movementDayLabel(day: string): string {
  const date = dayOf(day);
  if (Number.isNaN(date.getTime())) return day;
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameDay(date, today)) return 'Hoy';
  if (isSameDay(date, yesterday)) return 'Ayer';
  return date.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
}

function amountCents(movement: StockMovement): number | null {
  if (movement.movementType === 'venta') return movement.chargedTotalCents ?? null;
  if (movement.movementType === 'entrada') return movement.costTotalCents ?? null;
  return null;
}

export function MovementRow({
  movement,
  timeLabel,
  onUndo,
}: {
  movement: StockMovement;
  timeLabel: string;
  onUndo?: () => void;
}) {
  const { theme } = useTheme();
  const kind = KINDS[movement.movementType];
  const amount = amountCents(movement);
  const tone = movement.movementType === 'venta'
    ? theme.colors.sales
    : movement.movementType === 'entrada'
      ? theme.colors.investment
      : theme.colors.mutedText;
  const saleId = movement.movementType === 'venta' ? movement.saleId ?? null : null;
  const canUndo = saleId != null && Boolean(onUndo);

  const handleUndo = (event: GestureResponderEvent) => {
    event.stopPropagation();
    if (saleId == null || !onUndo) return;
    Alert.alert(
      'Deshacer venta',
      '¿Seguro que quieres deshacer esta venta? Se restaurará el stock y se eliminará el registro de la venta.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Deshacer',
          style: 'destructive',
          onPress: async () => {
            try {
              await storeService.undoSaleFromLogistics(saleId);
              onUndo();
            } catch (error) {
              Alert.alert('Error', error instanceof Error ? error.message : 'No se pudo deshacer la venta.');
            }
          },
        },
      ],
    );
  };

  return (
    <View style={[styles.row, { borderBottomColor: theme.colors.border }]}>
      <View style={[styles.badge, { backgroundColor: theme.colors.card, borderRadius: theme.radius.sm }]}>
        <Feather name={kind.icon} size={13} color={tone} />
      </View>
      <View style={styles.rowMain}>
        <Text style={[styles.rowTitle, { color: theme.colors.text }]} numberOfLines={1}>
          {movement.categoryName} · {formatEuros(movement.priceCents)}
        </Text>
        <Text style={[styles.rowSub, { color: theme.colors.mutedText }]} numberOfLines={1}>
          {kind.label}
          {movement.supplierName ? ` · ${movement.supplierName}` : ''}
          {movement.note ? ` · ${movement.note}` : ''}
          {' · '}{timeLabel}
        </Text>
      </View>
      <View style={styles.rowSide}>
        <Text style={[styles.rowAmount, { color: amount == null ? theme.colors.mutedText : tone }]} numberOfLines={1}>
          {amount == null ? (movement.movementType === 'ajuste' ? '—' : 'Pendiente') : formatEuros(amount)}
        </Text>
        <Text style={[styles.rowUnits, { color: theme.colors.mutedText }]} numberOfLines={1}>
          {movement.unitsDelta > 0 ? '+' : ''}{movement.unitsDelta} u
        </Text>
        {canUndo && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Deshacer venta"
            onPress={handleUndo}
            style={({ pressed }) => [
              styles.undoButton,
              { backgroundColor: pressed ? theme.colors.danger : theme.colors.sales, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Feather name="rotate-ccw" size={14} color={theme.colors.onPrimary} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

function MiniStat({ label, value, tone }: { label: string; value: string; tone: string }) {
  const { theme } = useTheme();
  return (
    <View style={[styles.miniStat, { borderColor: theme.colors.border, borderRadius: theme.radius.md }]}>
      <Text style={[styles.miniStatValue, { color: tone }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={[styles.miniStatLabel, { color: theme.colors.mutedText }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** Compact card for the logistics dashboard: totals of the visible movements plus the latest rows. */
export function RecentMovementsPanel({
  movements,
  scopeName,
  onOpenHistory,
  onUndo,
}: {
  movements: StockMovement[];
  scopeName: string | null;
  onOpenHistory: () => void;
  onUndo?: () => void;
}) {
  const { theme } = useTheme();
  const totals = summarizeMovements(movements);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Ver historial de movimientos"
      onPress={onOpenHistory}
      style={({ pressed }) => [
        styles.panel,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.lg,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={styles.panelHeading}>
        <View style={[styles.panelIcon, { backgroundColor: theme.colors.card, borderRadius: theme.radius.sm }]}>
          <Feather name="repeat" size={14} color={theme.colors.primary} />
        </View>
        <View style={styles.panelHeadingText}>
          <Text style={[styles.panelTitle, { color: theme.colors.text }]}>Movimientos</Text>
          <Text style={[styles.panelSubtitle, { color: theme.colors.mutedText }]} numberOfLines={1}>
            {scopeName ?? 'Toda la tienda'} · {movements.length} recientes
          </Text>
        </View>
        <View style={styles.historyLink}>
          <Text style={[styles.historyLinkText, { color: theme.colors.primary }]}>Ver historial</Text>
          <Feather name="chevron-right" size={14} color={theme.colors.primary} />
        </View>
      </View>

      {movements.length === 0 ? (
        <Text style={[styles.empty, { color: theme.colors.mutedText }]}>
          {scopeName
            ? `Sin movimientos de ${scopeName}.`
            : 'Todavía no hay movimientos de stock.'}
        </Text>
      ) : (
        <>
          <View style={styles.miniStats}>
            <MiniStat label="Ventas cobradas" value={formatEuros(totals.salesCents)} tone={theme.colors.sales} />
            <MiniStat label="Compras" value={totals.purchaseCents == null ? 'Pendiente' : formatEuros(totals.purchaseCents)} tone={theme.colors.investment} />
            <MiniStat
              label="Beneficio bruto"
              value={totals.profitCents == null ? 'Pendiente' : formatEuros(totals.profitCents)}
              tone={totals.profitCents != null && totals.profitCents < 0 ? theme.colors.danger : theme.colors.success}
            />
          </View>
          {movements.slice(0, 3).map((movement) => (
            <MovementRow key={movement.id} movement={movement} timeLabel={movementWhenLabel(movement.createdAt)} onUndo={onUndo} />
          ))}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, padding: 16, gap: 12 },
  panelHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  panelHeadingText: { flex: 1, minWidth: 0, gap: 4 },
  panelTitle: { fontSize: 16, fontWeight: '500' },
  panelSubtitle: { fontSize: 13 },
  historyLink: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  historyLinkText: { fontSize: 13, fontWeight: '500' },
  empty: { fontSize: 13, lineHeight: 20, paddingVertical: 8 },
  miniStats: { flexDirection: 'row', gap: 8 },
  miniStat: { flex: 1, minWidth: 0, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  miniStatValue: { fontSize: 16, fontWeight: '500', fontVariant: ['tabular-nums'] },
  miniStatLabel: { fontSize: 12 },
  row: {
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  badge: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  rowMain: { flex: 1, minWidth: 0, gap: 4 },
  rowTitle: { fontSize: 14, fontWeight: '500' },
  rowSub: { fontSize: 12, lineHeight: 20 },
  rowSide: { alignItems: 'flex-end', gap: 8, flexDirection: 'row' },
  rowAmount: { fontSize: 14, fontWeight: '500', fontVariant: ['tabular-nums'] },
  rowUnits: { fontSize: 12, fontVariant: ['tabular-nums'] },
  undoButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
});
