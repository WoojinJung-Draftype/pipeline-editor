import { useState, useRef, useCallback, useEffect } from 'react';
import useProjectStore from '../store/useProjectStore';
import useFlowStore from '../store/useFlowStore';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { Project, ExecutionHistory } from '../types';
import { analyzeGraph } from '../utils/graphAnalyzer';
import { exportToPrompt } from '../utils/exportPrompt';
import { simulateExecution, createInitialState, simulateStepByStep, createStepController, type ExecutionState, type StepStatus, type StepController } from '../utils/executionEngine';
import { generateMermaidDiagram, generateClaudeCodeScript, generateRunnableScript } from '../utils/generateExecutionCode';
import { shouldAutoSkipStep } from '../utils/graphAnalyzer';
import useStepExecutionStore from '../store/useStepExecutionStore';
import StepReviewPanel from './StepReviewPanel';
import { appendOutput, getBuffer, clearBuffer, subscribeOutput } from '../store/useTerminalBufferStore';

interface TermRef {
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
}

export default function ProjectTerminalPanel() {
  const { activeProjectId, terminalOpen, setTerminalOpen } = useProjectStore();
  const { getProjects, updateProject, getSavedPipelines } = useLocalStorage();
  const [promptInput, setPromptInput] = useState('');
  const [permissionMode, setPermissionMode] = useState<'manual' | 'safe-auto' | 'full-auto'>(() => {
    return (localStorage.getItem('pipeline-editor-permission-mode') as 'manual' | 'safe-auto' | 'full-auto') || 'manual';
  });
  const [projectStatus, setProjectStatus] = useState<Project['status']>('idle');
  const [panelHeight, setPanelHeight] = useState(300);

  // Tab state
  const [activeTab, setActiveTab] = useState<'interactive' | 'simulation' | 'pipeline'>('interactive');

  // Simulation state
  const [simState, setSimState] = useState<ExecutionState | null>(null);
  const simAbortRef = useRef<AbortController | null>(null);
  const stepStore = useStepExecutionStore();
  const stepControllerRef = useRef<StepController | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<{ step: number; agent: number } | null>(null);

  // Pipeline tab state
  const [codeView, setCodeView] = useState<'prompt' | 'code' | 'mermaid' | 'script'>('prompt');
  const [copied, setCopied] = useState(false);

  // Per-project terminal+ws storage (survives project switches)
  const termRefsMap = useRef<Map<string, TermRef>>(new Map());
  const containerRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());
  const [openedProjectIds, setOpenedProjectIds] = useState<string[]>([]);
  const resizingRef = useRef(false);

  const project = activeProjectId ? getProjects().find(p => p.id === activeProjectId) || null : null;

  // Canvas data from flow store
  const { nodes: canvasNodes, edges: canvasEdges } = useFlowStore();
  const steps = analyzeGraph(canvasNodes, canvasEdges);
  const totalAgents = steps.reduce((sum, s) => sum + s.agents.length, 0);
  const completedAgents = simState?.steps.reduce(
    (sum, s) => sum + s.agents.filter(a => a.status === 'completed').length, 0
  ) ?? 0;

  const codeOutput = generateClaudeCodeScript(steps, project?.name || '');
  const scriptOutput = generateRunnableScript(steps, project?.name || '');

  // Persist permission mode
  useEffect(() => {
    localStorage.setItem('pipeline-editor-permission-mode', permissionMode);
  }, [permissionMode]);

  // Update local status when project changes
  useEffect(() => {
    if (project) {
      setProjectStatus(project.status);
    }
  }, [project]);

  // Initialize terminal for active project (per-project, not destroyed on switch)
  useEffect(() => {
    if (!terminalOpen || !activeProjectId) return;

    // Track that this project has been opened (so we render a container for it)
    setOpenedProjectIds(prev =>
      prev.includes(activeProjectId) ? prev : [...prev, activeProjectId]
    );

    // If terminal already exists for this project, just refit
    const existing = termRefsMap.current.get(activeProjectId);
    if (existing) {
      requestAnimationFrame(() => existing.fit.fit());
      return;
    }

    // Wait for the per-project container div to render
    const timer = setTimeout(() => {
      const container = containerRefsMap.current.get(activeProjectId);
      if (!container) return;
      // Double-check it wasn't created while waiting
      if (termRefsMap.current.has(activeProjectId)) return;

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
      term.open(container);
      fit.fit();

      // Replay persisted buffer
      const saved = getBuffer(activeProjectId);
      if (saved) {
        term.write(saved);
      } else {
        term.writeln('\x1b[90mClaude 터미널 준비 완료. 요청을 입력하거나 Interactive 버튼을 클릭하세요.\x1b[0m');
      }

      termRefsMap.current.set(activeProjectId, { term, fit, ws: null });
    }, 50);

    return () => clearTimeout(timer);
  }, [terminalOpen, activeProjectId]);

  // Refit on panel height change or tab switch back to interactive
  useEffect(() => {
    if (activeProjectId && activeTab === 'interactive') {
      const ref = termRefsMap.current.get(activeProjectId);
      if (ref) requestAnimationFrame(() => ref.fit.fit());
    }
  }, [panelHeight, activeTab, activeProjectId]);

  // Cleanup ALL terminals on full unmount only (not on project switch)
  useEffect(() => {
    return () => {
      termRefsMap.current.forEach((ref) => {
        if (ref.ws) {
          (ref.ws as any)._intentionalClose = true;
          ref.ws.close();
        }
        ref.term.dispose();
      });
      termRefsMap.current.clear();
    };
  }, []);

  // Resize handler
  useEffect(() => {
    const handleResize = () => {
      if (activeProjectId) {
        termRefsMap.current.get(activeProjectId)?.fit.fit();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [activeProjectId]);

  // Subscribe to shared buffer output from other components
  useEffect(() => {
    if (!activeProjectId) return;
    const pid = activeProjectId;
    const unsub = subscribeOutput(pid, (data, sourceId) => {
      if (sourceId === 'termpanel') return; // skip own writes
      const ref = termRefsMap.current.get(pid);
      if (ref) ref.term.write(data);
    });
    return unsub;
  }, [activeProjectId]);

  // Drag to resize
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const startY = e.clientY;
    const startHeight = panelHeight;

    const onMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return;
      const delta = startY - ev.clientY;
      setPanelHeight(Math.max(150, Math.min(600, startHeight + delta)));
    };
    const onUp = () => {
      resizingRef.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [panelHeight]);

  const startSession = useCallback((customPrompt?: string) => {
    if (!project || !project.path.trim()) return;
    const ref = termRefsMap.current.get(project.id);
    if (!ref) return;

    const { term } = ref;

    // Clean up previous
    if (ref.ws) {
      (ref.ws as any)._intentionalClose = true;
      ref.ws.close();
    }
    term.clear();
    clearBuffer(project.id);

    if (customPrompt) {
      term.writeln(`\x1b[32m[시작]\x1b[0m 요청 실행 중...`);
      term.writeln(`\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n`);
      appendOutput(project.id, '\x1b[32m[시작]\x1b[0m 요청 실행 중...\r\n', 'termpanel');
      appendOutput(project.id, `\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n\r\n`, 'termpanel');
    } else {
      term.writeln(`\x1b[32m[대화형 세션]\x1b[0m Claude Code 대화형 모드`);
      term.writeln(`\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n`);
      appendOutput(project.id, '\x1b[32m[대화형 세션]\x1b[0m Claude Code 대화형 모드\r\n', 'termpanel');
      appendOutput(project.id, `\x1b[90m프로젝트: ${project.path.trim()}\x1b[0m\r\n\r\n`, 'termpanel');
    }

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal`);
    ref.ws = ws;

    ws.onopen = () => {
      setProjectStatus('running');
      updateProject(project.id, { status: 'running' });
      const msg: any = {
        type: 'start',
        sessionId: project.id,
        projectDir: project.path.trim(),
        permissionMode,
        cols: term.cols,
        rows: term.rows,
      };
      if (customPrompt) msg.prompt = customPrompt;
      ws.send(JSON.stringify(msg));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'output') {
          term.write(msg.data);
          appendOutput(project.id, msg.data, 'termpanel');
        } else if (msg.type === 'exit') {
          const exitCode = msg.code ?? 0;
          term.writeln(`\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}`);
          appendOutput(project.id, `\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}\r\n`, 'termpanel');
          const newStatus = exitCode === 0 ? 'completed' : 'error';
          setProjectStatus(newStatus as Project['status']);
          const historyEntry: ExecutionHistory = {
            id: `hist_${Date.now()}`,
            pipelineId: project.pipelineId,
            pipelineName: customPrompt ? '사용자 요청' : '대화형 세션',
            timestamp: Date.now(),
            status: exitCode === 0 ? 'completed' : 'error',
            exitCode,
            prompt: customPrompt || '',
          };
          const current = getProjects().find(p => p.id === project.id);
          updateProject(project.id, {
            status: newStatus as Project['status'],
            history: [...(current?.history || []), historyEntry],
          });
        } else if (msg.type === 'error') {
          term.writeln(`\r\n\x1b[31m[오류]\x1b[0m ${msg.data}`);
          appendOutput(project.id, `\r\n\x1b[31m[오류]\x1b[0m ${msg.data}\r\n`, 'termpanel');
          setProjectStatus('error');
          updateProject(project.id, { status: 'error' });
        }
      } catch { /* ignore */ }
    };

    ws.onerror = () => {
      term.writeln('\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패');
      appendOutput(project.id, '\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패\r\n', 'termpanel');
      setProjectStatus('error');
      updateProject(project.id, { status: 'error' });
    };

    ws.onclose = () => {
      if ((ws as any)._intentionalClose) return;
      const current = getProjects().find(p => p.id === project.id);
      if (current && current.status === 'running') {
        setProjectStatus('error');
        updateProject(project.id, { status: 'error' });
      }
    };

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
  }, [project, permissionMode, getProjects, updateProject]);

  const stopSession = useCallback(() => {
    if (!project) return;
    const ref = termRefsMap.current.get(project.id);
    if (ref?.ws) {
      (ref.ws as any)._intentionalClose = true;
      ref.ws.close();
      ref.term.writeln('\r\n\x1b[33m[중지]\x1b[0m 세션이 중지되었습니다.');
      appendOutput(project.id, '\r\n\x1b[33m[중지]\x1b[0m 세션이 중지되었습니다.\r\n', 'termpanel');
      setProjectStatus('idle');
      updateProject(project.id, { status: 'idle' });
    }
  }, [project, updateProject]);

  // Attempt to reconnect to an existing server-side PTY session (survives page refresh)
  const reconnectSession = useCallback((projectId: string) => {
    const ref = termRefsMap.current.get(projectId);
    if (!ref || ref.ws) return; // already connected or no terminal

    const { term } = ref;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal`);
    ref.ws = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'reconnect',
        sessionId: projectId,
        cols: term.cols,
        rows: term.rows,
      }));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'reconnected') {
          term.writeln('\r\n\x1b[36m[재연결]\x1b[0m 세션에 다시 연결되었습니다.');
          appendOutput(projectId, '\r\n\x1b[36m[재연결]\x1b[0m 세션에 다시 연결되었습니다.\r\n', 'termpanel');
          setProjectStatus('running');
        } else if (msg.type === 'reconnect-failed') {
          // No server session found - reset status
          (ws as any)._intentionalClose = true;
          ws.close();
          ref.ws = null;
          setProjectStatus('idle');
          updateProject(projectId, { status: 'idle' });
          term.writeln('\r\n\x1b[90m[세션 만료] 이전 세션을 찾을 수 없습니다.\x1b[0m');
          appendOutput(projectId, '\r\n\x1b[90m[세션 만료] 이전 세션을 찾을 수 없습니다.\x1b[0m\r\n', 'termpanel');
        } else if (msg.type === 'output') {
          // Don't write reconnect buffer to terminal (already have it from localStorage)
          // But DO write to terminal if it's new live data
          // The server sends the full buffer on reconnect before 'reconnected' message
          // We skip writing that initial buffer since we already replayed from localStorage
          if (ref.ws && (ref.ws as any)._reconnected) {
            term.write(msg.data);
            appendOutput(projectId, msg.data, 'termpanel');
          }
        } else if (msg.type === 'exit') {
          const exitCode = msg.code ?? 0;
          term.writeln(`\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}`);
          appendOutput(projectId, `\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${exitCode}\r\n`, 'termpanel');
          const newStatus = exitCode === 0 ? 'completed' : 'error';
          setProjectStatus(newStatus as Project['status']);
          updateProject(projectId, { status: newStatus as Project['status'] });
        }
        // Mark as reconnected after first message handling
        if (msg.type === 'reconnected') {
          (ws as any)._reconnected = true;
        }
      } catch { /* ignore */ }
    };

    ws.onerror = () => {
      ref.ws = null;
      setProjectStatus('idle');
      updateProject(projectId, { status: 'idle' });
    };

    ws.onclose = () => {
      if ((ws as any)._intentionalClose) return;
      ref.ws = null;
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
  }, [getProjects, updateProject]);

  // Auto-reconnect: when terminal is created for a project that was 'running', try to reconnect
  useEffect(() => {
    if (!activeProjectId || !terminalOpen) return;
    const p = getProjects().find(pr => pr.id === activeProjectId);
    if (!p || p.status !== 'running') return;
    // Small delay to ensure terminal is initialized
    const timer = setTimeout(() => {
      const ref = termRefsMap.current.get(activeProjectId);
      if (ref && !ref.ws) {
        reconnectSession(activeProjectId);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [activeProjectId, terminalOpen, getProjects, reconnectSession]);

  // Pipeline execution handler
  const executeProject = useCallback(() => {
    if (!project || !project.path.trim() || !project.pipelineId) return;

    let pipelineSteps;
    if (project.pipelineId === '__canvas__') {
      if (canvasNodes.length === 0) return;
      pipelineSteps = analyzeGraph(canvasNodes, canvasEdges);
    } else {
      const pipeline = getSavedPipelines().find(p => p.id === project.pipelineId);
      if (!pipeline) return;
      pipelineSteps = analyzeGraph(pipeline.nodes, pipeline.edges);
    }

    const prompt = exportToPrompt(pipelineSteps, project.pipelineName || project.name);
    startSession(prompt);
  }, [project, canvasNodes, canvasEdges, getSavedPipelines, startSession]);

  // --- Simulation handlers ---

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

  if (!terminalOpen || !activeProjectId || !project) return null;

  const tabItems: { key: 'interactive' | 'simulation' | 'pipeline'; label: string }[] = [
    { key: 'interactive', label: '대화형' },
    { key: 'simulation', label: '시뮬레이션' },
    { key: 'pipeline', label: '파이프라인' },
  ];

  return (
    <div
      className="border-t border-slate-700 bg-[#1e293b] flex flex-col"
      style={{ height: panelHeight }}
    >
      {/* Resize handle */}
      <div
        className="h-1 bg-slate-700 hover:bg-indigo-500/50 cursor-ns-resize transition-colors"
        onMouseDown={handleMouseDown}
      />

      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-slate-700/50">
        {/* Project info */}
        <div className="flex items-center gap-1.5 min-w-0 shrink-0">
          <svg className="w-3.5 h-3.5 text-cyan-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span className="text-xs font-bold text-slate-200 truncate max-w-[120px]">{project.name}</span>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 ml-2">
          {tabItems.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              className={`px-2.5 py-1 rounded text-[10px] font-medium transition-colors border ${
                activeTab === key
                  ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                  : 'text-slate-500 border-transparent hover:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1" />

        {/* Pipeline execute button */}
        <button
          onClick={executeProject}
          disabled={!project.pipelineId || projectStatus === 'running'}
          className="flex items-center gap-1 px-2 py-1 rounded-md bg-green-500/20 text-green-300 text-[10px] font-medium hover:bg-green-500/30 transition-colors border border-green-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
          Pipeline
        </button>

        {/* Permission mode */}
        <div className="flex items-center gap-1">
          {([
            ['manual', '수동'],
            ['safe-auto', '읽기자동'],
            ['full-auto', '전체자동'],
          ] as const).map(([mode, label]) => (
            <button
              key={mode}
              onClick={() => setPermissionMode(mode)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors border ${
                permissionMode === mode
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

        {/* Collapse button */}
        <button
          onClick={() => setTerminalOpen(false)}
          className="text-slate-500 hover:text-slate-300 transition-colors"
          title="터미널 닫기"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>

      {/* Content area */}
      <div className="flex-1 overflow-hidden">
        {/* Interactive terminal - use display:none/block to preserve xterm state */}
        <div
          style={{ display: activeTab === 'interactive' ? 'flex' : 'none' }}
          className="w-full h-full flex-col"
        >
          {/* Prompt input row */}
          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-slate-700/50">
            <input
              type="text"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder="Claude에게 요청을 입력하세요... (Ctrl+Enter로 전송)"
              className="flex-1 px-2.5 py-1.5 rounded bg-[#0f172a] border border-slate-700 text-xs text-slate-300 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (promptInput.trim() && project.path.trim() && projectStatus !== 'running') {
                    startSession(promptInput.trim());
                    setPromptInput('');
                  }
                }
              }}
            />
            <button
              onClick={() => {
                if (promptInput.trim()) {
                  startSession(promptInput.trim());
                  setPromptInput('');
                }
              }}
              disabled={!promptInput.trim() || !project.path.trim() || projectStatus === 'running'}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-indigo-500/20 text-indigo-300 text-xs font-medium hover:bg-indigo-500/30 transition-colors border border-indigo-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
              Send
            </button>
            <button
              onClick={() => startSession()}
              disabled={!project.path.trim() || projectStatus === 'running'}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-cyan-500/20 text-cyan-300 text-xs font-medium hover:bg-cyan-500/30 transition-colors border border-cyan-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              Interactive
            </button>
            <button
              onClick={stopSession}
              disabled={projectStatus !== 'running'}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-red-500/20 text-red-300 text-xs font-medium hover:bg-red-500/30 transition-colors border border-red-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                <rect x="6" y="6" width="12" height="12" />
              </svg>
              Stop
            </button>
          </div>

          {/* Per-project terminal containers (show/hide to preserve xterm + ws) */}
          <div className="flex-1 relative" style={{ backgroundColor: '#0f172a' }}>
            {openedProjectIds.map(pid => (
              <div
                key={pid}
                ref={el => { if (el) containerRefsMap.current.set(pid, el); }}
                className="absolute inset-0"
                style={{ display: pid === activeProjectId ? 'block' : 'none' }}
              />
            ))}
          </div>
        </div>

        {/* Simulation tab */}
        {activeTab === 'simulation' && (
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

        {/* Pipeline tab */}
        {activeTab === 'pipeline' && (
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
                  {codeView === 'prompt' && exportToPrompt(steps, project?.pipelineName || project?.name || '')}
                  {codeView === 'code' && codeOutput}
                  {codeView === 'mermaid' && generateMermaidDiagram(steps)}
                  {codeView === 'script' && scriptOutput}
                </pre>
                <button
                  onClick={() => handleCopy(
                    codeView === 'prompt' ? exportToPrompt(steps, project?.pipelineName || project?.name || '')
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
    </div>
  );
}
