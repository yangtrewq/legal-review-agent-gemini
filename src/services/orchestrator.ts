import { DAGPlan, TaskNode, WorkingMemory, AgentEvent, AgentDecision } from '../types/agent';
import { cognitiveEngine } from './cognitiveEngine';
import { toolExecutor } from './toolExecutor';
import { memoryManager } from './memoryManager';
import { v4 as uuidv4 } from 'uuid';

/**
 * Agent 编排器 (Orchestrator)
 * 职责：连接认知循环、管理全自主执行。整个任务的推进全盘委派给 Agent 认知决策。
 * 已装备死锁与状态环路保护（Deadlock & Cycle Protection Layer）。
 */
export class AgentOrchestrator {
  /**
   * 执行一个自主认知流。
   * 如果传入的 plan 为空，或者已经有在进行中的 Plan，我们都会在循环中继续对其进行动态更新或直接执行。
   */
  public async executePlan(plan: DAGPlan, sessionId: string, onEvent?: (event: AgentEvent) => void): Promise<any> {
    const executionStartTime = Date.now();
    console.log(`[Orchestrator] Starting autonomous cognitive loop for plan: ${plan.planId}`);
    
    // 1. 初始化或获取工作区记忆
    let workingMemory = memoryManager.getOrCreateWorkingMemory(plan.planId);
    
    // 定义安全阈值：最大物理状态转移轮数，防止发散死循环
    const MAX_PHYSICAL_TURNS = 20;
    let turn = 0;
    
    // 连续重复决策安全锁控制指标
    let lastDecisionKey = '';
    let duplicateDecisionCount = 0;

    const checkAbort = () => {
      const abortTime = memoryManager.getAbortTimestamp(sessionId);
      return abortTime !== undefined && abortTime > executionStartTime;
    };

    while (turn < MAX_PHYSICAL_TURNS) {
      if (checkAbort()) {
        console.log(`[Orchestrator] Execution aborted by user.`);
        memoryManager.addSessionTurn(sessionId, 'system', '[用户中止了本次执行]');
        onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: '用户中止了执行', planId: plan.planId });
        return { status: 'CANCELLED', planId: plan.planId };
      }

      turn++;
      console.log(`[Orchestrator] Autonomous Turn ${turn}/${MAX_PHYSICAL_TURNS}`);

