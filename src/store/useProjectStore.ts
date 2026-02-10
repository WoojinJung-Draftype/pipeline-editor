import { create } from 'zustand';

const PROJECT_DIR_KEY = 'pipeline-editor-project-dir';

interface ProjectState {
  activeProjectId: string | null;
  terminalOpen: boolean;
  projectDir: string;
  setActiveProject: (id: string | null) => void;
  toggleTerminal: () => void;
  setTerminalOpen: (open: boolean) => void;
  setProjectDir: (dir: string) => void;
}

const useProjectStore = create<ProjectState>((set) => ({
  activeProjectId: null,
  terminalOpen: false,
  projectDir: localStorage.getItem(PROJECT_DIR_KEY) || '',
  setActiveProject: (id) => set({ activeProjectId: id, terminalOpen: id ? true : false }),
  toggleTerminal: () => set((s) => ({ terminalOpen: !s.terminalOpen })),
  setTerminalOpen: (open) => set({ terminalOpen: open }),
  setProjectDir: (dir) => {
    localStorage.setItem(PROJECT_DIR_KEY, dir);
    set({ projectDir: dir });
  },
}));

export default useProjectStore;
