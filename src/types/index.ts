import type { Node, Edge } from '@xyflow/react';

export type ModelTier = 'haiku' | 'sonnet' | 'opus' | 'gpt-4o-mini' | 'gpt-4o' | 'gpt-4.1-nano' | 'gpt-4.1-mini' | 'gpt-4.1';

export type AgentCategory =
  | 'execution'
  | 'analysis'
  | 'search'
  | 'research'
  | 'frontend'
  | 'testing'
  | 'security'
  | 'build'
  | 'review'
  | 'planning'
  | 'docs'
  | 'visual'
  | 'data';

export interface AgentDefinition {
  id: string;
  label: string;
  category: AgentCategory;
  defaultModel: ModelTier;
  availableModels: ModelTier[];
  color: string;
  description: string;
}

export interface AgentNodeData {
  agentType: string;
  label: string;
  model: ModelTier;
  prompt: string;
  category: AgentCategory;
  color: string;
  description: string;
  [key: string]: unknown;
}

export type AgentNode = Node<AgentNodeData>;

export interface PipelineStep {
  step: number;
  parallel: boolean;
  agents: {
    nodeId?: string;
    type: string;
    model: ModelTier;
    prompt: string;
    contextFrom?: string;
  }[];
  contextOutputs?: string[];
}

export interface Pipeline {
  name: string;
  steps: PipelineStep[];
}

export interface PresetPipeline {
  id: string;
  name: string;
  description: string;
  nodes: { agentType: string; model?: ModelTier; prompt?: string }[];
  edges: [number, number][];
}

export interface SavedPipeline {
  id: string;
  name: string;
  timestamp: number;
  nodes: Node[];
  edges: Edge[];
}

export interface ExecutionHistory {
  id: string;
  pipelineId: string;
  pipelineName: string;
  timestamp: number;
  status: 'completed' | 'error' | 'cancelled';
  exitCode?: number;
  prompt?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  pipelineId: string;
  pipelineName: string;
  status: 'idle' | 'generating' | 'running' | 'paused' | 'completed' | 'error';
  progress: string;
  memo: string;
  history: ExecutionHistory[];
  canvasNodes?: any[];
  canvasEdges?: any[];
  createdAt: number;
  updatedAt: number;
}

export type StepByStepStatus = 'idle' | 'running' | 'paused' | 'completed' | 'stopped';

export interface StepFeedback {
  stepIndex: number;
  text: string;
  timestamp: number;
}
