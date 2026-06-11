import { WorkingMemory, SessionMemory } from '../types/agent';

/**
 * 记忆管理组件 (Memory Management)
 * 职责：管理长记忆、会话记忆与工作区记忆。
 */
export class MemoryManager {
  // 模拟内存存储，实际生产环境应使用 Redis/Database
  private workingMemories: Map<string, WorkingMemory> = new Map();
  private sessionMemories: Map<string, SessionMemory> = new Map();
  private abortSignals: Map<string, number> = new Map(); // sessionId -> timestamp

  /**
   * 记录中止信号
   */
  public setAbortSignal(sessionId: string) {
    this.abortSignals.set(sessionId, Date.now());
  }

  /**
   * 检查并清除中止信号
   */
  public checkAndClearAbort(sessionId: string): boolean {
    if (this.abortSignals.has(sessionId)) {
      this.abortSignals.delete(sessionId);
      return true;
    }
    return false;
  }

  /**
   * 获取中止信号的时间戳
   */
  public getAbortTimestamp(sessionId: string): number | undefined {
    return this.abortSignals.get(sessionId);
  }

  /**
   * 仅检查中止信号是否存在
   */
  public isAborted(sessionId: string): boolean {
    return this.abortSignals.has(sessionId);
  }

  // ============================================================================
  // 工作区记忆 (Working Memory) - 任务生命周期内暂存
  // ============================================================================
  
  public initWorkingMemory(planId: string): WorkingMemory {
    const wm: WorkingMemory = {
      metadata: { planId },
      nodeObservations: {},
      missingSlots: []
    };
    this.workingMemories.set(planId, wm);
    return wm;
  }

  public getOrCreateWorkingMemory(planId: string): WorkingMemory {
    let wm = this.workingMemories.get(planId);
    if (!wm) {
      wm = this.initWorkingMemory(planId);
    }
    return wm;
  }

  public getWorkingMemory(planId: string): WorkingMemory | undefined {
    return this.workingMemories.get(planId);
  }

  public updateSessionTaskResult(sessionId: string, planId: string, taskId: string, result: any) {
    const session = this.getOrCreateSession(sessionId);
    if (!session.intermediateResults[planId]) {
      session.intermediateResults[planId] = {};
    }
    session.intermediateResults[planId][taskId] = result;
  }

  public addNodeObservation(planId: string, taskId: string, observation: any) {
    const wm = this.workingMemories.get(planId);
    if (wm) {
      if (!wm.nodeObservations[taskId]) {
        wm.nodeObservations[taskId] = [];
      }
      wm.nodeObservations[taskId].push(observation);
    }
  }

  public clearWorkingMemory(planId: string) {
    this.workingMemories.delete(planId);
  }

  // ============================================================================
  // 会话与项目记忆 (Session/Project Memory) - 多轮博弈历史
  // ============================================================================

  public getOrCreateSession(sessionId: string): SessionMemory {
    if (!this.sessionMemories.has(sessionId)) {
      this.sessionMemories.set(sessionId, {
        sessionId,
        turns: [],
        projectState: {},
        intermediateResults: {}
      });
    }
    return this.sessionMemories.get(sessionId)!;
  }

  public addSessionTurn(sessionId: string, role: 'user' | 'agent' | 'system', content: string) {
    const session = this.getOrCreateSession(sessionId);
    session.turns.push({
      role,
      content,
      timestamp: Date.now()
    });
  }
}

export const memoryManager = new MemoryManager();
