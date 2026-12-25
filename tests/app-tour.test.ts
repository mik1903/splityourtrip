const mockStore = new Map<string, string>();

jest.mock('../src/lib/storage', () => ({
  AppStorage: {
    getItem: jest.fn(async (key: string) => mockStore.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStore.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStore.delete(key);
    }),
  },
}));

import { APP_TOUR_STEPS } from '../src/features/onboarding/tourSteps';
import {
  APP_TOUR_COMPLETED_KEY,
  useAppTourStore,
} from '../src/features/onboarding/useAppTourStore';

describe('App Tour Stepper', () => {
  beforeEach(() => {
    mockStore.clear();
    useAppTourStore.setState({
      visible: false,
      currentStep: 0,
      hasCompletedTour: false,
      isHydrated: false,
      hydratedForUser: null,
    });
  });

  test('defines unique, well-formed steps covering core app features', () => {
    expect(APP_TOUR_STEPS.length).toBeGreaterThanOrEqual(8);

    const ids = new Set(APP_TOUR_STEPS.map(s => s.id));
    expect(ids.size).toBe(APP_TOUR_STEPS.length);

    for (const step of APP_TOUR_STEPS) {
      expect(step.badge.trim().length).toBeGreaterThan(0);
      expect(step.title.trim().length).toBeGreaterThan(0);
      expect(step.subtitle.trim().length).toBeGreaterThan(0);
      expect(step.description.trim().length).toBeGreaterThan(20);
      expect(step.tip.trim().length).toBeGreaterThan(0);
      expect(step.highlights.length).toBe(3);
      for (const h of step.highlights) {
        expect(h.title.trim().length).toBeGreaterThan(0);
        expect(h.detail.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('auto-opens once for new signed-in users and stays hidden after completion', async () => {
    await useAppTourStore.getState().hydrateTour('user-123');
    expect(useAppTourStore.getState().visible).toBe(true);
    expect(useAppTourStore.getState().hasCompletedTour).toBe(false);

    await useAppTourStore.getState().completeTour();
    expect(useAppTourStore.getState().visible).toBe(false);
    expect(useAppTourStore.getState().hasCompletedTour).toBe(true);
    expect(mockStore.get(APP_TOUR_COMPLETED_KEY)).toBe('true');

    useAppTourStore.setState({ isHydrated: false, visible: false });
    await useAppTourStore.getState().hydrateTour('user-123');
    expect(useAppTourStore.getState().visible).toBe(false);
    expect(useAppTourStore.getState().hasCompletedTour).toBe(true);
  });

  test('does not auto-open when signed out', async () => {
    await useAppTourStore.getState().hydrateTour(null);
    expect(useAppTourStore.getState().visible).toBe(false);
    expect(useAppTourStore.getState().isHydrated).toBe(true);
  });

  test('supports next, prev, goToStep clamping, and completing on final next', async () => {
    useAppTourStore.getState().openTour(0);
    expect(useAppTourStore.getState().currentStep).toBe(0);

    // prev on first step stays at 0
    useAppTourStore.getState().prevStep();
    expect(useAppTourStore.getState().currentStep).toBe(0);

    await useAppTourStore.getState().nextStep();
    expect(useAppTourStore.getState().currentStep).toBe(1);

    useAppTourStore.getState().goToStep(999);
    expect(useAppTourStore.getState().currentStep).toBe(APP_TOUR_STEPS.length - 1);

    useAppTourStore.getState().goToStep(-5);
    expect(useAppTourStore.getState().currentStep).toBe(0);

    useAppTourStore.getState().goToStep(APP_TOUR_STEPS.length - 1);
    await useAppTourStore.getState().nextStep();
    expect(useAppTourStore.getState().visible).toBe(false);
    expect(useAppTourStore.getState().hasCompletedTour).toBe(true);
  });

  test('skip persists completion and resets step index', async () => {
    useAppTourStore.getState().openTour(3);
    expect(useAppTourStore.getState().visible).toBe(true);
    expect(useAppTourStore.getState().currentStep).toBe(3);

    await useAppTourStore.getState().skipTour();
    expect(useAppTourStore.getState().visible).toBe(false);
    expect(useAppTourStore.getState().currentStep).toBe(0);
    expect(useAppTourStore.getState().hasCompletedTour).toBe(true);
    expect(mockStore.get(APP_TOUR_COMPLETED_KEY)).toBe('true');
  });

  test('resetTour clears completion flag for replay testing', async () => {
    await useAppTourStore.getState().skipTour();
    expect(mockStore.get(APP_TOUR_COMPLETED_KEY)).toBe('true');

    await useAppTourStore.getState().resetTour();
    expect(useAppTourStore.getState().hasCompletedTour).toBe(false);
    expect(mockStore.has(APP_TOUR_COMPLETED_KEY)).toBe(false);
  });
});
