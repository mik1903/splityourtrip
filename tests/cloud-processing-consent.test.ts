import { describe, expect, test, jest } from '@jest/globals';
import type { AlertButton } from 'react-native';

const prompts: Array<{ title: string; message?: string; buttons?: AlertButton[] }> = [];
jest.mock('../src/lib/showAlert', () => ({
  showAlert: (title: string, message?: string, buttons?: AlertButton[]) => prompts.push({ title, message, buttons }),
}));

import { requestCloudProcessingConsent } from '../src/lib/cloudProcessingConsent';

describe('Cloud processing permission', () => {
  test('receipt cloud processing is not approved by displaying the prompt', async () => {
    const result = requestCloudProcessingConsent('receipt');
    const prompt = prompts.pop()!;
    expect(prompt.message).toContain('OCR.space');
    expect(prompt.message).toContain('Groq');
    prompt.buttons?.find(b => b.style === 'cancel')?.onPress?.();
    await expect(result).resolves.toBe(false);
  });
  test('copilot consent requires its affirmative button and discloses providers', async () => {
    const result = requestCloudProcessingConsent('copilot');
    const prompt = prompts.pop()!;
    expect(prompt.message).toContain('Groq');
    expect(prompt.message).toContain('Hugging Face');
    expect(prompt.message).toContain('Wit.ai');
    prompt.buttons?.find(b => b.text === 'Allow')?.onPress?.();
    await expect(result).resolves.toBe(true);
  });
});
