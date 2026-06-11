import { AgentDecision, TaskNode, WorkingMemory, AgentEvent } from '../types/agent';
import { callLLMWithJSON } from './llm';
import { contextAssembler } from './contextAssembly';
import { memoryManager } from './memoryManager';
import { toolExecutor } from './toolExecutor';
import { v4 as uuidv4 } from 'uuid';

/**
 * Agentic Loop 认知循环引擎 (Cognitive Engine)
 * 职责：状态机流转，JIT 槽位提取，主动追问决策。
 */
export class CognitiveEngine {

  /**
   * 执行单个节点的认知循环 (Agentic Loop)
   */
  public async executeNode(
    node: TaskNode, 
    workingMemory: WorkingMemory, 
    sessionId: string, 
    executionStartTime: number,
    checkAbort: () => boolean,
    onEvent?: (event: AgentEvent) => void
  ): Promise<{ status: 'COMPLETED' | 'SUSPENDED' | 'REPLAN'; reasoning?: string }> {
    console.log(`[CognitiveEngine] Executing node: ${node.name}`);
    
    const MAX_TURNS = 10;
    const MAX_BUDGET_USD = 0.5;
    
    let currentTurn = 0;
    let currentCostUsd = 0;

    while (currentTurn < MAX_TURNS && currentCostUsd < MAX_BUDGET_USD) {
      // 1. 检查中止信号
      if (checkAbort()) {
        console.log(`[CognitiveEngine] Node ${node.id} aborted by user.`);
        node.status = 'PENDING';
        return { status: 'SUSPENDED', reasoning: '用户中止了执行' };
      }

      currentTurn++;
      currentCostUsd += 0.01;
      
      console.log(`[CognitiveEngine] Node ${node.id} - Turn ${currentTurn} (Cost: $${currentCostUsd.toFixed(2)})`);

      // 2. 认知引擎决策
      let decision: AgentDecision;
      try {
        decision = await this.decideNextAction(node, workingMemory, sessionId, onEvent);
      } catch (error: any) {
        if (checkAbort()) {
          console.log(`[CognitiveEngine] Decision failed but session was aborted. Suppressing error.`);
          node.status = 'PENDING';
          return { status: 'SUSPENDED', reasoning: '用户中止了执行' };
        }
        throw error;
      }
      
      console.log(`[CognitiveEngine] Node ${node.id} decision received:`, {
        action: decision.action,
        goalCheck: decision.currentGoalCheck,
        isGoalMet: decision.isGoalMet
      });

      // 如果模型自我评估目标已达成，且动作未配置为结束，我们可以强制干预
      if (decision.isGoalMet && decision.action !== 'END') {
          console.warn(`[CognitiveEngine] Warning: Model reported goal met but action is ${decision.action}. Forcing END.`);
          decision.action = 'END';
      }

      // 3. 根据决策执行动作
      if (decision.action === 'REPLAN') {
        console.log(`[CognitiveEngine] Node ${node.id} requested REPLAN:`, decision.reasoning);
        if (decision.messageToUser) {
          onEvent?.({
            type: 'NODE_ACTION',
            nodeId: node.id,
            nodeName: node.name,
            message: decision.messageToUser,
            reasoning: decision.reasoning
          });
          memoryManager.addSessionTurn(sessionId, 'agent', `[重规划] ${decision.messageToUser}`);
        }
        return { status: 'REPLAN', reasoning: decision.reasoning };
      }

      if (decision.action !== 'CALL_TOOL') {
        console.log(`[CognitiveEngine] Node ${node.id} naturally terminated (Action: ${decision.action}).`);
        const finalResult = decision.messageToUser || decision.reasoning || "任务已完成";
        memoryManager.updateSessionTaskResult(sessionId, workingMemory.metadata.planId, node.id, finalResult);
        return { status: 'COMPLETED', reasoning: decision.reasoning };
      }

      // 处理 CALL_TOOL
      if (!decision.toolName) throw new Error('Tool name missing in CALL_TOOL decision');
      
      const callId = uuidv4();
      console.log(`[CognitiveEngine] Node ${node.id} calling tool: ${decision.toolName} (callId: ${callId})`);
      
      onEvent?.({
        type: 'DEBUG_LOG',
        message: `[CognitiveEngine] Node ${node.id} calling tool: ${decision.toolName} (callId: ${callId})`,
        payload: JSON.stringify(decision.toolArgs, null, 2)
      });

      onEvent?.({
        type: 'NODE_ACTION',
        nodeId: node.id,
        nodeName: node.name,
        callId,
        toolName: decision.toolName,
        toolArgs: decision.toolArgs,
        toolStatus: 'calling',
        message: decision.messageToUser, 
        reasoning: decision.reasoning
      });

      try {
        const toolResult = await toolExecutor.execute(decision.toolName, decision.toolArgs || {}, onEvent);
        
        if (decision.toolName === 'ask_user' || (toolResult && toolResult.__status === 'SUSPENDED')) {
          const finalDisplayMessage = decision.messageToUser || toolResult.message || decision.toolArgs?.question || '需要您的进一步指示。';
          
          console.log(`[CognitiveEngine] Suspending node ${node.id} for user input via tool:`, finalDisplayMessage);
          
          memoryManager.addNodeObservation(workingMemory.metadata.planId, node.id, {
            turn: currentTurn,
            action: 'CALL_TOOL',
            toolName: decision.toolName,
            args: decision.toolArgs,
            messageToUser: finalDisplayMessage,
            status: 'SUSPENDED'
          });

          node.status = 'SUSPENDED_FOR_HITL';
          memoryManager.addSessionTurn(sessionId, 'agent', `[等待用户] ${finalDisplayMessage}`);

          onEvent?.({ 
            type: 'NODE_SUSPENDED', 
            nodeId: node.id, 
            nodeName: node.name,
            messageToUser: finalDisplayMessage,
            reasoning: decision.reasoning
          });
          return { status: 'SUSPENDED', reasoning: decision.reasoning };
        }

        console.log(`[CognitiveEngine] Node ${node.id} tool ${decision.toolName} completed (callId: ${callId}).`);
        
        onEvent?.({
          type: 'NODE_ACTION',
          nodeId: node.id,
          nodeName: node.name,
          callId,
          toolName: decision.toolName,
          toolArgs: decision.toolArgs,
          toolStatus: 'success',
          toolResult: toolResult,
          message: decision.messageToUser, 
          reasoning: decision.reasoning
        });

        memoryManager.addNodeObservation(workingMemory.metadata.planId, node.id, {
          turn: currentTurn,
          action: 'CALL_TOOL',
          toolName: decision.toolName,
          args: decision.toolArgs,
          result: toolResult,
          status: 'SUCCESS'
        });
      } catch (error: any) {
        onEvent?.({
          type: 'NODE_ACTION',
          nodeId: node.id,
          nodeName: node.name,
          callId,
          toolName: decision.toolName,
          toolArgs: decision.toolArgs,
          toolStatus: 'error',
          error: error.message,
          reasoning: decision.reasoning
        });

        memoryManager.addNodeObservation(workingMemory.metadata.planId, node.id, {
          turn: currentTurn,
          action: 'CALL_TOOL',
          toolName: decision.toolName,
          args: decision.toolArgs,
          error: error.message,
          status: 'FAILED'
        });
      }
    }
    
    if (currentTurn >= MAX_TURNS) {
      throw new Error(`Node ${node.id} exceeded max turns limit (${MAX_TURNS})`);
    }
    if (currentCostUsd >= MAX_BUDGET_USD) {
      throw new Error(`Node ${node.id} exceeded max budget limit ($${MAX_BUDGET_USD})`);
    }

    return { status: 'SUSPENDED', reasoning: 'Reached safety limits' };
  }
  