      // 2. 调用认知引擎获取下一步动作
      let decision: AgentDecision;
      try {
        const macroGoal = plan.reviewGoal || workingMemory.metadata.reviewGoal || '法律文本分析与风险识别';
        decision = await cognitiveEngine.decideNextAction(
          macroGoal,
          plan,
          workingMemory,
          sessionId,
          onEvent
        );
      } catch (error: any) {
        console.error(`[Orchestrator] Cognition failed inside loop:`, error);
        onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: error.message, planId: plan.planId });
        return { status: 'FAILED', planId: plan.planId, error: error.message };
      }

      // 如果模型说阶段总目标达成
      if (decision.isGoalMet && decision.action !== 'END') {
        console.warn(`[Orchestrator] Model checked GoalMet but action was ${decision.action}. Forcing END.`);
        decision.action = 'END';
      }

      // 2.5 检查连续重复决策死锁保护 (Deadlock Breakout Protocol)
      const decisionKey = JSON.stringify({
        action: decision.action,
        targetSubtaskId: decision.targetSubtaskId,
        toolName: decision.toolName,
        toolArgs: decision.toolArgs,
        isGoalMet: decision.isGoalMet
      });

      if (decisionKey === lastDecisionKey) {
        duplicateDecisionCount++;
      } else {
        lastDecisionKey = decisionKey;
        duplicateDecisionCount = 0;
      }

      if (duplicateDecisionCount >= 2) {
        console.warn(`[Orchestrator] CRITICAL: LLM generated identical consecutive decision "${decision.action}" twice. Forcing user consultation.`);
        const breakMessage = `系统在自动循环中检测到执行死锁 ([${decision.action}] 动作连续 3 轮无实质变化)。自主攻坚已安全挂载。请您在此处提供进一步的具体法务指示，协助系统打破死结并延续执行。`;
        
        if (decision.targetSubtaskId && plan.nodes[decision.targetSubtaskId]) {
          const targetNode = plan.nodes[decision.targetSubtaskId];
          targetNode.status = 'SUSPENDED_FOR_HITL';
          onEvent?.({
            type: 'NODE_SUSPENDED',
            nodeId: targetNode.id,
            nodeName: targetNode.name,
            messageToUser: breakMessage,
            reasoning: '系统自动中断了连续重复决策的死循环，进入 HitL 挂载。',
            planId: plan.planId
          });
        } else {
          onEvent?.({
            type: 'NODE_SUSPENDED',
            nodeId: 'session_suspend',
            nodeName: '交互收集',
            messageToUser: breakMessage,
            reasoning: '系统自动中断了连续重复决策的死循环，进入 HitL 挂载。',
            planId: plan.planId
          });
        }
        
        memoryManager.addSessionTurn(sessionId, 'agent', `[交互挂起] ${breakMessage}`);
        onEvent?.({ type: 'EXECUTION_FINISHED', status: 'SUSPENDED', planId: plan.planId });
        return { status: 'SUSPENDED', planId: plan.planId };
      }

      // 3. 分支状态机处理不同的 Action
      switch (decision.action) {
        case 'UPDATE_PLAN': {
          console.log(`[Orchestrator] Action UPDATE_PLAN received.`);
          const nodesArr = decision.planUpdate || [];
          if (nodesArr.length === 0) {
            console.warn(`[Orchestrator] UPDATE_PLAN provided empty nodes. Asking model to continue...`);
            break;
          }

          // 清理/更新 plan 里的 nodes 节点
          const newNodes: Record<string, TaskNode> = {};
          const entryNodes: string[] = [];

          nodesArr.forEach((nodeJson: any) => {
            const oldNode = plan.nodes[nodeJson.id];
            newNodes[nodeJson.id] = {
              id: nodeJson.id,
              name: nodeJson.name || '未命名子任务',
              description: nodeJson.description || '',
              goal: nodeJson.goal || '',
              dependencies: nodeJson.dependencies || [],
              // 继承已有节点状态，防止把已经完成的任务状态重置
              status: oldNode ? oldNode.status : 'PENDING',
              result: oldNode ? oldNode.result : undefined,
            };

            if (!nodeJson.dependencies || nodeJson.dependencies.length === 0) {
              entryNodes.push(nodeJson.id);
            }
          });

          // 保留未被包含但在已有 plan 中属于完成状态的节点，避免意外被裁剪导致 UI 问题
          Object.entries(plan.nodes).forEach(([oldId, oldNode]) => {
            if (oldNode.status === 'COMPLETED' && !newNodes[oldId]) {
              newNodes[oldId] = oldNode;
            }
          });

          // 判断计划架构是否发生了实质变化
          let planChanged = false;
          const oldNodeIds = Object.keys(plan.nodes);
          const newNodeIds = Object.keys(newNodes);

          if (oldNodeIds.length !== newNodeIds.length) {
            planChanged = true;
          } else {
            for (const id of newNodeIds) {
              const oldN = plan.nodes[id];
              const newN = newNodes[id];
              if (!oldN || 
                  oldN.name !== newN.name || 
                  oldN.description !== newN.description || 
                  oldN.goal !== newN.goal ||
                  JSON.stringify(oldN.dependencies) !== JSON.stringify(newN.dependencies)) {
                planChanged = true;
                break;
              }
            }
          }

          plan.nodes = newNodes;
          plan.entryNodes = entryNodes;

          console.log(`[Orchestrator] Updated plan with ${Object.keys(newNodes).length} nodes. Changed: ${planChanged}`);
          
          if (planChanged) {
            // 给前端打广播重新加载看板
            onEvent?.({ type: 'PLAN_GENERATED', data: plan });
          } else {
            // 未发生实质改动，注入警告观测记录阻止盲目重复
            memoryManager.addNodeObservation(plan.planId, 'session_suspend', {
              turn,
              action: 'UPDATE_PLAN',
              status: 'WARNING',
              result: `系统提示：您更新的计划架构与现有看板100%一致（无实质改动）。如果无需增减子阶段任务，请直接通过 START_SUBTASK 启动未完成节点或通过 CALL_TOOL 攻坚。`
            });
          }

          if (decision.messageToUser) {
            onEvent?.({
              type: 'NODE_ACTION',
              message: decision.messageToUser,
              reasoning: decision.reasoning
            });
            memoryManager.addSessionTurn(sessionId, 'agent', `[规划进度] ${decision.messageToUser}`);
          }
          break;
        }

        case 'START_SUBTASK': {
          const subtaskId = decision.targetSubtaskId;
          if (!subtaskId || !plan.nodes[subtaskId]) {
            console.warn(`[Orchestrator] START_SUBTASK targeted invalid subtask ID: ${subtaskId}`);
            memoryManager.addNodeObservation(plan.planId, 'session_suspend', {
              turn,
              action: 'START_SUBTASK',
              status: 'WARNING',
              result: `系统告警：未能识别的目标任务ID [${subtaskId}]，无法启动。请核对看板节点ID。`
            });
            break;
          }

          const node = plan.nodes[subtaskId];
          if (node.status === 'PENDING') {
            node.status = 'RUNNING';
            onEvent?.({ type: 'NODE_STARTED', nodeId: node.id, nodeName: node.name, planId: plan.planId });
            console.log(`[Orchestrator] Subtask ${subtaskId} started.`);
          } else {
            console.log(`[Orchestrator] START_SUBTASK node ${subtaskId} is already ${node.status}`);
            memoryManager.addNodeObservation(plan.planId, subtaskId, {
              turn,
              action: 'START_SUBTASK',
              status: 'WARNING',
              result: `系统提示：任务 [${node.name}] 当前状态已经是 ${node.status}，无需重复启动。请直接通过 CALL_TOOL 启动物理工具进行分析，或在完成后使用 COMPLETE_SUBTASK 结账宣告。`
            });
          }

          if (decision.messageToUser) {
            onEvent?.({
              type: 'NODE_ACTION',
              nodeId: node.id,
              nodeName: node.name,
              message: decision.messageToUser,
              reasoning: decision.reasoning
            });
          }
          break;
        }

        case 'COMPLETE_SUBTASK': {
          const subtaskId = decision.targetSubtaskId;
          if (!subtaskId || !plan.nodes[subtaskId]) {
            console.warn(`[Orchestrator] COMPLETE_SUBTASK targeted invalid subtask ID: ${subtaskId}`);
            memoryManager.addNodeObservation(plan.planId, 'session_suspend', {
              turn,
              action: 'COMPLETE_SUBTASK',
              status: 'WARNING',
              result: `系统告警：未能识别的目标任务ID [${subtaskId}]，宣告失败。`
            });
            break;
          }

          const node = plan.nodes[subtaskId];
          if (node.status === 'COMPLETED') {
            console.log(`[Orchestrator] COMPLETE_SUBTASK node ${subtaskId} is already COMPLETED.`);
            memoryManager.addNodeObservation(plan.planId, subtaskId, {
              turn,
              action: 'COMPLETE_SUBTASK',
              status: 'WARNING',
              result: `系统提示：任务 [${node.name}] 已经是 COMPLETED 状态，无需重复宣告结账。请输入下一个需要执行节点的 START_SUBTASK 或者是 END 动作。`
            });
            break;
          }

          node.status = 'COMPLETED';
          const subtaskResultText = decision.subtaskResult || decision.messageToUser || '任务顺利完成。';
          node.result = subtaskResultText;

          // 存入全局 session intermediateResults，使后续动作能够看到中间成果
          memoryManager.updateSessionTaskResult(sessionId, plan.planId, subtaskId, subtaskResultText);

          memoryManager.addSessionTurn(
            sessionId, 
            'agent', 
            `**[任务完成: ${node.name}]**\n\n${subtaskResultText}`
          );

          onEvent?.({
            type: 'NODE_COMPLETED',
            nodeId: node.id,
            nodeName: node.name,
            result: subtaskResultText,
            reasoning: decision.reasoning,
            planId: plan.planId
          });

          console.log(`[Orchestrator] Subtask ${subtaskId} marked COMPLETED.`);
          break;
        }

        case 'CALL_TOOL': {
          const subtaskId = decision.targetSubtaskId;
          const toolName = decision.toolName;
          if (!toolName) {
            console.error(`[Orchestrator] Tool name is missing in CALL_TOOL action.`);
            memoryManager.addNodeObservation(plan.planId, subtaskId || 'session_suspend', {
              turn,
              action: 'CALL_TOOL',
              status: 'WARNING',
              result: '系统提示：CALL_TOOL 必须在 toolName 字段指定目标调用的物理工具名称（不可为空）。'
            });
            break;
          }

          const activeNode = subtaskId ? plan.nodes[subtaskId] : undefined;

          // 重复物理工具调用拦截器 (args & toolName 完全一致)
          if (subtaskId && activeNode) {
            const wm = memoryManager.getWorkingMemory(plan.planId);
            const taskObs = wm?.nodeObservations[subtaskId] || [];
            
            const duplicateCall = taskObs.find(obs => 
              obs.status === 'SUCCESS' && 
              obs.toolName === toolName && 
              JSON.stringify(obs.args) === JSON.stringify(decision.toolArgs)
            );
            
            if (duplicateCall) {
              console.log(`[Orchestrator] Duplicate CALL_TOOL detected for subtask ${subtaskId}, tool ${toolName}.`);
              memoryManager.addNodeObservation(plan.planId, subtaskId, {
                turn,
                action: 'CALL_TOOL',
                toolName,
                args: decision.toolArgs,
                status: 'WARNING',
                result: `系统提示：您在此任务下已经成功执行过相同的工具 [${toolName}]（且参数完全一致）。结果保存在下方。请直接评估并执行 COMPLETE_SUBTASK 结项或迁移。`
              });
              
              onEvent?.({
                type: 'NODE_ACTION',
                nodeId: activeNode.id,
                nodeName: activeNode.name,
                message: `核心提醒：您在此任务下已经成功执行过相同的工具 [${toolName}]。请直接宣告阶段结论成果。`,
                reasoning: `防止死循环：对已执行成功的工具提供反馈指导。`
              });
              break;
            }
          }

          // 如果指定了 subtask 且它处于 PENDING，自动帮它染成 RUNNING
          if (subtaskId && plan.nodes[subtaskId] && plan.nodes[subtaskId].status === 'PENDING') {
            plan.nodes[subtaskId].status = 'RUNNING';
            onEvent?.({ type: 'NODE_STARTED', nodeId: subtaskId, nodeName: plan.nodes[subtaskId].name, planId: plan.planId });
          }

          const callId = uuidv4();

          onEvent?.({
            type: 'NODE_ACTION',
            nodeId: activeNode?.id,
            nodeName: activeNode?.name,
            callId,
            toolName: toolName,
            toolArgs: decision.toolArgs,
            toolStatus: 'calling',
            message: decision.messageToUser,
            reasoning: decision.reasoning
          });

          try {
            const toolResult = await toolExecutor.execute(toolName, decision.toolArgs || {}, onEvent);

            // 处理 ask_user 工具，或者工具反馈挂起时，进行物理挂载并等待人工介入
            if (toolName === 'ask_user' || (toolResult && toolResult.__status === 'SUSPENDED')) {
              const question = decision.messageToUser || toolResult.message || decision.toolArgs?.question || '需要您的进一步法务指示。';
              console.log(`[Orchestrator] Execution paused for ask_user: ${question}`);

              if (activeNode) {
                activeNode.status = 'SUSPENDED_FOR_HITL';
                onEvent?.({
                  type: 'NODE_SUSPENDED',
                  nodeId: activeNode.id,
                  nodeName: activeNode.name,
                  messageToUser: question,
                  reasoning: decision.reasoning,
                  planId: plan.planId
                });
              } else {
                onEvent?.({
                  type: 'NODE_SUSPENDED',
                  nodeId: 'session_suspend',
                  nodeName: '交互收集',
                  messageToUser: question,
                  reasoning: decision.reasoning,
                  planId: plan.planId
                });
              }

              // 记录到 observations
              memoryManager.addNodeObservation(plan.planId, subtaskId || 'session_suspend', {
                turn,
                action: 'CALL_TOOL',
                toolName,
                args: decision.toolArgs,
                messageToUser: question,
                status: 'SUSPENDED'
              });

              memoryManager.addSessionTurn(sessionId, 'agent', `[交互挂起] ${question}`);
              onEvent?.({ type: 'EXECUTION_FINISHED', status: 'SUSPENDED', planId: plan.planId });
              return { status: 'SUSPENDED', planId: plan.planId };
            }

            // 工具执行成功，将其记入节点的闭环观测记录
            console.log(`[Orchestrator] Tool ${toolName} completed success.`);
            memoryManager.addNodeObservation(plan.planId, subtaskId || 'session_suspend', {
              turn,
              action: 'CALL_TOOL',
              toolName,
              args: decision.toolArgs,
              result: toolResult,
              status: 'SUCCESS'
            });

            onEvent?.({
              type: 'NODE_ACTION',
              nodeId: activeNode?.id,
              nodeName: activeNode?.name,
              callId,
              toolName: toolName,
              toolArgs: decision.toolArgs,
              toolStatus: 'success',
              toolResult: toolResult,
              message: decision.messageToUser,
              reasoning: decision.reasoning
            });

          } catch (error: any) {
            console.error(`[Orchestrator] Tool execution failed:`, error.message);
            memoryManager.addNodeObservation(plan.planId, subtaskId || 'session_suspend', {
              turn,
              action: 'CALL_TOOL',
              toolName,
              args: decision.toolArgs,
              error: error.message,
              status: 'FAILED'
            });

            onEvent?.({
              type: 'NODE_ACTION',
              nodeId: activeNode?.id,
              nodeName: activeNode?.name,
              callId,
              toolName: toolName,
              toolArgs: decision.toolArgs,
              toolStatus: 'error',
              error: error.message,
              reasoning: decision.reasoning
            });
          }
          break;
        }

        case 'END': {
          console.log(`[Orchestrator] Goal naturally met. Ending session.`);
          const summaryReport = decision.messageToUser || '整个业务大纲圆满完成。';
          
          memoryManager.addSessionTurn(sessionId, 'agent', summaryReport);

          // 把未完成的任务自动染成已完成（如果有）
          Object.values(plan.nodes).forEach((n) => {
            if (n.status !== 'COMPLETED') {
              n.status = 'COMPLETED';
            }
          });

          // 广播最终全景任务看板更新，确保前台各节点消除 Loader 动画状态
          onEvent?.({
            type: 'PLAN_GENERATED',
            data: plan
          });

          const session = memoryManager.getOrCreateSession(sessionId);
          const resultsRecord = session.intermediateResults[plan.planId] || {};

          onEvent?.({
            type: 'EXECUTION_FINISHED',
            status: 'SUCCESS',
            results: resultsRecord,
            planId: plan.planId,
            message: summaryReport
          });

          return { status: 'SUCCESS', planId: plan.planId, results: resultsRecord };
        }

        default: {
          console.warn(`[Orchestrator] Unidentified action of decision: ${decision.action}`);
          break;
        }
      }
    }

    if (turn >= MAX_PHYSICAL_TURNS) {
      const errorMsg = '自主编排循环超出了物理步数安全限制 (20步)。';
      onEvent?.({ type: 'EXECUTION_FINISHED', status: 'FAILED', error: errorMsg, planId: plan.planId });
      return { status: 'FAILED', planId: plan.planId, error: errorMsg };
    }
  }
}

export const agentOrchestrator = new AgentOrchestrator();
