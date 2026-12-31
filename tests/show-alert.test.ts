import { beforeEach, expect, jest, test } from '@jest/globals';
import { Alert, Platform } from 'react-native';
import { showAlert } from '../src/lib/showAlert';

jest.mock('react-native', () => ({ Platform: { OS: 'web' }, Alert: { alert: jest.fn() } }));

const browser = { alert: jest.fn(), confirm: jest.fn<(text: string) => boolean>() };
const onCancel = jest.fn();
const onDelete = jest.fn();
const buttons = [
  { text: 'Cancel', style: 'cancel' as const, onPress: onCancel },
  { text: 'Delete', style: 'destructive' as const, onPress: onDelete },
];

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'web';
  (globalThis as any).window = browser;
});

test('web runs the action once, only after the browser dialog is accepted', () => {
  browser.confirm.mockReturnValue(true);
  showAlert('Delete Bill', 'Are you sure?', buttons);
  expect(browser.confirm).toHaveBeenCalledWith('Delete Bill\n\nAre you sure?\n\nOK: Delete');
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onCancel).not.toHaveBeenCalled();
});

test('web cancellation never runs the action', () => {
  browser.confirm.mockReturnValue(false);
  showAlert('Delete Bill', 'Are you sure?', buttons);
  expect(onDelete).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('web shows plain notices without asking for a choice', () => {
  showAlert('Error', 'Could not delete bill.');
  expect(browser.alert).toHaveBeenCalledWith('Error\n\nCould not delete bill.');
  expect(browser.confirm).not.toHaveBeenCalled();
});

test.each(['android', 'ios'] as const)('%s keeps the native alert and its buttons', os => {
  Platform.OS = os;
  showAlert('Delete Bill', 'Are you sure?', buttons);
  expect(Alert.alert).toHaveBeenCalledWith('Delete Bill', 'Are you sure?', buttons);
  expect(browser.confirm).not.toHaveBeenCalled();
  expect(browser.alert).not.toHaveBeenCalled();
});
