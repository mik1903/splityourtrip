import { create } from 'zustand';
import { AppStorage } from '../../lib/storage';
import { APP_TOUR_STEPS } from './tourSteps';

export const APP_TOUR_COMPLETED_KEY = '@splityourtrip_app_tour_completed';

interface AppTourState {
  visible: boolean;
  currentStep: number;
  hasCompletedTour: boolean;
  isHydrated: boolean;
  hydratedForUser: string | null;
  hydrateTour: (userId?: string | null) => Promise<void>;
  openTour: (startIndex?: number) => void;
  closeTour: () => void;
  nextStep: () => Promise<void>;
  prevStep: () => void;
  goToStep: (index: number) => void;
  skipTour: () => Promise<void>;
  completeTour: () => Promise<void>;
  resetTour: () => Promise<void>;
}

const clampStep = (index: number): number =>
  Math.max(0, Math.min(APP_TOUR_STEPS.length - 1, index));

const persistCompleted = async () => {
  try {
    await AppStorage.setItem(APP_TOUR_COMPLETED_KEY, 'true');
  } catch {
    // Non-fatal persistence error
  }
};

export const useAppTourStore = create<AppTourState>((set, get) => ({
  visible: false,
  currentStep: 0,
  hasCompletedTour: false,
  isHydrated: false,
  hydratedForUser: null,

  hydrateTour: async (userId?: string | null) => {
    const normalizedUser = userId || null;
    if (!normalizedUser) {
      set({
        isHydrated: true,
        hydratedForUser: null,
        hasCompletedTour: false,
        visible: false,
      });
      return;
    }

    const saved = await AppStorage.getItem(APP_TOUR_COMPLETED_KEY);
    const completed = saved === 'true';

    // Only auto-open if user hasn't manually opened it during this call
    set(state => ({
      isHydrated: true,
      hydratedForUser: normalizedUser,
      hasCompletedTour: completed,
      visible: state.visible ? true : !completed,
      currentStep: state.visible ? state.currentStep : 0,
    }));
  },

  openTour: (startIndex = 0) => {
    set({
      visible: true,
      currentStep: clampStep(startIndex),
    });
  },

  closeTour: () => {
    set({ visible: false });
  },

  nextStep: async () => {
    const { currentStep } = get();
    if (currentStep >= APP_TOUR_STEPS.length - 1) {
      await get().completeTour();
      return;
    }
    set({ currentStep: currentStep + 1 });
  },

  prevStep: () => {
    const { currentStep } = get();
    if (currentStep > 0) {
      set({ currentStep: currentStep - 1 });
    }
  },

  goToStep: (index: number) => {
    set({ currentStep: clampStep(index) });
  },

  skipTour: async () => {
    set({ visible: false, hasCompletedTour: true, currentStep: 0 });
    await persistCompleted();
  },

  completeTour: async () => {
    set({ visible: false, hasCompletedTour: true, currentStep: 0 });
    await persistCompleted();
  },

  resetTour: async () => {
    set({ hasCompletedTour: false, currentStep: 0 });
    try {
      await AppStorage.removeItem(APP_TOUR_COMPLETED_KEY);
    } catch {
      // Non-fatal
    }
  },
}));
