import { useState, useRef, useCallback, useEffect } from 'react';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { analyzeGraph } from '../utils/graphAnalyzer';
import { exportToPrompt } from '../utils/exportPrompt';
import { simulateExecution, simulateStepByStep, createInitialState, createStepController, type ExecutionState, type StepStatus, type StepController } from '../utils/executionEngine';
import { generateMermaidDiagram, generateClaudeCodeScript, generateRunnableScript, generateStepPrompt } from '../utils/generateExecutionCode';
import { shouldAutoSkipStep } from '../utils/graphAnalyzer';
import useStepExecutionStore from '../store/useStepExecutionStore';
import StepReviewPanel from './StepReviewPanel';
import useFlowStore from '../store/useFlowStore';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { Project, ExecutionHistory, AgentNodeData } from '../types';
import useProjectStore from '../store/useProjectStore';
import { appendOutput, getBuffer, clearBuffer, subscribeOutput } from '../store/useTerminalBufferStore';

interface ProjectManagerProps {
  open: boolean;
  onClose: () => void;
}

interface TermRef {
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
  container: HTMLDivElement | null;
}

export default function ProjectManager({ open, onClose }: ProjectManagerProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [permissionModes, setPermissionModes] = useState<Record<string, 'manual' | 'safe-auto' | 'full-auto'>>(() => {
    try {
      return JSON.parse(localStorage.getItem('pipeline-editor-perm-modes') || '{}');
    } catch { return {}; }
  });

  useEffect(() => {
    localStorage.setItem('pipeline-editor-perm-modes', JSON.stringify(permissionModes));
  }, [permissionModes]);

  const [isGenerating, setIsGenerating] = useState(false);
  const [genMode, setGenMode] = useState<'minimal' | 'comprehensive'>('comprehensive');
  const [detailTab, setDetailTab] = useState<'interactive' | 'simulation' | 'pipeline'>('interactive');
  const [simState, setSimState] = useState<ExecutionState | null>(null);
  const simAbortRef = useRef<AbortController | null>(null);
  const stepStore = useStepExecutionStore();
  const stepControllerRef = useRef<StepController | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<{ step: number; agent: number } | null>(null);
  const [codeView, setCodeView] = useState<'prompt' | 'code' | 'mermaid' | 'script'>('prompt');
  const [copied, setCopied] = useState(false);

  const { getSavedPipelines, getProjects, saveProject, deleteProject, updateProject } = useLocalStorage();
  const { setProjectDir: setSharedProjectDir } = useProjectStore();
  const { nodes: canvasNodes, edges: canvasEdges, loadPreset } = useFlowStore();

  const termRefs = useRef<Map<string, TermRef>>(new Map());

  // Refresh projects on open
  useEffect(() => {
    if (open) {
      const prjs = getProjects();
      setProjects(prjs);
      // Sync selected project's path to shared store
      if (selectedProjectId) {
        const sel = prjs.find(p => p.id === selectedProjectId);
        if (sel?.path) setSharedProjectDir(sel.path);
      }
    }
  }, [open, getProjects, selectedProjectId, setSharedProjectDir]);

  const refreshProjects = useCallback(() => {
    setProjects(getProjects());
  }, [getProjects]);

  const selectedProject = projects.find(p => p.id === selectedProjectId) || null;
  const savedPipelines = getSavedPipelines();

  // --- Project management ---

  const addProject = useCallback(() => {
    const newProject: Project = {
      id: `proj_${Date.now()}`,
      name: '새 프로젝트',
      path: '',
      pipelineId: '',
      pipelineName: '',
      status: 'idle',
      progress: '',
      memo: '',
      history: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    saveProject(newProject);
    refreshProjects();
    setSelectedProjectId(newProject.id);
  }, [saveProject, refreshProjects]);

  const handleDeleteProject = useCallback((id: string) => {
    const ref = termRefs.current.get(id);
    if (ref) {
      if (ref.ws) { (ref.ws as any)._intentionalClose = true; ref.ws.close(); }
      ref.term.dispose();
      termRefs.current.delete(id);
    }
    deleteProject(id);
    refreshProjects();
    if (selectedProjectId === id) {
      setSelectedProjectId(null);
    }
  }, [deleteProject, refreshProjects, selectedProjectId]);

  const handleUpdateProject = useCallback((id: string, updates: Partial<Project>) => {
    updateProject(id, updates);
    refreshProjects();
  }, [updateProject, refreshProjects]);

  // --- Execution ---

  const startInteractiveSession = useCallback((project: Project, customPrompt?: string) => {
    if (!project.path.trim()) return;

    const mode = permissionModes[project.id] || 'manual';
    const ref = termRefs.current.get(project.id);
    if (!ref) return;

    const { term } = ref;

    // Clean up previous session
    if (ref.ws) { (ref.ws as any)._intentionalClose = true; ref.ws.close(); }
    term.clear();
    clearBuffer(project.id);
    if (customPrompt) {
      term.writeln(`\x1b[32m[시작]\x1b[0m 요청 실행 중...`);
      term.writeln(`\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n`);
      appendOutput(project.id, '\x1b[32m[시작]\x1b[0m 요청 실행 중...\r\n', 'projmgr');
      appendOutput(project.id, `\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n\r\n`, 'projmgr');
    } else {
      term.writeln(`\x1b[32m[대화형 세션]\x1b[0m Claude Code 대화형 모드`);
      term.writeln(`\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n`);
      appendOutput(project.id, '\x1b[32m[대화형 세션]\x1b[0m Claude Code 대화형 모드\r\n', 'projmgr');
      appendOutput(project.id, `\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n\r\n`, 'projmgr');
    }

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal`);
    ref.ws = ws;

    ws.onopen = () => {
      handleUpdateProject(project.id, { status: 'running' });
      const msg: any = {
        type: 'start',
        sessionId: project.id,
        projectDir: project.path.trim(),
        permissionMode: mode,
        cols: term.cols,
        rows: term.rows,
      };
      if (customPrompt) {
        msg.prompt = customPrompt;
      }
      ws.send(JSON.stringify(msg));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'output') {
          term.write(msg.data);
          appendOutput(project.id, msg.data, 'projmgr');
        } else if (msg.type === 'exit') {
          const exitCode = msg.code ?? 0;
          term.writeln(`\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}`);
          appendOutput(project.id, `\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}\r\n`, 'projmgr');
          const historyEntry: ExecutionHistory = {
            id: `hist_${Date.now()}`,
            pipelineId: project.pipelineId,
            pipelineName: customPrompt ? '사용자 요청' : '대화형 세션',
            timestamp: Date.now(),
            status: exitCode === 0 ? 'completed' : 'error',
            exitCode,
            prompt: customPrompt || '',
          };
          const currentProjects = getProjects();
          const current = currentProjects.find(p => p.id === project.id);
          handleUpdateProject(project.id, {
            status: exitCode === 0 ? 'completed' : 'error',
            history: [...(current?.history || project.history), historyEntry],
          });
        } else if (msg.type === 'error') {
          term.writeln(`\r\n\x1b[31m[오류]\x1b[0m ${msg.data}`);
          appendOutput(project.id, `\r\n\x1b[31m[오류]\x1b[0m ${msg.data}\r\n`, 'projmgr');
          handleUpdateProject(project.id, { status: 'error' });
        }
      } catch { /* ignore parse errors */ }
    };

    ws.onerror = () => {
      term.writeln('\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패');
      appendOutput(project.id, '\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패\r\n', 'projmgr');
      handleUpdateProject(project.id, { status: 'error' });
    };

    ws.onclose = () => {
      if ((ws as any)._intentionalClose) return;
      const currentProjects = getProjects();
      const current = currentProjects.find(p => p.id === project.id);
      if (current && current.status === 'running') {
        handleUpdateProject(project.id, { status: 'error' });
      }
    };

    // Forward keyboard input & resize
    const inputDisp = term.onData(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });
    const resizeDisp = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });
    ws.addEventListener('close', () => {
      inputDisp.dispose();
      resizeDisp.dispose();
    }, { once: true });
  }, [getProjects, handleUpdateProject, permissionModes]);

  const executeProject = useCallback((project: Project) => {
    let steps;
    if (project.pipelineId === '__canvas__') {
      if (canvasNodes.length === 0) return;
      steps = analyzeGraph(canvasNodes, canvasEdges);
    } else {
      const pipeline = getSavedPipelines().find(p => p.id === project.pipelineId);
      if (!pipeline) return;
      steps = analyzeGraph(pipeline.nodes, pipeline.edges);
    }
    if (!project.path.trim()) return;

    const prompt = exportToPrompt(steps, project.pipelineName || project.name);
    const mode = permissionModes[project.id] || 'manual';

    const ref = termRefs.current.get(project.id);
    if (!ref) return;

    const { term } = ref;

    // Clean up previous session
    if (ref.ws) { (ref.ws as any)._intentionalClose = true; ref.ws.close(); }
    term.clear();
    clearBuffer(project.id);
    term.writeln(`\x1b[32m[시작]\x1b[0m ${project.pipelineName || project.name} 실행 중...`);
    term.writeln(`\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n`);
    appendOutput(project.id, `\x1b[32m[시작]\x1b[0m ${project.pipelineName || project.name} 실행 중...\r\n`, 'projmgr');
    appendOutput(project.id, `\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n\r\n`, 'projmgr');

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal`);
    ref.ws = ws;

    ws.onopen = () => {
      handleUpdateProject(project.id, { status: 'running' });
      ws.send(JSON.stringify({
        type: 'start',
        sessionId: project.id,
        projectDir: project.path.trim(),
        prompt,
        permissionMode: mode,
        cols: term.cols,
        rows: term.rows,
      }));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'output') {
          term.write(msg.data);
          appendOutput(project.id, msg.data, 'projmgr');
        } else if (msg.type === 'exit') {
          const exitCode = msg.code ?? 0;
          term.writeln(`\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}`);
          appendOutput(project.id, `\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}\r\n`, 'projmgr');
          const historyEntry: ExecutionHistory = {
            id: `hist_${Date.now()}`,
            pipelineId: project.pipelineId,
            pipelineName: project.pipelineName,
            timestamp: Date.now(),
            status: exitCode === 0 ? 'completed' : 'error',
            exitCode,
            prompt,
          };
          const currentProjects = getProjects();
          const current = currentProjects.find(p => p.id === project.id);
          handleUpdateProject(project.id, {
            status: exitCode === 0 ? 'completed' : 'error',
            history: [...(current?.history || project.history), historyEntry],
          });
        } else if (msg.type === 'error') {
          term.writeln(`\r\n\x1b[31m[오류]\x1b[0m ${msg.data}`);
          appendOutput(project.id, `\r\n\x1b[31m[오류]\x1b[0m ${msg.data}\r\n`, 'projmgr');
          handleUpdateProject(project.id, { status: 'error' });
        }
      } catch { /* ignore parse errors */ }
    };

    ws.onerror = () => {
      term.writeln('\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패');
      appendOutput(project.id, '\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패\r\n', 'projmgr');
      handleUpdateProject(project.id, { status: 'error' });
    };

    ws.onclose = () => {
      if ((ws as any)._intentionalClose) return;
      // If still running when closed unexpectedly, mark as error
      const currentProjects = getProjects();
      const current = currentProjects.find(p => p.id === project.id);
      if (current && current.status === 'running') {
        handleUpdateProject(project.id, { status: 'error' });
      }
    };

    // Forward keyboard input & resize
    const inputDisp = term.onData(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });
    const resizeDisp = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });
    ws.addEventListener('close', () => {
      inputDisp.dispose();
      resizeDisp.dispose();
    }, { once: true });
  }, [canvasNodes, canvasEdges, getSavedPipelines, getProjects, handleUpdateProject, permissionModes]);

  const stopSession = useCallback((project: Project) => {
    const ref = termRefs.current.get(project.id);
    if (ref?.ws) {
      (ref.ws as any)._intentionalClose = true;
      ref.ws.close();
      ref.term.writeln('\r\n\x1b[33m[중지]\x1b[0m 사용자가 세션을 중지했습니다.');
      appendOutput(project.id, '\r\n\x1b[33m[중지]\x1b[0m 사용자가 세션을 중지했습니다.\r\n', 'projmgr');
      handleUpdateProject(project.id, { status: 'idle' });
    }
  }, [handleUpdateProject]);

  const executeAll = useCallback(() => {
    const currentProjects = getProjects();
    currentProjects.forEach(p => {
      if (p.pipelineId && p.path.trim() && p.status !== 'running') {
        executeProject(p);
      }
    });
  }, [getProjects, executeProject]);

  const generatePipelineFromPrompt = useCallback(async () => {
    if (!promptInput.trim() || isGenerating) return;

    setIsGenerating(true);
    if (selectedProject) handleUpdateProject(selectedProject.id, { status: 'generating' });
    try {
      const res = await fetch('/api/generate-pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: promptInput.trim(), mode: genMode }),
      });

      if (!res.ok) throw new Error('Pipeline 생성 실패');

      const pipeline = await res.json();
      if (pipeline.error) throw new Error(pipeline.error);

      // Load generated pipeline onto canvas
      loadPreset(pipeline);

      // Update project to use canvas pipeline + save nodes/edges
      if (selectedProject) {
        const currentNodes = useFlowStore.getState().nodes;
        const currentEdges = useFlowStore.getState().edges;
        handleUpdateProject(selectedProject.id, {
          pipelineId: '__canvas__',
          pipelineName: pipeline.name || promptInput.trim().slice(0, 30),
          canvasNodes: JSON.parse(JSON.stringify(currentNodes)),
          canvasEdges: JSON.parse(JSON.stringify(currentEdges)),
        });
      }

      // Write success message to terminal
      const ref = selectedProject ? termRefs.current.get(selectedProject.id) : null;
      if (ref) {
        ref.term.writeln(`\x1b[32m[Pipeline 생성 완료]\x1b[0m ${pipeline.name || 'Generated Pipeline'}`);
        ref.term.writeln(`\x1b[90m노드: ${pipeline.nodes?.length || 0}개, 엣지: ${pipeline.edges?.length || 0}개\x1b[0m`);
        ref.term.writeln(`\x1b[90m캔버스에 로드되었습니다. "Pipeline" 버튼으로 실행하세요.\x1b[0m\r\n`);
        appendOutput(selectedProject.id, `\x1b[32m[Pipeline 생성 완료]\x1b[0m ${pipeline.name || 'Generated Pipeline'}\r\n`, 'projmgr');
      }

      setPromptInput('');
      if (selectedProject) handleUpdateProject(selectedProject.id, { status: 'idle' });
    } catch (err) {
      if (selectedProject) handleUpdateProject(selectedProject.id, { status: 'error' });
      const ref = selectedProject ? termRefs.current.get(selectedProject.id) : null;
      if (ref) {
        ref.term.writeln(`\x1b[31m[오류]\x1b[0m Pipeline 생성 실패: ${err instanceof Error ? err.message : 'Unknown error'}`);
        appendOutput(selectedProject.id, `\x1b[31m[오류]\x1b[0m Pipeline 생성 실패: ${err instanceof Error ? err.message : 'Unknown error'}\r\n`, 'projmgr');
      }
    } finally {
      setIsGenerating(false);
    }
  }, [promptInput, isGenerating, loadPreset, selectedProject, handleUpdateProject]);

  // --- Simulation ---
  const steps = analyzeGraph(canvasNodes, canvasEdges);

  const handleSimRun = useCallback(() => {
    if (simAbortRef.current) simAbortRef.current.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    setSimState(createInitialState(steps));
    simulateExecution(steps, (state) => setSimState({ ...state }), controller.signal);
  }, [steps]);

  const handleSimStop = useCallback(() => {
    simAbortRef.current?.abort();
    setSimState((prev) => prev ? { ...prev, isRunning: false } : null);
  }, []);

  const handleRunStepByStep = useCallback(() => {
    if (simAbortRef.current) simAbortRef.current.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;

    const stepController = createStepController();
    stepControllerRef.current = stepController;

    setSimState(createInitialState(steps));
    stepStore.startExecution();

    simulateStepByStep(
      steps,
      (state) => setSimState({ ...state }),
      stepController,
      {
        onStepComplete: (stepIndex, outputs) => {
          stepStore.pauseAtStep(stepIndex, outputs);
        },
        shouldAutoSkip: (stepIndex) => shouldAutoSkipStep(stepIndex, steps, canvasEdges),
        getFeedback: (stepIndex) => {
          const fb = stepStore.feedbackHistory.find((f) => f.stepIndex === stepIndex);
          return fb?.text;
        },
        getModifiedPrompts: () => stepStore.modifiedPrompts,
      },
      controller.signal
    ).then(() => {
      stepStore.reset();
    });
  }, [steps, canvasEdges, stepStore]);

  const handleStepContinue = useCallback(() => {
    stepStore.resumeExecution();
    stepControllerRef.current?.resume();
  }, [stepStore]);

  const handleStepContinueWithFeedback = useCallback((feedback: string) => {
    stepStore.addFeedback(stepStore.currentStepIndex, feedback);
    stepStore.resumeExecution();
    stepControllerRef.current?.resume();
  }, [stepStore]);

  const handleStepStop = useCallback(() => {
    stepStore.stopExecution();
    stepControllerRef.current?.stop();
    simAbortRef.current?.abort();
    setSimState((prev) => prev ? { ...prev, isRunning: false } : null);
    setTimeout(() => stepStore.reset(), 100);
  }, [stepStore]);

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // --- Terminal initialization ---

  useEffect(() => {
    if (!open || !selectedProjectId) return;

    const containerId = `project-term-${selectedProjectId}`;
    const container = document.getElementById(containerId) as HTMLDivElement | null;
    if (!container) return;

    let ref = termRefs.current.get(selectedProjectId);
    if (ref) {
      requestAnimationFrame(() => ref!.fit.fit());
      return;
    }

    requestAnimationFrame(() => {
      const el = document.getElementById(containerId) as HTMLDivElement | null;
      if (!el) return;
      if (termRefs.current.has(selectedProjectId)) {
        termRefs.current.get(selectedProjectId)!.fit.fit();
        return;
      }

      const term = new Terminal({
        theme: {
          background: '#0f172a',
          foreground: '#cbd5e1',
          cursor: '#818cf8',
          selectionBackground: '#334155',
        },
        fontFamily: '"Fira Code", "Cascadia Code", Menlo, monospace',
        fontSize: 12,
        cursorBlink: true,
        convertEol: true,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      fit.fit();
      // Replay persisted buffer
      const savedBuffer = getBuffer(selectedProjectId);
      if (savedBuffer) {
        term.write(savedBuffer);
      } else {
        term.writeln('\x1b[90m요청을 입력하거나 대화형 세션을 시작하세요.\x1b[0m');
      }

      termRefs.current.set(selectedProjectId, { term, fit, ws: null, container: el });
    });
  }, [open, selectedProjectId]);

  // Resize handler
  useEffect(() => {
    const handleResize = () => {
      if (selectedProjectId) {
        termRefs.current.get(selectedProjectId)?.fit.fit();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [selectedProjectId]);

  // Subscribe to shared buffer output from RunPanel
  useEffect(() => {
    if (!selectedProjectId) return;
    const unsub = subscribeOutput(selectedProjectId, (data, sourceId) => {
      if (sourceId === 'projmgr') return; // skip own writes
      const ref = termRefs.current.get(selectedProjectId);
      if (ref) {
        ref.term.write(data);
      }
    });
    return unsub;
  }, [selectedProjectId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      termRefs.current.forEach(ref => {
        if (ref.ws) { (ref.ws as any)._intentionalClose = true; ref.ws.close(); }
        ref.term.dispose();
      });
      termRefs.current.clear();
    };
  }, []);

  // --- Status helpers ---

  const statusInfo = (status: Project['status']): { icon: React.ReactNode; label: string; color: string } => {
    switch (status) {
      case 'idle': return { icon: <span className="text-slate-500">&#9675;</span>, label: '대기', color: 'text-slate-500' };
      case 'generating': return { icon: <div className="w-3 h-3 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />, label: 'Pipeline 생성 중', color: 'text-amber-400' };
      case 'running': return { icon: <div className="w-3 h-3 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />, label: '실행 중', color: 'text-blue-400' };
      case 'paused': return { icon: <span className="text-amber-400">&#9646;&#9646;</span>, label: '일시정지', color: 'text-amber-400' };
      case 'completed': return { icon: <span className="text-green-400">&#10003;</span>, label: '완료', color: 'text-green-400' };
      case 'error': return { icon: <span className="text-red-400">&#10007;</span>, label: '오류', color: 'text-red-400' };
    }
  };

  const shortenPath = (p: string) => {
    if (!p) return '';
    const parts = p.split('/').filter(Boolean);
    if (parts.length <= 2) return p;
    return `.../${parts.slice(-2).join('/')}`;
  };

  // --- Derived ---

  const isBusy = (s: Project['status']) => s === 'running' || s === 'generating';
  const anyRunning = projects.some(p => isBusy(p.status));
  const runningCount = projects.filter(p => isBusy(p.status)).length;
  const canExecuteAll = projects.some(p => p.pipelineId && p.path.trim() && !isBusy(p.status));
  const totalAgents = steps.reduce((sum, s) => sum + s.agents.length, 0);
  const completedAgents = simState?.steps.reduce(
    (sum, s) => sum + s.agents.filter((a) => a.status === 'completed').length, 0
  ) ?? 0;
  const codeOutput = generateClaudeCodeScript(steps, selectedProject?.name || '');
  const scriptOutput = generateRunnableScript(steps, selectedProject?.name || '');

  // --- Render ---

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
      style={{ display: open ? undefined : 'none' }}
    >
      <div
        className="w-[900px] max-h-[85vh] bg-[#1e293b] border border-slate-700 rounded-xl shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-700">
          <div className="flex items-center gap-3">
            <svg className="w-4 h-4 text-cyan-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
            </svg>
            <h2 className="text-sm font-bold text-slate-200">Project Manager</h2>
            <span className="text-[10px] text-slate-500">
              {projects.length}개 프로젝트
              {anyRunning && ` / ${runningCount}개 실행 중`}
            </span>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition-colors">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden" style={{ minHeight: 0 }}>
          {/* Left panel: project list */}
          <div className="w-[260px] border-r border-slate-700 flex flex-col">
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {projects.map(project => (
                <div
                  key={project.id}
                  className={`group rounded-lg border p-2.5 cursor-pointer transition-colors ${
                    selectedProjectId === project.id
                      ? 'ring-1 ring-indigo-500/40 bg-slate-700/30 border-indigo-500/50'
                      : 'border-slate-700 bg-slate-800/50 hover:border-slate-600'
                  }`}
                  onClick={() => {
                    setSelectedProjectId(project.id);
                    if (project.path) setSharedProjectDir(project.path);
                  }}
                >
                  {/* Name + delete */}
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold text-slate-200 truncate">{project.name}</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteProject(project.id);
                      }}
                      disabled={project.status === 'running'}
                      className="text-slate-600 hover:text-red-400 transition-colors opacity-0 group-hover:opacity-100 disabled:opacity-40"
                      title="프로젝트 삭제"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>

                  {/* Status + path */}
                  <div className="flex items-center gap-1.5 mb-0.5">
                    {statusInfo(project.status).icon}
                    <span className={`text-[10px] ${statusInfo(project.status).color} font-medium`}>
                      {statusInfo(project.status).label}
                    </span>
                    <span className="text-[10px] text-slate-500">|</span>
                    <span className="text-[10px] text-slate-400 truncate font-mono">
                      {shortenPath(project.path) || '경로 미설정'}
                    </span>
                  </div>

                  {/* Pipeline name */}
                  {project.pipelineName && (
                    <div className="text-[10px] text-indigo-400/70 truncate mb-0.5">
                      {project.pipelineName}
                    </div>
                  )}

                  {/* Progress */}
                  {project.progress && (
                    <div className="text-[10px] text-slate-500 truncate">
                      {project.progress}
                    </div>
                  )}
                </div>
              ))}

              {projects.length === 0 && (
                <div className="text-center py-8 text-slate-600 text-xs">
                  프로젝트를 추가하여 작업을 관리하세요.
                </div>
              )}
            </div>

            {/* Add project button */}
            <div className="p-2 border-t border-slate-700">
              <button
                onClick={addProject}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-indigo-500/20 text-xs text-indigo-300 hover:bg-indigo-500/30 transition-colors border border-indigo-500/30"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                프로젝트 추가
              </button>
            </div>
          </div>

          {/* Right panel: project detail */}
          <div className="flex-1 flex flex-col overflow-hidden">
            {selectedProject ? (
              <div className="flex-1 flex flex-col overflow-hidden">
                {/* Compact header: name + path */}
                <div className="flex items-center gap-2 p-3 border-b border-slate-700">
                  <input
                    type="text"
                    value={selectedProject.name}
                    onChange={(e) => handleUpdateProject(selectedProject.id, { name: e.target.value })}
                    className="px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-xs font-bold text-slate-200 focus:outline-none focus:border-indigo-500"
                    style={{ width: '140px' }}
                  />
                  <span className="text-[10px] text-slate-600">/</span>
                  <div className="flex-1 flex items-center gap-1.5">
                    <input
                      type="text"
                      value={selectedProject.path}
                      onChange={(e) => {
                        handleUpdateProject(selectedProject.id, { path: e.target.value });
                        setSharedProjectDir(e.target.value);
                      }}
                      placeholder="/path/to/project"
                      className="flex-1 min-w-0 px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[10px] text-slate-400 placeholder-slate-600 focus:outline-none focus:border-indigo-500 font-mono"
                    />
                    <button
                      onClick={async () => {
                        try {
                          const res = await fetch('/api/pick-folder', { method: 'POST' });
                          const data = await res.json();
                          if (data.path) {
                            handleUpdateProject(selectedProject.id, { path: data.path });
                            setSharedProjectDir(data.path);
                          }
                        } catch { /* user cancelled */ }
                      }}
                      disabled={selectedProject.status === 'running'}
                      className="px-1.5 py-1 rounded bg-slate-700/50 text-slate-400 hover:text-slate-200 hover:bg-slate-700 transition-colors border border-slate-700 disabled:opacity-40"
                      title="폴더 선택"
                    >
                      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                      </svg>
                    </button>
                  </div>
                </div>

                {/* Prompt input area */}
                <div className="p-3 border-b border-slate-700 space-y-2">
                  <textarea
                    value={promptInput}
                    onChange={(e) => setPromptInput(e.target.value)}
                    placeholder="Claude에게 요청을 입력하세요... (예: 'Add authentication', 'Fix all TypeScript errors')"
                    rows={2}
                    className="w-full px-2.5 py-2 rounded bg-[#0f172a] border border-slate-700 text-xs text-slate-300 placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-none"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        if (promptInput.trim() && selectedProject.path.trim() && selectedProject.status !== 'running') {
                          startInteractiveSession(selectedProject, promptInput.trim());
                          setPromptInput('');
                        }
                      }
                    }}
                  />

                  {/* Action buttons row */}
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (promptInput.trim()) {
                          startInteractiveSession(selectedProject, promptInput.trim());
                          setPromptInput('');
                        }
                      }}
                      disabled={!promptInput.trim() || !selectedProject.path.trim() || selectedProject.status === 'running'}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-500/20 text-indigo-300 text-xs font-medium hover:bg-indigo-500/30 transition-colors border border-indigo-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                      </svg>
                      Send
                    </button>
                    <div className="flex items-center border border-slate-700 rounded-md overflow-hidden">
                      {([
                        ['minimal', '간결'],
                        ['comprehensive', '포괄'],
                      ] as const).map(([mode, label]) => (
                        <button
                          key={mode}
                          onClick={() => setGenMode(mode)}
                          className={`px-2 py-1.5 text-[10px] font-medium transition-colors ${
                            genMode === mode
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'text-slate-500 hover:text-slate-400'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      onClick={generatePipelineFromPrompt}
                      disabled={!promptInput.trim() || isGenerating}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-500/20 text-amber-300 text-xs font-medium hover:bg-amber-500/30 transition-colors border border-amber-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {isGenerating ? (
                        <div className="w-3.5 h-3.5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z" />
                        </svg>
                      )}
                      {isGenerating ? '생성 중...' : 'Pipeline 생성'}
                    </button>
                    <button
                      onClick={() => startInteractiveSession(selectedProject)}
                      disabled={!selectedProject.path.trim() || selectedProject.status === 'running'}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-500/20 text-cyan-300 text-xs font-medium hover:bg-cyan-500/30 transition-colors border border-cyan-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                      </svg>
                      Interactive
                    </button>
                    <button
                      onClick={() => executeProject(selectedProject)}
                      disabled={!selectedProject.pipelineId || !selectedProject.path.trim() || selectedProject.status === 'running'}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-green-500/20 text-green-300 text-xs font-medium hover:bg-green-500/30 transition-colors border border-green-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                      Pipeline
                    </button>
                    <button
                      onClick={() => stopSession(selectedProject)}
                      disabled={selectedProject.status !== 'running'}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-500/20 text-red-300 text-xs font-medium hover:bg-red-500/30 transition-colors border border-red-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                        <rect x="6" y="6" width="12" height="12" />
                      </svg>
                      Stop
                    </button>
                  </div>

                  {/* Permission mode (compact inline) */}
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-500">권한:</span>
                    <div className="flex gap-1">
                      {([
                        ['manual', '수동'],
                        ['safe-auto', '읽기자동'],
                        ['full-auto', '전체자동'],
                      ] as const).map(([mode, label]) => (
                        <button
                          key={mode}
                          onClick={() => setPermissionModes(prev => ({ ...prev, [selectedProject.id]: mode }))}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors border ${
                            (permissionModes[selectedProject.id] || 'manual') === mode
                              ? mode === 'full-auto'
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                                : mode === 'safe-auto'
                                  ? 'bg-blue-500/20 text-blue-300 border-blue-500/30'
                                  : 'bg-slate-600/30 text-slate-300 border-slate-500/30'
                              : 'text-slate-500 border-slate-700 hover:text-slate-400'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Detail tabs */}
                <div className="flex gap-1 px-3 py-1.5 border-b border-slate-700">
                  {([
                    ['interactive', '대화형'],
                    ['simulation', '시뮬레이션'],
                    ['pipeline', '파이프라인'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setDetailTab(key)}
                      className={`px-2.5 py-1 rounded text-[10px] font-medium transition-colors border ${
                        detailTab === key
                          ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                          : 'text-slate-500 border-transparent hover:text-slate-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Tab content area */}
                <div className="flex-1 overflow-hidden">
                  {/* Interactive terminal tab */}
                  <div className="relative w-full h-full" style={{ display: detailTab === 'interactive' ? 'block' : 'none', backgroundColor: '#0f172a' }}>
                    {projects.map(project => (
                      <div
                        key={project.id}
                        id={`project-term-${project.id}`}
                        className="absolute inset-0"
                        style={{ display: project.id === selectedProjectId ? 'block' : 'none' }}
                      />
                    ))}
                  </div>

                  {/* Simulation tab */}
                  {detailTab === 'simulation' && (
                    <div className="h-full flex flex-col p-3 overflow-y-auto">
                      {/* Controls */}
                      <div className="flex items-center gap-2 mb-3">
                        {!simState?.isRunning && stepStore.status !== 'paused' ? (
                          <>
                            <button
                              onClick={handleSimRun}
                              disabled={steps.length === 0}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-green-500/20 text-green-300 text-[10px] font-medium hover:bg-green-500/30 transition-colors border border-green-500/30 disabled:opacity-40"
                            >
                              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                              전체 실행
                            </button>
                            <button
                              onClick={handleRunStepByStep}
                              disabled={steps.length === 0}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-500/20 text-indigo-300 text-[10px] font-medium hover:bg-indigo-500/30 transition-colors border border-indigo-500/30 disabled:opacity-40"
                            >
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
                              </svg>
                              단계별
                            </button>
                          </>
                        ) : (
                          <button
                            onClick={stepStore.status === 'paused' ? handleStepStop : handleSimStop}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-500/20 text-red-300 text-[10px] font-medium hover:bg-red-500/30 transition-colors border border-red-500/30"
                          >
                            <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" /></svg>
                            중지
                          </button>
                        )}
                        {simState && (
                          <div className="flex items-center gap-3 text-[10px] text-slate-500">
                            <span>{completedAgents}/{totalAgents} 완료</span>
                            {stepStore.status === 'paused' && (
                              <span className="text-amber-400 font-medium animate-pulse">일시정지</span>
                            )}
                            {!simState.isRunning && simState.completedAt && stepStore.status !== 'paused' && (
                              <span className="text-green-400 font-medium">완료!</span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Progress bar */}
                      {simState && (
                        <div className="w-full h-1 bg-slate-700 rounded-full mb-3 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-indigo-500 to-green-500 rounded-full transition-all duration-500"
                            style={{ width: `${totalAgents > 0 ? (completedAgents / totalAgents) * 100 : 0}%` }}
                          />
                        </div>
                      )}

                      {/* Steps visualization */}
                      <div className={`${selectedAgent ? 'max-h-[40%]' : 'flex-1'} overflow-y-auto space-y-1.5`}>
                        {(simState?.steps ?? createInitialState(steps).steps).map((step) => {
                          const styles: Record<StepStatus, { bg: string; text: string; icon: string }> = {
                            pending: { bg: 'bg-slate-700/30', text: 'text-slate-500', icon: '○' },
                            running: { bg: 'bg-blue-500/20', text: 'text-blue-400', icon: '◉' },
                            completed: { bg: 'bg-green-500/20', text: 'text-green-400', icon: '✓' },
                            failed: { bg: 'bg-red-500/20', text: 'text-red-400', icon: '✗' },
                          };
                          const st = styles[step.status];
                          return (
                            <div key={step.step} className={`rounded-md border border-slate-700/50 ${st.bg} px-2.5 py-1.5`}>
                              <div className="flex items-center gap-1.5 mb-1">
                                <span className={`text-[10px] font-mono ${st.text}`}>{st.icon}</span>
                                <span className="text-[10px] font-semibold text-slate-300">{step.step}단계</span>
                                {step.agents.length > 1 && <span className="text-[8px] px-1 py-0.5 rounded bg-slate-700/50 text-slate-400">병렬</span>}
                                {step.status === 'running' && <div className="w-2 h-2 border border-blue-400 border-t-transparent rounded-full animate-spin" />}
                              </div>
                              <div className="space-y-0.5 pl-4">
                                {step.agents.map((agent, j) => {
                                  const ast = styles[agent.status];
                                  const isSelected = selectedAgent?.step === step.step && selectedAgent?.agent === j;
                                  const hasOutput = 'output' in agent && agent.output;
                                  return (
                                    <div
                                      key={j}
                                      className={`flex items-center justify-between rounded px-1.5 py-0.5 transition-colors ${
                                        hasOutput ? 'cursor-pointer hover:bg-slate-700/40' : ''
                                      } ${isSelected ? 'bg-slate-700/50 ring-1 ring-indigo-500/40' : ''}`}
                                      onClick={() => hasOutput && setSelectedAgent(isSelected ? null : { step: step.step, agent: j })}
                                    >
                                      <div className="flex items-center gap-1.5">
                                        <span className={`text-[9px] font-mono ${ast.text}`}>{ast.icon}</span>
                                        <span className="text-[10px] text-slate-300">{agent.type}</span>
                                        <span className={`text-[9px] ${agent.model === 'haiku' ? 'text-green-400' : agent.model === 'opus' ? 'text-purple-400' : 'text-blue-400'}`}>{agent.model}</span>
                                        {hasOutput && (
                                          <span className="text-[9px] text-indigo-400/70">
                                            {isSelected ? '▼' : '▶'}
                                          </span>
                                        )}
                                      </div>
                                      {agent.duration != null && <span className="text-[9px] text-slate-500">{(agent.duration / 1000).toFixed(1)}s</span>}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                        {steps.length === 0 && <div className="text-center text-[10px] text-slate-600 py-4">캔버스에 파이프라인을 먼저 생성하세요</div>}
                      </div>

                      {/* Step review panel */}
                      {stepStore.status === 'paused' && simState && (
                        <div className="mt-3">
                          <StepReviewPanel
                            stepIndex={stepStore.currentStepIndex}
                            outputs={
                              simState.steps[stepStore.currentStepIndex]?.agents
                                .filter((a) => a.output)
                                .map((a) => ({ type: a.type, model: a.model, output: a.output! })) ?? []
                            }
                            nextStepAgents={
                              stepStore.currentStepIndex < steps.length - 1
                                ? steps[stepStore.currentStepIndex + 1].agents.map((a) => ({
                                    nodeId: a.nodeId,
                                    type: a.type,
                                    model: a.model,
                                    prompt: stepStore.modifiedPrompts[a.nodeId ?? ''] ?? a.prompt,
                                  }))
                                : []
                            }
                            modifiedPrompts={stepStore.modifiedPrompts}
                            onContinue={handleStepContinue}
                            onContinueWithFeedback={handleStepContinueWithFeedback}
                            onStop={handleStepStop}
                            onModifyPrompt={(nodeId, prompt) => stepStore.setModifiedPrompt(nodeId, prompt)}
                          />
                        </div>
                      )}

                      {/* Agent output viewer */}
                      {selectedAgent && simState && (() => {
                        const stepData = simState.steps.find((s) => s.step === selectedAgent.step);
                        const agentData = stepData?.agents[selectedAgent.agent];
                        if (!agentData?.output) return null;
                        return (
                          <div className="mt-3 flex-1 min-h-[80px] flex flex-col">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[10px] font-semibold text-indigo-300">
                                {agentData.type} ({agentData.model}) 결과
                              </span>
                              <button
                                onClick={() => setSelectedAgent(null)}
                                className="text-[9px] text-slate-500 hover:text-slate-300 transition-colors"
                              >
                                닫기 ✕
                              </button>
                            </div>
                            <pre className="flex-1 overflow-auto p-2 rounded-md bg-[#0f172a] border border-indigo-500/20 text-[10px] text-slate-300 font-mono whitespace-pre-wrap">
                              {agentData.output}
                            </pre>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Pipeline info tab */}
                  {detailTab === 'pipeline' && (
                    <div className="h-full flex flex-col p-3 overflow-y-auto">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-1">
                          {([
                            ['prompt', '프롬프트'],
                            ['code', 'Task 코드'],
                            ['mermaid', 'Mermaid'],
                            ['script', 'Node.js'],
                          ] as const).map(([key, label]) => (
                            <button
                              key={key}
                              onClick={() => setCodeView(key)}
                              className={`px-2 py-0.5 rounded text-[9px] font-medium transition-colors border ${
                                codeView === key
                                  ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                                  : 'text-slate-500 border-transparent hover:text-slate-400'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <span className="text-[9px] text-slate-500">{steps.length}단계 / {totalAgents} 에이전트</span>
                      </div>
                      {steps.length > 0 ? (
                        <>
                          <pre className="flex-1 min-h-[100px] overflow-auto p-2.5 rounded-md bg-[#0f172a] border border-slate-700 text-[10px] text-slate-400 font-mono whitespace-pre-wrap mb-2">
                            {codeView === 'prompt' && exportToPrompt(steps, selectedProject?.pipelineName || selectedProject?.name || '')}
                            {codeView === 'code' && codeOutput}
                            {codeView === 'mermaid' && generateMermaidDiagram(steps)}
                            {codeView === 'script' && scriptOutput}
                          </pre>
                          <button
                            onClick={() => handleCopy(
                              codeView === 'prompt' ? exportToPrompt(steps, selectedProject?.pipelineName || selectedProject?.name || '')
                              : codeView === 'code' ? codeOutput
                              : codeView === 'mermaid' ? generateMermaidDiagram(steps)
                              : scriptOutput
                            )}
                            className="self-start flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-500/20 text-indigo-300 text-[10px] font-medium hover:bg-indigo-500/30 transition-colors border border-indigo-500/30"
                          >
                            {copied ? '복사됨!' : '클립보드에 복사'}
                          </button>
                        </>
                      ) : (
                        <div className="text-center text-[10px] text-slate-600 py-4">캔버스에 파이프라인을 먼저 생성하세요</div>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom: Recent requests & settings */}
                <div className="border-t border-slate-700 p-3 space-y-2">
                  {/* Recent requests */}
                  {selectedProject.history.filter(h => h.prompt).length > 0 && (
                    <div>
                      <label className="text-[10px] text-slate-500 mb-1 block">최근 요청</label>
                      <div className="flex flex-wrap gap-1">
                        {selectedProject.history
                          .filter(h => h.prompt)
                          .slice(-5)
                          .reverse()
                          .map(h => (
                            <button
                              key={h.id}
                              onClick={() => setPromptInput(h.prompt || '')}
                              className="px-2 py-1 rounded bg-slate-800/50 border border-slate-700/50 text-[10px] text-slate-400 hover:text-slate-300 hover:border-slate-600 transition-colors truncate max-w-[200px]"
                              title={h.prompt}
                            >
                              {h.prompt}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* Collapsible advanced settings */}
                  <details className="group">
                    <summary className="text-[10px] text-slate-500 cursor-pointer hover:text-slate-400 transition-colors">
                      고급 설정 ▸
                    </summary>
                    <div className="mt-2 space-y-2">
                      {/* Pipeline select */}
                      <div>
                        <label className="text-[10px] text-slate-500 mb-1 block">파이프라인</label>
                        <select
                          value={selectedProject.pipelineId}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '__canvas__') {
                              handleUpdateProject(selectedProject.id, {
                                pipelineId: '__canvas__',
                                pipelineName: '현재 캔버스',
                              });
                            } else {
                              const p = savedPipelines.find(sp => sp.id === val);
                              handleUpdateProject(selectedProject.id, {
                                pipelineId: val,
                                pipelineName: p?.name || '',
                              });
                            }
                          }}
                          className="w-full px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[10px] text-slate-300 focus:outline-none focus:border-indigo-500"
                        >
                          <option value="">파이프라인 선택...</option>
                          <option value="__canvas__">현재 캔버스</option>
                          {savedPipelines.map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      </div>

                      {/* Progress & Memo */}
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-500 mb-1 block">진행 상태</label>
                          <input
                            type="text"
                            value={selectedProject.progress}
                            onChange={(e) => handleUpdateProject(selectedProject.id, { progress: e.target.value })}
                            placeholder="예: 3/5"
                            className="w-full px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[10px] text-slate-300 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-500 mb-1 block">작업 메모</label>
                          <input
                            type="text"
                            value={selectedProject.memo}
                            onChange={(e) => handleUpdateProject(selectedProject.id, { memo: e.target.value })}
                            placeholder="메모..."
                            className="w-full px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[10px] text-slate-300 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                      </div>
                    </div>
                  </details>
                </div>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <svg className="w-10 h-10 text-slate-700 mx-auto mb-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                  </svg>
                  <p className="text-xs text-slate-600">프로젝트를 선택하면 상세 정보가 표시됩니다.</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-3 border-t border-slate-700">
          <span className="text-[10px] text-slate-500">
            전체 프로젝트: {projects.length}개 &nbsp; 실행중: {runningCount}개
          </span>
          <button
            onClick={executeAll}
            disabled={!canExecuteAll}
            className="flex items-center gap-1.5 px-4 py-2 rounded-md bg-green-500/20 text-green-300 text-xs font-medium hover:bg-green-500/30 transition-colors border border-green-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
            전체 실행
          </button>
        </div>
      </div>
    </div>
  );
}
