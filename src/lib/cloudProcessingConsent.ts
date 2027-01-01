import { showAlert } from './showAlert';

export type CloudProcessingKind = 'receipt' | 'copilot';

/** A user's explicit action is required before optional processors receive private data. */
export function requestCloudProcessingConsent(kind: CloudProcessingKind): Promise<boolean> {
  const receipt = kind === 'receipt';
  const title = receipt ? 'Allow cloud receipt scanning?' : 'Allow cloud AI assistant?';
  const message = receipt
    ? 'If on-device scanning is insufficient, your selected receipt image and extracted text (which may contain payment identifiers and amounts) may be sent to OCR.space and Groq via Split Your Trip. Choose On-device only to keep scanning local or enter details manually.'
    : 'Cloud AI uses Groq (and, if configured, Hugging Face or Wit.ai) to process your voice, messages and relevant trip, member, expense and balance context. On web, browser speech recognition may also process your audio. Your device address book is not sent as AI context. Choose Not now to use the regular trip and expense screens instead. This permission ends when you close the assistant.';
  return new Promise(resolve => {
    showAlert(title, message, [
      { text: receipt ? 'On-device only' : 'Not now', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Allow', onPress: () => resolve(true) },
    ]);
  });
}
