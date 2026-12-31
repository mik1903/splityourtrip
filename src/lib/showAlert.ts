import { Alert, Platform, type AlertButton } from 'react-native';

/**
 * Alert.alert, plus a browser dialog on web, where react-native-web's version is
 * empty and button callbacks never run. Browser dialogs offer OK and Cancel only,
 * so pass at most one button besides the `cancel` one.
 */
export function showAlert(title: string, message?: string, buttons?: AlertButton[]) {
  if (Platform.OS !== 'web') {
    Alert.alert(title, message, buttons);
    return;
  }
  const text = [title, message].filter(Boolean).join('\n\n');
  const cancel = buttons?.find(button => button.style === 'cancel');
  const action = buttons?.find(button => button.style !== 'cancel');
  if (!cancel) {
    window.alert(text);
    action?.onPress?.();
    return;
  }
  // The browser cannot rename its buttons, so say what OK does.
  const confirmed = window.confirm(action?.text ? `${text}\n\nOK: ${action.text}` : text);
  (confirmed ? action : cancel)?.onPress?.();
}
