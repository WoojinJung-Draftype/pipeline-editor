import { useState, useEffect } from 'react';

interface CostDashboardProps {
  open: boolean;
  onClose: () => void;
}

interface CostData {
  totalCost: number;
  totalCalls: number;
  sessions: number;
  avgPerSession: number;
  lastHourCost: number;
  todayCost: number;
  byModel: Array<{ name: string; cost: number; count: number; pct: number }>;
  byAgent: Array<{ name: string; cost: number; count: number; pct: number }>;
  byDay: Array<{ date: string; cost: number; count: number }>;
  byHour: Array<{ hour: number; cost: number; count: number }>;
}

type TabType = 'summary' | 'models' | 'agents' | 'timeline';
type PeriodType = 'today' | 'week' | 'month' | 'all';

export default function CostDashboard({ open, onClose }: CostDashboardProps) {
  const [tab, setTab] = useState<TabType>('summary');
  const [period, setPeriod] = useState<PeriodType>('week');
  const [data, setData] = useState<CostData | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchData = async () => {
    try {
      setLoading(true);
      const response = await fetch(`/api/cost-data?period=${period}`);
      const json = await response.json();
      setData(json);
    } catch (error) {
      console.error('Failed to fetch cost data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      fetchData();
      const interval = setInterval(fetchData, 60000);
      return () => clearInterval(interval);
    }
  }, [open, period]);

  if (!open) return null;

  const formatCost = (cost: number): string => {
    if (cost < 0.01) {
      return `$${cost.toFixed(6)}`;
    }
    return `$${cost.toFixed(4)}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="w-[800px] max-h-[85vh] bg-[#1e293b] border border-slate-700 rounded-xl shadow-2xl flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-700">
          <h2 className="text-sm font-bold text-slate-200">OMC Cost Dashboard</h2>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition-colors">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Period Filter */}
        <div className="flex gap-1 px-4 pt-3">
          {(['today', 'week', 'month', 'all'] as PeriodType[]).map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                period === p
                  ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                  : 'text-slate-400 hover:text-slate-300 border border-transparent'
              }`}
            >
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </button>
          ))}
        </div>

        {/* Tabs */}
        <div className="flex gap-1 px-4 pt-3">
          {(['summary', 'models', 'agents', 'timeline'] as TabType[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                tab === t
                  ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                  : 'text-slate-400 hover:text-slate-300 border border-transparent'
              }`}
            >
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 p-4 overflow-auto">
          {loading && !data ? (
            <div className="flex items-center justify-center h-full text-slate-400 text-sm">Loading...</div>
          ) : data ? (
            <>
              {tab === 'summary' && (
                <div className="grid grid-cols-2 gap-4">
                  <div className="p-4 rounded-lg bg-[#0f172a] border border-yellow-500/30">
                    <div className="text-xs text-slate-400 mb-1">Total Cost</div>
                    <div className="text-2xl font-bold text-yellow-300">{formatCost(data.totalCost)}</div>
                    <div className="text-[10px] text-slate-500 mt-1">{data.totalCalls.toLocaleString()} calls / {data.sessions} sessions</div>
                  </div>
                  <div className="p-4 rounded-lg bg-[#0f172a] border border-green-500/30">
                    <div className="text-xs text-slate-400 mb-1">Today</div>
                    <div className="text-2xl font-bold text-green-300">{formatCost(data.todayCost)}</div>
                    <div className="text-[10px] text-slate-500 mt-1">Current day spending</div>
                  </div>
                  <div className="p-4 rounded-lg bg-[#0f172a] border border-cyan-500/30">
                    <div className="text-xs text-slate-400 mb-1">Last Hour</div>
                    <div className="text-2xl font-bold text-cyan-300">{formatCost(data.lastHourCost)}</div>
                    <div className="text-[10px] text-slate-500 mt-1">Recent activity</div>
                  </div>
                  <div className="p-4 rounded-lg bg-[#0f172a] border border-indigo-500/30">
                    <div className="text-xs text-slate-400 mb-1">Avg per Session</div>
                    <div className="text-2xl font-bold text-indigo-300">{formatCost(data.avgPerSession)}</div>
                    <div className="text-[10px] text-slate-500 mt-1">Average cost efficiency</div>
                  </div>
                </div>
              )}

              {tab === 'models' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-4 gap-2 text-[10px] font-medium text-slate-500 px-2">
                    <div>Model</div>
                    <div className="text-right">Cost</div>
                    <div className="text-right">Calls</div>
                    <div className="text-right">%</div>
                  </div>
                  {data.byModel.map((model, i) => (
                    <div key={i} className="p-3 rounded-lg bg-[#0f172a] border border-slate-700">
                      <div className="grid grid-cols-4 gap-2 text-xs mb-2">
                        <div className="text-slate-200 font-medium">{model.name}</div>
                        <div className="text-right text-slate-300">{formatCost(model.cost)}</div>
                        <div className="text-right text-slate-400">{model.count.toLocaleString()}</div>
                        <div className="text-right text-slate-400">{model.pct.toFixed(1)}%</div>
                      </div>
                      <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-indigo-500 to-purple-500"
                          style={{ width: `${model.pct}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {tab === 'agents' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-4 gap-2 text-[10px] font-medium text-slate-500 px-2">
                    <div>Agent</div>
                    <div className="text-right">Cost</div>
                    <div className="text-right">Calls</div>
                    <div className="text-right">%</div>
                  </div>
                  <div className="max-h-[400px] overflow-auto space-y-2">
                    {data.byAgent.map((agent, i) => (
                      <div key={i} className="p-3 rounded-lg bg-[#0f172a] border border-slate-700">
                        <div className="grid grid-cols-4 gap-2 text-xs mb-2">
                          <div className="text-slate-200 font-medium">{agent.name}</div>
                          <div className="text-right text-slate-300">{formatCost(agent.cost)}</div>
                          <div className="text-right text-slate-400">{agent.count.toLocaleString()}</div>
                          <div className="text-right text-slate-400">{agent.pct.toFixed(1)}%</div>
                        </div>
                        <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-blue-500 to-cyan-500"
                            style={{ width: `${agent.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'timeline' && (
                <div className="space-y-3">
                  <div className="text-xs font-medium text-slate-400 mb-3">Daily Cost Breakdown</div>
                  <div className="space-y-2 max-h-[400px] overflow-auto">
                    {data.byDay.map((day, i) => {
                      const maxCost = Math.max(...data.byDay.map((d) => d.cost));
                      const widthPct = (day.cost / maxCost) * 100;
                      return (
                        <div key={i} className="flex items-center gap-3">
                          <div className="text-[10px] text-slate-500 w-24 shrink-0">{day.date}</div>
                          <div className="flex-1 h-8 bg-slate-800 rounded-md overflow-hidden relative">
                            <div
                              className="h-full bg-gradient-to-r from-emerald-500 to-teal-500 flex items-center justify-end pr-2"
                              style={{ width: `${widthPct}%` }}
                            >
                              <span className="text-[10px] font-medium text-white">{formatCost(day.cost)}</span>
                            </div>
                          </div>
                          <div className="text-[10px] text-slate-500 w-16 shrink-0 text-right">{day.count} calls</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-center h-full text-slate-400 text-sm">No data available</div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-4 border-t border-slate-700">
          <span className="text-[10px] text-slate-500">Auto-refreshes every 60 seconds</span>
          <span className="text-[10px] text-slate-500">Last updated: {loading ? 'Updating...' : new Date().toLocaleTimeString()}</span>
        </div>
      </div>
    </div>
  );
}
