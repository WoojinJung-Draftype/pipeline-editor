import { useState, useRef, useEffect, useCallback } from 'react';
import useProjectStore from '../store/useProjectStore';
import useFlowStore from '../store/useFlowStore';
import { useLocalStorage } from '../hooks/useLocalStorage';
import type { Project } from '../types';

interface ProjectSelectorProps {
  onOpenManager: () => void;
}

export default function ProjectSelector({ onOpenManager }: ProjectSelectorProps) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  const { activeProjectId, setActiveProject, setProjectDir } = useProjectStore();
  const { nodes, edges, setNodes, setEdges } = useFlowStore();
  const { getProjects, getSavedPipelines, updateProject } = useLocalStorage();

  const refreshProjects = useCallback(() => {
    setProjects(getProjects());
  }, [getProjects]);

  useEffect(() => {
    refreshProjects();
  }, [refreshProjects]);

  // Refresh when dropdown opens
  useEffect(() => {
    if (open) refreshProjects();
  }, [open, refreshProjects]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const activeProject = projects.find(p => p.id === activeProjectId) || null;

  const handleSelect = (project: Project) => {
    // Save current canvas to outgoing project
    if (activeProjectId && activeProjectId !== project.id && nodes.length > 0) {
      updateProject(activeProjectId, {
        canvasNodes: JSON.parse(JSON.stringify(nodes)),
        canvasEdges: JSON.parse(JSON.stringify(edges)),
      });
    }

    setActiveProject(project.id);
    if (project.path) setProjectDir(project.path);

    // Load pipeline into canvas
    if (project.pipelineId && project.pipelineId !== '__canvas__') {
      const pipelines = getSavedPipelines();
      const pipeline = pipelines.find(p => p.id === project.pipelineId);
      if (pipeline) {
        setNodes(pipeline.nodes);
        setEdges(pipeline.edges);
      }
    } else if (project.canvasNodes && project.canvasNodes.length > 0) {
      // Restore project's saved canvas
      setNodes(project.canvasNodes);
      setEdges(project.canvasEdges || []);
    }

    setOpen(false);
  };

  const statusInfo = (status: Project['status']): { icon: React.ReactNode; label: string; color: string } => {
    switch (status) {
      case 'idle': return { icon: <span className="text-slate-500 text-[10px]">&#9675;</span>, label: '대기', color: 'text-slate-500' };
      case 'generating': return { icon: <div className="w-2 h-2 border border-amber-400 border-t-transparent rounded-full animate-spin" />, label: 'Pipeline 생성 중', color: 'text-amber-400' };
      case 'running': return { icon: <div className="w-2 h-2 border border-blue-400 border-t-transparent rounded-full animate-spin" />, label: '실행 중', color: 'text-blue-400' };
      case 'paused': return { icon: <span className="text-amber-400 text-[10px]">&#9646;&#9646;</span>, label: '일시정지', color: 'text-amber-400' };
      case 'completed': return { icon: <span className="text-green-400 text-[10px]">&#10003;</span>, label: '완료', color: 'text-green-400' };
      case 'error': return { icon: <span className="text-red-400 text-[10px]">&#10007;</span>, label: '오류', color: 'text-red-400' };
    }
  };

  const shortenPath = (p: string) => {
    if (!p) return '경로 미설정';
    const parts = p.split('/').filter(Boolean);
    if (parts.length <= 2) return p;
    return `.../${parts.slice(-2).join('/')}`;
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors border ${
          activeProject
            ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/30'
            : 'bg-slate-700/50 text-slate-400 border-slate-600 hover:bg-slate-700'
        }`}
      >
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
        </svg>
        <span className="max-w-[120px] truncate">
          {activeProject ? activeProject.name : '프로젝트 선택'}
        </span>
        <svg className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 w-[280px] bg-[#1e293b] border border-slate-700 rounded-lg shadow-xl z-50 overflow-hidden">
          {/* Project list */}
          <div className="max-h-[300px] overflow-y-auto">
            {projects.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-600">
                프로젝트가 없습니다
              </div>
            ) : (
              projects.map(project => (
                <button
                  key={project.id}
                  onClick={() => handleSelect(project)}
                  className={`w-full flex items-start gap-2 px-3 py-2.5 text-left hover:bg-slate-700/50 transition-colors border-b border-slate-700/50 last:border-b-0 ${
                    project.id === activeProjectId ? 'bg-indigo-500/10' : ''
                  }`}
                >
                  <div className="mt-0.5">{statusInfo(project.status).icon}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-200 truncate">{project.name}</span>
                      <span className={`text-[9px] ${statusInfo(project.status).color}`}>{statusInfo(project.status).label}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono truncate">{shortenPath(project.path)}</div>
                    {project.pipelineName && (
                      <div className="text-[10px] text-indigo-400/70 truncate mt-0.5">{project.pipelineName}</div>
                    )}
                  </div>
                  {project.id === activeProjectId && (
                    <svg className="w-3.5 h-3.5 text-indigo-400 mt-0.5 shrink-0" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                    </svg>
                  )}
                </button>
              ))
            )}
          </div>

          {/* Footer: manage button */}
          <div className="border-t border-slate-700 p-2">
            <button
              onClick={() => {
                setOpen(false);
                onOpenManager();
              }}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-700/50 transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              프로젝트 관리
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
