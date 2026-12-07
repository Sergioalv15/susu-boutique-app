import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../../core/theme/ThemeProvider';

interface LedgerRowProps {
  label: string;
  value?: string;
  hint?: string;
  onPress?: () => void;
  accessibilityLabel?: string;
  valueColor?: string;
}

export function LedgerRow({
  label,
  value,
  hint,
  onPress,
  accessibilityLabel,
  valueColor,
}: LedgerRowProps) {
  const { theme } = useTheme();
  const content = (
    <>
      <Text style={[styles.label, { color: theme.colors.text }]}>{label}</Text>
      <View style={styles.trailing}>
        <View style={styles.valueBlock}>
          {value ? (
            <Text style={[styles.value, { color: valueColor ?? theme.colors.text }]}>{value}</Text>
          ) : null}
          {hint ? (
            <Text style={[styles.hint, { color: theme.colors.mutedText }]}>{hint}</Text>
          ) : null}
        </View>
        {onPress ? (
          <Feather
            name="chevron-right"
            size={18}
            color={theme.colors.mutedText}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
        ) : null}
      </View>
    </>
  );
  const rowStyle = [styles.row, { borderBottomColor: theme.colors.border }];

  if (!onPress) {
    return <View style={rowStyle}>{content}</View>;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label}${value ? `, ${value}` : ''}`}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, pressed ? styles.pressed : null]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 48,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  label: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    flexShrink: 1,
  },
  trailing: {
    maxWidth: '60%',
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  valueBlock: {
    flexShrink: 1,
    alignItems: 'flex-end',
  },
  value: {
    fontSize: 16,
    textAlign: 'right',
    flexShrink: 1,
  },
  hint: {
    fontSize: 13,
    textAlign: 'right',
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.68,
  },
});
