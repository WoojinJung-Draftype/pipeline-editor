import { create } from 'zustand';
import {
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
  type OnConnect,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  MarkerType,
} from '@xyflow/react';
import { AGENT_DEFINITIONS } from '../constants/agents';
import type { AgentNodeData, PresetPipeline } from '../types';

const CANVAS_STORAGE_KEY = 'pipeline-editor-canvas';

let nodeIdCounter = 0;

const getNextId = () => `node_${++nodeIdCounter}`;

function restoreCanvas(): { nodes: Node[]; edges: Edge[] } | null {
  try {
    const raw = localStorage.getItem(CANVAS_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data.nodes && Array.isArray(data.nodes)) {
      // Restore nodeIdCounter to avoid ID collisions
      const maxId = data.nodes.reduce((max: number, n: Node) => {
        const match = n.id.match(/^node_(\d+)$/);
        return match ? Math.max(max, parseInt(match[1], 10)) : max;
      }, 0);
      nodeIdCounter = maxId;
      return { nodes: data.nodes, edges: data.edges || [] };
    }
    return null;
  } catch {
    return null;
  }
}

const restored = restoreCanvas();

interface FlowState {
  nodes: Node[];
  edges: Edge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;

  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  onConnect: OnConnect;
  addNode: (agentType: string, position: { x: number; y: number }) => void;
  updateNodeData: (id: string, data: Partial<AgentNodeData>) => void;
  deleteNode: (id: string) => void;
  setSelectedNode: (id: string | null) => void;
  updateEdgeLabel: (edgeId: string, label: string) => void;
  setSelectedEdge: (id: string | null) => void;
  toggleEdgeBreakpoint: (edgeId: string) => void;
  loadPreset: (preset: PresetPipeline) => void;
  clear: () => void;
  setNodes: (nodes: Node[]) => void;
  setEdges: (edges: Edge[]) => void;
}

const useFlowStore = create<FlowState>((set, get) => ({
  nodes: restored?.nodes ?? [],
  edges: restored?.edges ?? [],
  selectedNodeId: null,
  selectedEdgeId: null,

  onNodesChange: (changes) => {
    set({ nodes: applyNodeChanges(changes, get().nodes) });
  },

  onEdgesChange: (changes) => {
    set({ edges: applyEdgeChanges(changes, get().edges) });
  },

  onConnect: (connection) => {
    const edge = {
      ...connection,
      id: `edge_${connection.source}_${connection.target}`,
      type: 'smoothstep',
      animated: true,
      label: '',
      labelStyle: { fill: '#94a3b8', fontSize: 10 },
      labelBgStyle: { fill: '#1e293b', fillOpacity: 0.8 },
      labelBgPadding: [4, 2] as [number, number],
      markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
      style: { stroke: '#64748b', strokeWidth: 2 },
      data: { contextLabel: '', skipBreakpoint: false },
    };
    set({ edges: addEdge(edge, get().edges) });
  },

  addNode: (agentType, position) => {
    const def = AGENT_DEFINITIONS.find((a) => a.id === agentType);
    if (!def) return;

    const newNode: Node = {
      id: getNextId(),
      type: 'agentNode',
      position,
      data: {
        agentType: def.id,
        label: def.label,
        model: def.defaultModel,
        prompt: '',
        category: def.category,
        color: def.color,
        description: def.description,
      } satisfies AgentNodeData,
    };

    set({ nodes: [...get().nodes, newNode] });
  },

  updateNodeData: (id, data) => {
    set({
      nodes: get().nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...data } } : node
      ),
    });
  },

  deleteNode: (id) => {
    set({
      nodes: get().nodes.filter((n) => n.id !== id),
      edges: get().edges.filter((e) => e.source !== id && e.target !== id),
      selectedNodeId: get().selectedNodeId === id ? null : get().selectedNodeId,
    });
  },

  setSelectedNode: (id) => {
    set({ selectedNodeId: id });
  },

  updateEdgeLabel: (edgeId, label) => {
    set({
      edges: get().edges.map((edge) =>
        edge.id === edgeId
          ? { ...edge, label, data: { ...edge.data, contextLabel: label } }
          : edge
      ),
    });
  },

  setSelectedEdge: (id) => {
    set({ selectedEdgeId: id, selectedNodeId: id ? null : get().selectedNodeId });
  },

  toggleEdgeBreakpoint: (edgeId) => {
    set({
      edges: get().edges.map((edge) => {
        if (edge.id !== edgeId) return edge;
        const currentSkip = (edge.data as { skipBreakpoint?: boolean })?.skipBreakpoint ?? false;
        const newSkip = !currentSkip;
        return {
          ...edge,
          style: newSkip
            ? { stroke: '#22c55e', strokeWidth: 2, strokeDasharray: '6 3' }
            : { stroke: '#64748b', strokeWidth: 2 },
          data: { ...edge.data, skipBreakpoint: newSkip },
        };
      }),
    });
  },

  loadPreset: (preset) => {
    nodeIdCounter = 0;
    const COLS = 2;
    const X_SPACING = 280;
    const Y_SPACING = 120;
    const X_OFFSET = 100;
    const Y_OFFSET = 80;

    const nodes: Node[] = preset.nodes.map((n, i) => {
      const def = AGENT_DEFINITIONS.find((a) => a.id === n.agentType);
      const row = Math.floor(i / COLS);
      const col = i % COLS;
      return {
        id: getNextId(),
        type: 'agentNode',
        position: { x: X_OFFSET + col * X_SPACING, y: Y_OFFSET + row * Y_SPACING },
        data: {
          agentType: n.agentType,
          label: def?.label ?? n.agentType,
          model: n.model ?? def?.defaultModel ?? 'sonnet',
          prompt: n.prompt ?? '',
          category: def?.category ?? 'execution',
          color: def?.color ?? '#3b82f6',
          description: def?.description ?? '',
        } satisfies AgentNodeData,
      };
    });

    const edges: Edge[] = preset.edges.map(([srcIdx, tgtIdx]) => ({
      id: `edge_${nodes[srcIdx].id}_${nodes[tgtIdx].id}`,
      source: nodes[srcIdx].id,
      target: nodes[tgtIdx].id,
      type: 'smoothstep',
      animated: true,
      label: '',
      labelStyle: { fill: '#94a3b8', fontSize: 10 },
      labelBgStyle: { fill: '#1e293b', fillOpacity: 0.8 },
      labelBgPadding: [4, 2] as [number, number],
      markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
      style: { stroke: '#64748b', strokeWidth: 2 },
      data: { contextLabel: '' },
    }));

    set({ nodes, edges, selectedNodeId: null, selectedEdgeId: null });
  },

  clear: () => {
    nodeIdCounter = 0;
    localStorage.removeItem(CANVAS_STORAGE_KEY);
    set({ nodes: [], edges: [], selectedNodeId: null, selectedEdgeId: null });
  },

  setNodes: (nodes) => set({ nodes }),
  setEdges: (edges) => set({ edges }),
}));

// Auto-save canvas to localStorage (debounced)
let saveTimer: ReturnType<typeof setTimeout> | null = null;
useFlowStore.subscribe((state) => {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(
        CANVAS_STORAGE_KEY,
        JSON.stringify({ nodes: state.nodes, edges: state.edges })
      );
    } catch {
      // Ignore storage errors
    }
  }, 500);
});

export default useFlowStore;
