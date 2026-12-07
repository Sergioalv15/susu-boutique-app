import { Alert, Platform } from 'react-native';

const confirmationTitle = 'Deshacer venta';
const confirmationMessage = '¿Seguro que quieres deshacer esta venta? Se restaurará el stock y se eliminará el registro de la venta.';
const failureTitle = 'Error';
const fallbackFailureMessage = 'No se pudo deshacer la venta.';

// react-native-web implements Alert.alert as a no-op, so web needs the browser dialogs.
function confirmSaleUndo(): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(typeof window !== 'undefined' && window.confirm(`${confirmationTitle}\n\n${confirmationMessage}`));
  }

  return new Promise((resolve) => {
    Alert.alert(confirmationTitle, confirmationMessage, [
      { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Deshacer', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

function showSaleUndoFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : fallbackFailureMessage;
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.alert(`${failureTitle}. ${message}`);
    return;
  }
  Alert.alert(failureTitle, message);
}

export async function undoMovementSale(
  saleId: number,
  undo: (saleId: number) => Promise<unknown>,
  onDone: () => void,
): Promise<void> {
  if (!(await confirmSaleUndo())) return;
  try {
    await undo(saleId);
  } catch (error) {
    showSaleUndoFailure(error);
    return;
  }
  onDone();
}
