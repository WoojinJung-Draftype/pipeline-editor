import { useCallback } from 'react';
import type { Node, Edge } from '@xyflow/react';
import type { SavedPipeline, Project } from '../types';

const STORAGE_KEY = 'pipeline-editor-saved';
const PROJECTS_KEY = 'pipeline-editor-projects';

export function useLocalStorage() {
  const getSavedPipelines = useCallback((): SavedPipeline[] => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }, []);

  const savePipeline = useCallback(
    (name: string, nodes: Node[], edges: Edge[]) => {
      const saved = getSavedPipelines();
      const newEntry: SavedPipeline = {
        id: `save_${Date.now()}`,
        name,
        timestamp: Date.now(),
        nodes,
        edges,
      };
      saved.unshift(newEntry);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      return newEntry;
    },
    [getSavedPipelines]
  );

  const deletePipeline = useCallback(
    (id: string) => {
      const saved = getSavedPipelines().filter((s) => s.id !== id);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    },
    [getSavedPipelines]
  );

  const getProjects = useCallback((): Project[] => {
    try {
      const raw = localStorage.getItem(PROJECTS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }, []);

  const saveProject = useCallback((project: Project) => {
    const projects = getProjects();
    const idx = projects.findIndex(p => p.id === project.id);
    if (idx >= 0) {
      projects[idx] = { ...project, updatedAt: Date.now() };
    } else {
      projects.push(project);
    }
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  }, [getProjects]);

  const deleteProject = useCallback((id: string) => {
    const projects = getProjects().filter(p => p.id !== id);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  }, [getProjects]);

  const updateProject = useCallback((id: string, updates: Partial<Project>) => {
    const projects = getProjects();
    const idx = projects.findIndex(p => p.id === id);
    if (idx >= 0) {
      projects[idx] = { ...projects[idx], ...updates, updatedAt: Date.now() };
      localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
    }
  }, [getProjects]);

  return { getSavedPipelines, savePipeline, deletePipeline, getProjects, saveProject, deleteProject, updateProject };
}
