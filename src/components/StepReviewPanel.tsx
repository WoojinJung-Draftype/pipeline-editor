import { useState } from 'react';

interface AgentOutput {
  type: string;
  model: string;
  output: string;
}

interface NextStepAgent {
  nodeId?: string;
  type: string;
  model: string;
  prompt: string;
}

interface StepReviewPanelProps {
  stepIndex: number;
  outputs: AgentOutput[];
  nextStepAgents: NextStepAgent[];
  modifiedPrompts: Record<string, string>;
  onContinue: () => void;
  onContinueWithFeedback: (feedback: string) => void;
  onStop: () => void;
  onModifyPrompt: (nodeId: string, prompt: string) => void;
}

const MODEL_COLORS: Record<string, string> = {
  haiku: 'text-green-400',
  sonnet: 'text-blue-400',
  opus: 'text-purple-400',
};

export default function StepReviewPanel({
  stepIndex,
  outputs,
  nextStepAgents,
  modifiedPrompts,
  onContinue,
  onContinueWithFeedback,
  onStop,
  onModifyPrompt,
}: StepReviewPanelProps) {
  const [feedback, setFeedback] = useState('');
  const [expandedOutputs, setExpandedOutputs] = useState<Set<number>>(new Set([0]));

  const toggleOutput = (idx: number) => {
    setExpandedOutputs((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleContinueWithFeedback = () => {
    if (feedback.trim()) {
      onContinueWithFeedback(feedback.trim());
    } else {
      onContinue();
    }
  };

  return (
    <div className="rounded-lg border border-indigo-500/30 bg-[#0f172a] overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-2.5 bg-indigo-500/10 border-b border-indigo-500/20">
        <svg className="w-4 h-4 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
        </svg>
        <span className="text-xs font-bold text-slate-200">
          {stepIndex + 1}단계 완료
        </span>
        <span className="text-[10px] text-slate-500">
          {outputs.length}개 에이전트 결과
        </span>
      </div>

      {/* Agent outputs */}
      <div className="p-3 space-y-1.5 max-h-[200px] overflow-y-auto border-b border-slate-700/50">
        <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
          에이전트 결과
        </label>
        {outputs.map((out, idx) => (
          <div key={idx} className="rounded border border-slate-700/50">
            <button
              onClick={() => toggleOutput(idx)}
              className="w-full flex items-center justify-between px-3 py-1.5 text-left hover:bg-slate-800/50 transition-colors"
            >
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-green-400">&#9654;</span>
                <span className="text-xs text-slate-300">{out.type}</span>
                <span className={`text-[10px] ${MODEL_COLORS[out.model] ?? 'text-slate-400'}`}>
                  ({out.model})
                </span>
              </div>
              <span className="text-[10px] text-slate-500">
                {expandedOutputs.has(idx) ? '▼' : '▶'}
              </span>
            </button>
            {expandedOutputs.has(idx) && (
              <pre className="px-3 py-2 text-[11px] text-slate-400 font-mono whitespace-pre-wrap border-t border-slate-700/50 bg-slate-900/30 max-h-[120px] overflow-y-auto">
                {out.output}
              </pre>
            )}
          </div>
        ))}
      </div>

      {/* Feedback textarea */}
      <div className="p-3 border-b border-slate-700/50">
        <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
          피드백 (선택)
        </label>
        <textarea
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="다음 단계에 전달할 피드백을 입력하세요..."
          className="w-full h-16 px-3 py-2 rounded-md bg-slate-800/50 border border-slate-700 text-xs text-slate-300 placeholder-slate-600 resize-none focus:outline-none focus:border-indigo-500 transition-colors"
        />
      </div>

      {/* Next step prompt overrides */}
      {nextStepAgents.length > 0 && (
        <div className="p-3 border-b border-slate-700/50">
          <label className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
            다음 단계 프롬프트 (수정 가능)
          </label>
          <div className="space-y-2">
            {nextStepAgents.map((agent) => (
              <div key={agent.nodeId ?? agent.type} className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-300 font-medium">{agent.type}</span>
                  <span className={`text-[10px] ${MODEL_COLORS[agent.model] ?? 'text-slate-400'}`}>
                    ({agent.model})
                  </span>
                  {agent.nodeId && modifiedPrompts[agent.nodeId] !== undefined && (
                    <span className="text-[9px] text-amber-400">(수정됨)</span>
                  )}
                </div>
                <textarea
                  value={
                    agent.nodeId && modifiedPrompts[agent.nodeId] !== undefined
                      ? modifiedPrompts[agent.nodeId]
                      : agent.prompt
                  }
                  onChange={(e) => {
                    if (agent.nodeId) {
                      onModifyPrompt(agent.nodeId, e.target.value);
                    }
                  }}
                  className="w-full h-14 px-2 py-1.5 rounded bg-slate-800/50 border border-slate-700 text-[11px] text-slate-300 placeholder-slate-600 resize-none focus:outline-none focus:border-indigo-500 transition-colors font-mono"
                  placeholder="프롬프트 입력..."
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex items-center gap-2 p-3">
        <button
          onClick={onContinue}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-green-500/20 text-green-300 text-xs font-medium hover:bg-green-500/30 transition-colors border border-green-500/30"
        >
          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
          계속
        </button>
        {feedback.trim() && (
          <button
            onClick={handleContinueWithFeedback}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-500/20 text-indigo-300 text-xs font-medium hover:bg-indigo-500/30 transition-colors border border-indigo-500/30"
          >
            <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
            피드백 반영 후 계속
          </button>
        )}
        <button
          onClick={onStop}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-500/20 text-red-300 text-xs font-medium hover:bg-red-500/30 transition-colors border border-red-500/30 ml-auto"
        >
          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
            <rect x="6" y="6" width="12" height="12" />
          </svg>
          중지
        </button>
      </div>
    </div>
  );
}
