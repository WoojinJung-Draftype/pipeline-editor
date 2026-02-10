import { useState, useRef, useCallback, useEffect } from 'react';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { analyzeGraph } from '../utils/graphAnalyzer';
import { exportToPrompt } from '../utils/exportPrompt';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

interface ExecutionSlot {
  id: string;
  pipelineId: string;
  pipelineName: string;
  projectDir: string;
  permissionMode: 'manual' | 'safe-auto' | 'full-auto';
  status: 'idle' | 'running' | 'completed' | 'error';
  exitCode?: number;
}

interface TermRef {
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
  container: HTMLDivElement | null;
}

interface ParallelRunPanelProps {
  open: boolean;
  onClose: () => void;
}

export default function ParallelRunPanel({ open, onClose }: ParallelRunPanelProps) {
  const [slots, setSlots] = useState<ExecutionSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const { getSavedPipelines } = useLocalStorage();

  const termRefs = useRef<Map<string, TermRef>>(new Map());

  // --- Slot management ---

  const addSlot = useCallback(() => {
    const id = `slot_${Date.now()}`;
    setSlots(prev => [...prev, {
      id,
      pipelineId: '',
      pipelineName: '',
      projectDir: '',
      permissionMode: 'manual',
      status: 'idle',
    }]);
  }, []);

  const removeSlot = useCallback((id: string) => {
    const ref = termRefs.current.get(id);
    if (ref) {
      ref.ws?.close();
      ref.term.dispose();
      termRefs.current.delete(id);
    }
    setSlots(prev => prev.filter(s => s.id !== id));
    setActiveSlotId(prev => prev === id ? null : prev);
  }, []);

  const updateSlot = useCallback((id: string, updates: Partial<ExecutionSlot>) => {
    setSlots(prev => prev.map(s => s.id === id ? { ...s, ...updates } : s));
  }, []);

  // --- Execution ---

  const executeSlot = useCallback((slot: ExecutionSlot) => {
    const pipelines = getSavedPipelines();
    const pipeline = pipelines.find(p => p.id === slot.pipelineId);
    if (!pipeline || !slot.projectDir.trim()) return;

    const steps = analyzeGraph(pipeline.nodes, pipeline.edges);
    const prompt = exportToPrompt(steps, pipeline.name || '');

    const ref = termRefs.current.get(slot.id);
    if (!ref) return;

    const { term } = ref;

    // Clean up previous session
    ref.ws?.close();
    term.clear();
    term.writeln(`\x1b[32m[시작]\x1b[0m ${slot.pipelineName} 실행 중...`);
    term.writeln(`\x1b[90m프로젝트: ${slot.projectDir.trim()}\x1b[0m\r\n`);

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal`);
    ref.ws = ws;

    ws.onopen = () => {
      updateSlot(slot.id, { status: 'running' });
      ws.send(JSON.stringify({
        type: 'start',
        projectDir: slot.projectDir.trim(),
        prompt,
        permissionMode: slot.permissionMode,
        cols: term.cols,
        rows: term.rows,
      }));
    };

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'output') {
          term.write(msg.data);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[32m[완료]\x1b[0m 종료 코드: ${msg.code ?? 0}`);
          updateSlot(slot.id, {
            status: msg.code === 0 ? 'completed' : 'error',
            exitCode: msg.code,
          });
        } else if (msg.type === 'error') {
          term.writeln(`\r\n\x1b[31m[오류]\x1b[0m ${msg.data}`);
          updateSlot(slot.id, { status: 'error' });
        }
      } catch { /* ignore parse errors */ }
    };

    ws.onerror = () => {
      term.writeln('\r\n\x1b[31m[오류]\x1b[0m WebSocket 연결 실패');
      updateSlot(slot.id, { status: 'error' });
    };

    ws.onclose = () => {
      setSlots(prev => prev.map(s =>
        s.id === slot.id && s.status === 'running' ? { ...s, status: 'error' } : s
      ));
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
  }, [getSavedPipelines, updateSlot]);

  const executeAll = useCallback(() => {
    setSlots(current => {
      current.forEach(slot => {
        if (slot.pipelineId && slot.projectDir.trim() && slot.status !== 'running') {
          executeSlot(slot);
        }
      });
      return current;
    });
  }, [executeSlot]);

  // --- Terminal initialization ---

  useEffect(() => {
    if (!open || !activeSlotId) return;

    const containerId = `parallel-term-${activeSlotId}`;
    const container = document.getElementById(containerId) as HTMLDivElement | null;
    if (!container) return;

    let ref = termRefs.current.get(activeSlotId);
    if (ref) {
      // Already initialized - just refit
      requestAnimationFrame(() => ref!.fit.fit());
      return;
    }

    requestAnimationFrame(() => {
      const el = document.getElementById(containerId) as HTMLDivElement | null;
      if (!el) return;
      // Double-check not already created
      if (termRefs.current.has(activeSlotId)) {
        termRefs.current.get(activeSlotId)!.fit.fit();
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
      term.writeln('\x1b[90m파이프라인을 선택하고 실행하세요.\x1b[0m');

      termRefs.current.set(activeSlotId, { term, fit, ws: null, container: el });
    });
  }, [open, activeSlotId]);

  // Resize handler
  useEffect(() => {
    const handleResize = () => {
      if (activeSlotId) {
        termRefs.current.get(activeSlotId)?.fit.fit();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [activeSlotId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      termRefs.current.forEach(ref => {
        ref.ws?.close();
        ref.term.dispose();
      });
      termRefs.current.clear();
    };
  }, []);

  // --- Derived ---

  const savedPipelines = getSavedPipelines();
  const anyRunning = slots.some(s => s.status === 'running');
  const canExecuteAll = slots.some(s => s.pipelineId && s.projectDir.trim() && s.status !== 'running');

  // --- Status helpers ---

  const statusIcon = (status: ExecutionSlot['status']) => {
    switch (status) {
      case 'idle': return <span className="text-slate-500">&#9675;</span>;
      case 'running': return (
        <div className="w-3 h-3 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
      );
      case 'completed': return <span className="text-green-400">&#10003;</span>;
      case 'error': return <span className="text-red-400">&#10007;</span>;
    }
  };

  const statusLabel = (status: ExecutionSlot['status']) => {
    switch (status) {
      case 'idle': return '대기중';
      case 'running': return '실행중';
      case 'completed': return '완료';
      case 'error': return '오류';
    }
  };

  const statusColor = (status: ExecutionSlot['status']) => {
    switch (status) {
      case 'idle': return 'text-slate-500';
      case 'running': return 'text-blue-400';
      case 'completed': return 'text-green-400';
      case 'error': return 'text-red-400';
    }
  };

  // --- Render ---

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={onClose}
      style={{ display: open ? undefined : 'none' }}
    >
      <div
        className="w-[860px] h-[600px] bg-[#1e293b] border border-slate-700 rounded-xl shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-700">
          <div className="flex items-center gap-3">
            <div className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
            <h2 className="text-sm font-bold text-slate-200">Parallel Pipeline Runner</h2>
            <span className="text-[10px] text-slate-500">
              {slots.length} slot{slots.length !== 1 ? 's' : ''}
              {anyRunning && ' / 실행 중...'}
            </span>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition-colors">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body: Left slots + Right terminal */}
        <div className="flex flex-1 overflow-hidden">
          {/* Left panel: slot list */}
          <div className="w-[260px] border-r border-slate-700 flex flex-col">
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {slots.map(slot => (
                <div
                  key={slot.id}
                  className={`rounded-lg border p-2.5 cursor-pointer transition-colors ${
                    activeSlotId === slot.id
                      ? 'border-indigo-500/50 bg-indigo-500/10'
                      : 'border-slate-700 bg-slate-800/50 hover:border-slate-600'
                  }`}
                  onClick={() => setActiveSlotId(slot.id)}
                >
                  {/* Pipeline select */}
                  <select
                    value={slot.pipelineId}
                    onChange={(e) => {
                      const p = savedPipelines.find(sp => sp.id === e.target.value);
                      updateSlot(slot.id, {
                        pipelineId: e.target.value,
                        pipelineName: p?.name || '',
                      });
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[11px] text-slate-300 focus:outline-none focus:border-indigo-500 mb-1.5"
                  >
                    <option value="">파이프라인 선택...</option>
                    {savedPipelines.map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>

                  {/* Project dir */}
                  <div className="flex items-center gap-1 mb-1.5">
                    <input
                      type="text"
                      value={slot.projectDir}
                      onChange={(e) => updateSlot(slot.id, { projectDir: e.target.value })}
                      onClick={(e) => e.stopPropagation()}
                      placeholder="프로젝트 경로"
                      className="flex-1 min-w-0 px-2 py-1 rounded bg-[#0f172a] border border-slate-700 text-[10px] text-slate-300 placeholder-slate-600 focus:outline-none focus:border-indigo-500 font-mono"
                    />
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const res = await fetch('/api/pick-folder', { method: 'POST' });
                          const data = await res.json();
                          if (data.path) updateSlot(slot.id, { projectDir: data.path });
                        } catch { /* user cancelled */ }
                      }}
                      disabled={slot.status === 'running'}
                      className="px-1.5 py-1 rounded bg-slate-700/50 text-slate-400 hover:text-slate-200 hover:bg-slate-700 transition-colors border border-slate-700 disabled:opacity-40"
                      title="폴더 선택"
                    >
                      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                      </svg>
                    </button>
                  </div>

                  {/* Permission mode */}
                  <div className="flex gap-0.5 mb-1.5">
                    {([
                      ['manual', '수동'],
                      ['safe-auto', '읽기자동'],
                      ['full-auto', '전체자동'],
                    ] as const).map(([mode, label]) => (
                      <button
                        key={mode}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateSlot(slot.id, { permissionMode: mode });
                        }}
                        className={`flex-1 px-1 py-0.5 rounded text-[9px] font-medium transition-colors border ${
                          slot.permissionMode === mode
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

                  {/* Status + delete */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      {statusIcon(slot.status)}
                      <span className={`text-[10px] ${statusColor(slot.status)}`}>
                        {statusLabel(slot.status)}
                      </span>
                      {slot.exitCode != null && slot.status !== 'idle' && (
                        <span className="text-[9px] text-slate-600">
                          (code: {slot.exitCode})
                        </span>
                      )}
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSlot(slot.id);
                      }}
                      disabled={slot.status === 'running'}
                      className="text-slate-600 hover:text-red-400 transition-colors disabled:opacity-40"
                      title="슬롯 삭제"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}

              {slots.length === 0 && (
                <div className="text-center py-8 text-slate-600 text-xs">
                  슬롯을 추가하여 병렬 실행을 구성하세요.
                </div>
              )}
            </div>

            {/* Add slot button */}
            <div className="p-2 border-t border-slate-700">
              <button
                onClick={addSlot}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-slate-700/50 text-xs text-slate-300 hover:bg-slate-700 transition-colors border border-slate-600"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                슬롯 추가
              </button>
            </div>
          </div>

          {/* Right panel: terminal */}
          <div className="flex-1 flex flex-col overflow-hidden">
            {activeSlotId ? (
              <div className="flex-1 flex flex-col p-3">
                <div className="text-[11px] text-slate-500 mb-2">
                  {slots.find(s => s.id === activeSlotId)?.pipelineName || '파이프라인 미선택'} 터미널
                </div>
                {/* Terminal containers - all rendered, only active visible */}
                <div className="flex-1 relative rounded-lg overflow-hidden border border-slate-700" style={{ backgroundColor: '#0f172a' }}>
                  {slots.map(slot => (
                    <div
                      key={slot.id}
                      id={`parallel-term-${slot.id}`}
                      className="absolute inset-0"
                      style={{ display: slot.id === activeSlotId ? 'block' : 'none' }}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <svg className="w-10 h-10 text-slate-700 mx-auto mb-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <p className="text-xs text-slate-600">슬롯을 선택하면 터미널이 표시됩니다.</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-3 border-t border-slate-700">
          <span className="text-[10px] text-slate-500">
            각 슬롯은 독립적인 WebSocket 연결로 병렬 실행됩니다.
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
