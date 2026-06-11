/**
 * 核心架构类型定义 (Core Architecture Types)
 */

// 1. 意图路由 (Intent Routing)
export type MacroIntent = 'COMPLEX_TASK' | 'CHITCHAT' | 'OUT_OF_SCOPE';

export interface IntentRouteResult {
  intent: MacroIntent;
  confidence: number;
  reasoning: string;
}

// 2. 任务规划 (Task Planner - DAG)
export type TaskStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SUSPENDED_FOR_HITL';

export interface TaskNode {
  id: string;
  name: string;
  description: string;
  goal: string; // 新增：该节点的显性化目标与完结标准
  dependencies: string[]; // 依赖的 Task ID 列表
  status: TaskStatus;
  result?: any;
}

export interface DAGPlan {
  planId: string;
  nodes: Record<string, TaskNode>;
  entryNodes: string[]; // 没有依赖的起始节点
  reviewGoal?: string;
}

export interface ClarificationRequest {
  type: 'CLARIFICATION';
  message: string;
  reasoning: string;
}

export type PlanningResult = DAGPlan | ClarificationRequest;

// 3. 技能与工具注册表 (Skill & Tool Registry)
export interface ToolParameter {
  type: string;
  description: string;
  required: boolean;
  enum?: string[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
}

// 4. 记忆管理 (Memory Management)
export interface WorkingMemory {
  metadata: Record<string, any>;
  nodeObservations: Record<string, any[]>;  // 节点内的工具调用历史与观察结果 (闭环反馈)
  missingSlots: string[]; // 缺失的必填槽位
}

export interface SessionMemory {
  sessionId: string;
  turns: {
    role: 'user' | 'agent' | 'system';
    content: string;
    timestamp: number;
  }[];
  projectState: Record<string, any>;
  intermediateResults: Record<string, Record<string, any>>; // 按 planId 隔离的产物存储
}

// 5. 认知循环引擎 (Agentic Loop)
export type AgentActionType = 'CALL_TOOL' | 'UPDATE_PLAN' | 'START_SUBTASK' | 'COMPLETE_SUBTASK' | 'END';

export interface AgentDecision {
  currentGoalCheck?: string;
  isGoalMet?: boolean;
  action: AgentActionType;
  targetSubtaskId?: string; // 当前关联处理的子任务ID
  planUpdate?: TaskNode[]; // 动态更新的子任务列表
  subtaskResult?: any; // COMPLETE_SUBTASK 时的文字成果
  toolName?: string;
  toolArgs?: Record<string, any>;
  messageToUser?: string;
  reasoning: string;
}

// 6. 工具执行网关 (Tool Executor)
export class ToolExecutionError extends Error {
  constructor(public toolName: string, message: string, public isRecoverable: boolean) {
    super(`[ToolExecutionError - ${toolName}] ${message}`);
    this.name = 'ToolExecutionError';
  }
}

// 7. 实时事件推送 (SSE Events)
export type AgentEventType = 
  | 'PLAN_GENERATED' 
  | 'NODE_STARTED' 
  | 'NODE_COMPLETED' 
  | 'NODE_SUSPENDED'
  | 'NODE_FAILED' 
  | 'NODE_ACTION'
  | 'EXECUTION_FINISHED' 
  | 'BYPASS' 
  | 'ERROR'
  | 'DEBUG_LOG';

export interface AgentEvent {
  type: AgentEventType;
  planId?: string;
  data?: any;
  nodeId?: string;
  nodeName?: string;
  callId?: string;
  toolName?: string;
  toolArgs?: any;
  toolStatus?: 'calling' | 'success' | 'error';
  toolResult?: any;
  result?: any;
  results?: any;
  error?: string;
  message?: string;
  messageToUser?: string;
  reasoning?: string;
  payload?: string;
  status?: 'SUCCESS' | 'FAILED' | 'SUSPENDED';
}