  /**
   * 针对当前子任务进行单步决策
   */
  private async decideNextAction(
    currentTask: TaskNode, 
    workingMemory: WorkingMemory,
    sessionId: string,
    onEvent?: (event: any) => void
  ): Promise<AgentDecision> {
    console.log(`[CognitiveEngine] decideNextAction started for task: ${currentTask.id}`);
    
    // 1. 上下文动态组装 (Context Assembly)
    const sessionMemory = memoryManager.getOrCreateSession(sessionId);
    
    const { systemInstruction, userPrompt } = contextAssembler.assembleFinalPrompt(
      currentTask,
      workingMemory,
      sessionMemory
    );

    // 2. 发送调试日志
    onEvent?.({
      type: 'DEBUG_LOG',
      message: `[CognitiveEngine] Turn ${(workingMemory.nodeObservations[currentTask.id]?.length || 0) + 1} for task "${currentTask.name}":\n\nSYSTEM:\n${systemInstruction}\n\nUSER:\n${userPrompt}`
    });

    // 3. 请求大模型进行决策
    try {
      const result = await callLLMWithJSON(userPrompt, systemInstruction);
      
      onEvent?.({
        type: 'DEBUG_LOG',
        message: `[CognitiveEngine] LLM Response for task "${currentTask.name}":`,
        payload: JSON.stringify(result, null, 2)
      });
      
      return {
        currentGoalCheck: result.currentGoalCheck,
        isGoalMet: result.isGoalMet,
        action: result.action || 'END',
        toolName: result.toolName,
        toolArgs: result.toolArgs,
        messageToUser: result.messageToUser,
        reasoning: result.reasoning || 'No reasoning provided',
      };
    } catch (error: any) {
      console.error('[CognitiveEngine] Decision failed:', error);
      if (error.rawResponse) {
        onEvent?.({
          type: 'DEBUG_LOG',
          message: `[CognitiveEngine] LLM Raw Response (Parsing Failed) for task "${currentTask.name}":`,
          payload: error.rawResponse
        });
      }
      throw new Error(`Cognitive engine decision failed: ${error.message}`);
    }
  }
}

export const cognitiveEngine = new CognitiveEngine();
