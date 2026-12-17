jest.mock('expo-file-system/legacy', () => ({
  uploadAsync: jest.fn(),
  getInfoAsync: jest.fn(),
}));
