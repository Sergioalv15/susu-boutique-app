import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AlertButton = { text: string; style?: string; onPress?: () => void };

const platform = vi.hoisted(() => ({ OS: 'web' as string }));
const alertMock = vi.hoisted(() => vi.fn());

vi.mock('react-native', () => ({
  Platform: platform,
  Alert: { alert: alertMock },
}));

import { undoMovementSale } from './movementSaleUndo';

const confirmMessage = 'Deshacer venta\n\n¿Seguro que quieres deshacer esta venta? Se restaurará el stock y se eliminará el registro de la venta.';

describe('undoMovementSale', () => {
  let confirmSpy: ReturnType<typeof vi.fn>;
  let alertSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    platform.OS = 'web';
    alertMock.mockReset();
    confirmSpy = vi.fn();
    alertSpy = vi.fn();
    vi.stubGlobal('window', { confirm: confirmSpy, alert: alertSpy });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('on web asks with window.confirm and undoes the sale when accepted', async () => {
    confirmSpy.mockReturnValue(true);
    const undo = vi.fn().mockResolvedValue(undefined);
    const onDone = vi.fn();

    await undoMovementSale(42, undo, onDone);

    expect(confirmSpy).toHaveBeenCalledWith(confirmMessage);
    expect(undo).toHaveBeenCalledWith(42);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(alertMock).not.toHaveBeenCalled();
  });

  it('on web does nothing when the confirmation is cancelled', async () => {
    confirmSpy.mockReturnValue(false);
    const undo = vi.fn();
    const onDone = vi.fn();

    await undoMovementSale(42, undo, onDone);

    expect(undo).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('on web shows the failure with window.alert and does not refresh', async () => {
    confirmSpy.mockReturnValue(true);
    const undo = vi.fn().mockRejectedValue(new Error('La venta ya fue deshecha.'));
    const onDone = vi.fn();

    await undoMovementSale(42, undo, onDone);

    expect(alertSpy).toHaveBeenCalledWith('Error. La venta ya fue deshecha.');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('on native keeps the Alert dialog and undoes when "Deshacer" is pressed', async () => {
    platform.OS = 'ios';
    const undo = vi.fn().mockResolvedValue(undefined);
    const onDone = vi.fn();

    const pending = undoMovementSale(7, undo, onDone);
    expect(alertMock).toHaveBeenCalledTimes(1);
    const buttons = alertMock.mock.calls[0][2] as AlertButton[];
    expect(alertMock.mock.calls[0][0]).toBe('Deshacer venta');
    expect(buttons.map((button) => button.text)).toEqual(['Cancelar', 'Deshacer']);
    buttons[1].onPress?.();
    await pending;

    expect(undo).toHaveBeenCalledWith(7);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
