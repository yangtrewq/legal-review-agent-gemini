import { DAGPlan, TaskNode, WorkingMemory, AgentEvent } from '../types/agent';
import { cognitiveEngine } from './cognitiveEngine';
import { toolExecutor } from './toolExecutor';
import { memoryManager } from './memoryManager';
import { v4 as uuidv4 } from 'uuid';

/**
 * Agent 编排器 (Orchestrator)
 * 职责：将 Intent Routing, Task Planning, Agentic Loop 和 Tool Executor 串联起来。
 */
export class AgentOrchestrator {
  /**
   * 执行一个 DAG 计划
   */
  public async executePlan(plan: DAGPlan, sessionId: string, onEvent?: (event: AgentEvent) => void): Promise<any> {
    const executionStartTime = Date.now();
    console.log(`[Orchestrator] Starting execution for plan: ${plan.planId} at ${executionStartTime}`);
    
    // 1. 初始化或获取工作区记忆
    let workingMemory = memoryManager.getOrCreateWorkingMemory(plan.planId);
    
    // 2. 拓扑排序执行引擎
    const executedNodes = new Set<string>();
    let hasPendingNodes = true;
    
    // 定义一个检查中止的辅助函数
    const checkAbort = () => {
      const abortTime = memoryManager.getAbortTimestamp(sessionId);
      return abortTime !== undefined && abortTime > executionStartTime;
    };

    while (hasPendingNodes) {
      // 检查中止信号
      if (checkAbort()) {
        console.log(`[Orchestrator] Execution aborted by user for session: ${sessionId}`);
        memoryManager.addSessionTurn(sessionId, 'system', '[用户中止了本次执行]');
        onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: '用户中止了执行' });
        return { status: 'CANCELLED', planId: plan.planId };
      }

      hasPendingNodes = false;
      let executedInThisIteration = false;
      
