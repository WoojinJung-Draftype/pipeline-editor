import { create } from 'zustand';
import type { StepByStepStatus, StepFeedback } from '../types';

interface StepExecutionState {
  enabled: boolean;
  status: StepByStepStatus;
  currentStepIndex: number;
  completedOutputs: Record<number, string[]>;
  feedbackHistory: StepFeedback[];
  pendingFeedback: string;
  modifiedPrompts: Record<string, string>;

  setEnabled: (enabled: boolean) => void;
  startExecution: () => void;
  pauseAtStep: (stepIndex: number, outputs: string[]) => void;
  resumeExecution: () => void;
  stopExecution: () => void;
  addFeedback: (stepIndex: number, text: string) => void;
  setPendingFeedback: (text: string) => void;
  setModifiedPrompt: (nodeId: string, prompt: string) => void;
  clearModifiedPrompt: (nodeId: string) => void;
  storeStepOutputs: (stepIndex: number, outputs: string[]) => void;
  reset: () => void;
}

const useStepExecutionStore = create<StepExecutionState>((set, get) => ({
  enabled: false,
  status: 'idle',
  currentStepIndex: -1,
  completedOutputs: {},
  feedbackHistory: [],
  pendingFeedback: '',
  modifiedPrompts: {},

  setEnabled: (enabled) => set({ enabled }),

  startExecution: () => set({
    status: 'running',
    currentStepIndex: 0,
    completedOutputs: {},
    feedbackHistory: [],
    pendingFeedback: '',
    modifiedPrompts: {},
  }),

  pauseAtStep: (stepIndex, outputs) => set((state) => ({
    status: 'paused',
    currentStepIndex: stepIndex,
    completedOutputs: { ...state.completedOutputs, [stepIndex]: outputs },
  })),

  resumeExecution: () => set({ status: 'running', pendingFeedback: '' }),

  stopExecution: () => set({ status: 'stopped' }),

  addFeedback: (stepIndex, text) => set((state) => ({
    feedbackHistory: [
      ...state.feedbackHistory,
      { stepIndex, text, timestamp: Date.now() },
    ],
    pendingFeedback: '',
  })),

  setPendingFeedback: (text) => set({ pendingFeedback: text }),

  setModifiedPrompt: (nodeId, prompt) => set((state) => ({
    modifiedPrompts: { ...state.modifiedPrompts, [nodeId]: prompt },
  })),

  clearModifiedPrompt: (nodeId) => set((state) => {
    const { [nodeId]: _, ...rest } = state.modifiedPrompts;
    return { modifiedPrompts: rest };
  }),

  storeStepOutputs: (stepIndex, outputs) => set((state) => ({
    completedOutputs: { ...state.completedOutputs, [stepIndex]: outputs },
  })),

  reset: () => set({
    status: 'idle',
    currentStepIndex: -1,
    completedOutputs: {},
    feedbackHistory: [],
    pendingFeedback: '',
    modifiedPrompts: {},
  }),
}));

export default useStepExecutionStore;
