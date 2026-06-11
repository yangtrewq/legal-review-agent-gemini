import { DAGPlan, TaskNode, PlanningResult, ClarificationRequest } from '../types/agent';
import { callLLMWithJSON } from './llm';
import { TASK_PLANNER_PROMPT } from '../prompts';
import { skillRegistry } from './skillRegistry';
import { v4 as uuidv4 } from 'uuid';

/**
 * 任务规划组件 (Task Planner)
 * 职责：接收网关确认的合法任务，将审查目标拆解为执行步骤 (DAG)，不涉及底层 API 具体传参。
 */
export class TaskPlanner {
  private plans: Map<string, DAGPlan> = new Map();
  
  /**
   * 生成任务执行图谱 (DAG)
   * @param reviewGoal 宏观审查目标
   * @param sessionId 会话ID
   * @param onEvent 事件回调
   * @param existingPlan 现有计划 (用于重新规划)
   * @param userFeedback 用户反馈 (用于重新规划)
   * @returns DAG 执行计划 或 澄清请求
   */
  public async generatePlan(
    reviewGoal: string, 
    sessionId: string, 
    onEvent?: (event: any) => void,
    existingPlan?: DAGPlan,
    userFeedback?: string
  ): Promise<PlanningResult> {
    const { memoryManager } = await import('./memoryManager');

    // 1. 获取所有可用的技能 (仅保留元数据用于规划约束)
    const availableSkills = skillRegistry.getAllToolSchemas().map(skill => ({
      name: skill.name,
      description: skill.description
    }));
    const skillsJson = JSON.stringify(availableSkills, null, 2);

    const session = memoryManager.getOrCreateSession(sessionId);
    const historyText = session.turns
      .map(t => `${t.role === 'user' ? '用户' : '助手'}: ${t.content}`)
      .join('\n');

    // 2. 组装 Prompt
    const prompt = TASK_PLANNER_PROMPT
      .replace('{{review_goal}}', reviewGoal)
      .replace('{{available_skills}}', skillsJson)
      .replace('{{existing_plan}}', existingPlan ? JSON.stringify(existingPlan, null, 2) : 'None')
      .replace('{{user_feedback}}', userFeedback || 'None')
      .replace('{{session_history}}', historyText);

    // 规划前检查中止
    if (memoryManager.isAborted(sessionId)) {
      throw new Error('用户中止了执行');
    }

    onEvent?.({
      type: 'DEBUG_LOG',
      message: `[TaskPlanner] Full Prompt:\n\n${prompt}`
    });

    // 3. 请求大模型生成决策
    try {
      const result = await callLLMWithJSON(prompt);
      console.log('[TaskPlanner] Raw LLM result:', JSON.stringify(result, null, 2));

      onEvent?.({
        type: 'DEBUG_LOG',
        message: `[TaskPlanner] LLM Response:`,
        payload: JSON.stringify(result, null, 2)
      });
      
      // 4. 处理澄清请求
      if (result.type === 'CLARIFICATION') {
        return {
          type: 'CLARIFICATION',
          message: result.message,
          reasoning: result.reasoning
        } as ClarificationRequest;
      }

      // 5. 解析并构建 DAGPlan 对象
      const planId = uuidv4();
      const nodes: Record<string, TaskNode> = {};
      const entryNodes: string[] = [];

      // 兼容旧版或简化版返回
      const nodesArray = Array.isArray(result) ? result : (result.nodes && Array.isArray(result.nodes) ? result.nodes : []);
      
      if (nodesArray.length === 0) {
        console.warn('[TaskPlanner] LLM generated an empty nodes array. Falling back to clarification.');
        return {
          type: 'CLARIFICATION',
          message: '我没能从您的输入中提取到任何可以拆解的具体任务。能请您更详细地说明需要我做些什么吗？',
          reasoning: 'The planner outputted zero nodes, indicating an actionable task could not be identified.'
        } as ClarificationRequest;
      }

      nodesArray.forEach((node: any) => {
          // 继承旧计划中相同 ID 节点的执行状态与产物
          const oldNode = existingPlan?.nodes[node.id];

          nodes[node.id] = {
            id: node.id,
            name: node.name || node.id || '未知任务',
            description: node.description || '无任务描述',
            goal: node.goal || node.description || '无明确目标',
            dependencies: node.dependencies || [],
            status: oldNode ? oldNode.status : 'PENDING',
            result: oldNode ? oldNode.result : undefined,
          };

          // 如果没有依赖，则为入口节点
          if (!node.dependencies || node.dependencies.length === 0) {
            entryNodes.push(node.id);
          }
      });

      const plan: DAGPlan = {
        planId,
        nodes,
        entryNodes,
        reviewGoal,
      };
      
      this.plans.set(planId, plan);
      return plan;
    } catch (error) {
      console.error('[TaskPlanner] Failed to generate plan:', error);
      throw new Error('Task planning failed');
    }
  }

  public getPlan(planId: string): DAGPlan | undefined {
    return this.plans.get(planId);
  }
}

export const taskPlanner = new TaskPlanner();
