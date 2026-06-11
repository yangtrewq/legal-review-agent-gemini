import { DAGPlan, PlanningResult } from '../types/agent';

/**
 * 任务规划注册中心与存储层 (Task Planner Store)
 * 已升级为配合 Agent Loop 自主编排的极简轻量级存储。
 */
export class TaskPlanner {
  private plans: Map<string, DAGPlan> = new Map();

  /**
   * 保存或更新一个 DAG 看板
   */
  public savePlan(plan: DAGPlan): void {
    this.plans.set(plan.planId, plan);
  }

  /**
   * 获取指定的 DAG 看板
   */
  public getPlan(planId: string): DAGPlan | undefined {
    return this.plans.get(planId);
  }

  /**
   * 兼容原有接口：支持在非自主规划链路下的默认计划构建
   */
  public async generatePlan(
    reviewGoal: string, 
    sessionId: string, 
    onEvent?: (event: any) => void,
    existingPlan?: DAGPlan,
    userFeedback?: string
  ): Promise<PlanningResult> {
    const { v4: uuidv4 } = await import('uuid');
    
    // 如果有老计划，优先延续
    if (existingPlan) {
      return existingPlan;
    }

    // 初始化一个全新的空白规划模板，交给 Agent 自主规划
    const planId = uuidv4();
    const plan: DAGPlan = {
      planId,
      nodes: {},
      entryNodes: [],
      reviewGoal,
    };

    this.savePlan(plan);
    return plan;
  }
}

export const taskPlanner = new TaskPlanner();