      for (const nodeId of Object.keys(plan.nodes)) {
        const node = plan.nodes[nodeId];
        
        if (node.status === 'COMPLETED' || node.status === 'RUNNING') {
          continue;
        }

        const canRun = node.dependencies.every(depId => plan.nodes[depId].status === 'COMPLETED');
        
        if (canRun) {
          hasPendingNodes = true;
          executedInThisIteration = true;
          node.status = 'RUNNING';
          onEvent?.({ type: 'NODE_STARTED', nodeId: node.id, nodeName: node.name, planId: plan.planId });
          
          try {
            // 委托给 CognitiveEngine 执行节点
            const nodeResult = await cognitiveEngine.executeNode(
              node, 
              workingMemory, 
              sessionId, 
              executionStartTime, 
 checkAbort, 
              onEvent
            );
            
            if (checkAbort()) {
              console.log(`[Orchestrator] Node ${node.id} finished but session was aborted. Suppressing completion.`);
              node.status = 'PENDING';
              return { status: 'SUSPENDED', planId: plan.planId };
            }

            if (nodeResult.status === 'SUSPENDED') {
              console.log(`[Orchestrator] Plan execution suspended at node ${node.id}`);
              onEvent?.({ type: 'EXECUTION_FINISHED', status: 'SUSPENDED' });
              return { status: 'SUSPENDED', planId: plan.planId, suspendedNodeId: node.id };
            }

            if (nodeResult.status === 'REPLAN') {
              console.log(`[Orchestrator] Triggering re-planning for session ${sessionId}`);
              
              const { taskPlanner } = await import('./taskPlanner');
              const oldPlanId = plan.planId;
              const planningResult = await taskPlanner.generatePlan(
                plan.reviewGoal || workingMemory.metadata.reviewGoal || '任务执行', 
                sessionId,
                onEvent,
                plan,
                nodeResult.reasoning
              );

              if ('type' in planningResult && planningResult.type === 'CLARIFICATION') {
                console.log(`[Orchestrator] Planner requested clarification: ${planningResult.message}`);
                
                const wm = memoryManager.getOrCreateWorkingMemory(plan.planId);
                wm.metadata.isAwaitingPlannerClarification = true;

                onEvent?.({
                  type: 'NODE_SUSPENDED',
                  nodeId: node.id,
                  nodeName: node.name,
                  messageToUser: planningResult.message,
                  reasoning: planningResult.reasoning,
                  planId: plan.planId
                });

                memoryManager.addSessionTurn(sessionId, 'agent', `[规划挂起] ${planningResult.message}`);
                onEvent?.({ type: 'EXECUTION_FINISHED', status: 'SUSPENDED', planId: plan.planId });
                return { status: 'SUSPENDED', planId: plan.planId, suspendedNodeId: node.id };
              }

              const newPlan = planningResult as DAGPlan;
              onEvent?.({ type: 'PLAN_GENERATED', data: newPlan });
              
              const oldWm = memoryManager.getWorkingMemory(oldPlanId);
              const newWm = memoryManager.getOrCreateWorkingMemory(newPlan.planId);
              if (oldWm) {
                newWm.nodeObservations = { ...oldWm.nodeObservations };
                newWm.metadata = { ...oldWm.metadata, planId: newPlan.planId };
                workingMemory = newWm;
              }

              plan = newPlan;
              hasPendingNodes = true;
              executedInThisIteration = true;
              break; 
            }

            node.status = 'COMPLETED';
            const session = memoryManager.getOrCreateSession(sessionId);
            const planResults = session.intermediateResults[plan.planId] || {};
            const nodeResultText = planResults[node.id] || "任务已完成";
            
            memoryManager.addSessionTurn(sessionId, 'agent', `[任务完成: ${node.name}]\n${nodeResultText}`);

            onEvent?.({ 
              type: 'NODE_COMPLETED', 
              nodeId: node.id, 
              nodeName: node.name,
              result: nodeResultText,
              reasoning: nodeResult.reasoning,
              planId: plan.planId
            });
          } catch (error: any) {
            if (checkAbort()) {
              console.log(`[Orchestrator] Node ${node.id} failed but session was aborted. Suppressing error.`);
              node.status = 'PENDING';
              return { status: 'SUSPENDED', planId: plan.planId };
            }

            console.error(`[Orchestrator] Node ${node.id} failed:`, error);
            node.status = 'FAILED';
            onEvent?.({ type: 'NODE_FAILED', nodeId: node.id, nodeName: node.name, error: error.message, planId: plan.planId });
            onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: error.message, planId: plan.planId });
            return { status: 'FAILED', planId: plan.planId, error: error.message };
          }
        } else {
          const hasFailedDependency = node.dependencies.some(depId => plan.nodes[depId].status === 'FAILED');
          if (hasFailedDependency) {
            console.error(`[Orchestrator] Node ${node.id} cancelled because a dependency failed.`);
            node.status = 'FAILED';
            continue;
          }

          if (node.status === 'PENDING') {
            hasPendingNodes = true;
          }
        }
      }

      const anyNodeRunning = Object.values(plan.nodes).some(n => n.status === 'RUNNING');
      if (hasPendingNodes && !executedInThisIteration && !anyNodeRunning) {
        console.error(`[Orchestrator] Deadlock detected or no progress possible for plan ${plan.planId}. Breaking loop.`);
        onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: '任务执行陷入死锁，可能是循环依赖或依赖节点不存在。', planId: plan.planId });
        return { status: 'FAILED', planId: plan.planId, error: 'Deadlock detected' };
      }
    }

    console.log(`[Orchestrator] Plan ${plan.planId} execution finished successfully.`);
    const session = memoryManager.getOrCreateSession(sessionId);
    const planResults = session.intermediateResults[plan.planId] || {};
    onEvent?.({ type: 'EXECUTION_FINISHED', status: 'SUCCESS', results: planResults, planId: plan.planId });
    return { status: 'SUCCESS', planId: plan.planId, results: planResults };
  }

}

export const agentOrchestrator = new AgentOrchestrator();
