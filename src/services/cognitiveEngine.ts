import { AgentDecision, DAGPlan, WorkingMemory, AgentEvent } from '../types/agent';
import { callLLMWithJSON } from './llm';
import { contextAssembler } from './contextAssembly';
import { memoryManager } from './memoryManager';

/**
 * Agentic Loop 认知循环引擎 (Cognitive Engine)
 * 职责：提供基于 Agent Loop 的单次认知决策，为全自主编排系统的最高指挥官。
 */
export class CognitiveEngine {

  /**
   * 针对当前会话状态、工作面板（Plan）等全套语境进行单步认知决策
   */
  public async decideNextAction(
    macroUserGoal: string,
    currentPlan: DAGPlan | undefined,
    workingMemory: WorkingMemory,
    sessionId: string,
    onEvent?: (event: AgentEvent) => void
  ): Promise<AgentDecision> {
    console.log(`[CognitiveEngine] decideNextAction started for Goal: "${macroUserGoal}"`);
    
    // 1. 上下文动态组装 (Context Assembly)
    const sessionMemory = memoryManager.getOrCreateSession(sessionId);
    
    const { systemInstruction, userPrompt } = contextAssembler.assembleFinalPrompt(
      macroUserGoal,
      currentPlan,
      workingMemory,
      sessionMemory
    );

    // 2. 发送调试日志
    onEvent?.({
      type: 'DEBUG_LOG',
      message: `[CognitiveEngine] Autonomous Agent Cycle:\n\nSYSTEM:\n${systemInstruction}\n\nUSER:\n${userPrompt}`
    });

    // 3. 请求大模型进行决策
    try {
      const result = await callLLMWithJSON(userPrompt, systemInstruction);
      
      onEvent?.({
        type: 'DEBUG_LOG',
        message: `[CognitiveEngine] Unified Decision Response:`,
        payload: JSON.stringify(result, null, 2)
      });
      
      return {
        currentGoalCheck: result.currentGoalCheck,
        isGoalMet: result.isGoalMet,
        action: result.action || 'END',
        targetSubtaskId: result.targetSubtaskId,
        planUpdate: result.planUpdate,
        subtaskResult: result.subtaskResult,
        toolName: result.toolName,
        toolArgs: result.toolArgs,
        messageToUser: result.messageToUser,
        reasoning: result.reasoning || 'No reasoning provided',
      } as AgentDecision;
    } catch (error: any) {
      console.error('[CognitiveEngine] Decision failed:', error);
      if (error.rawResponse) {
        onEvent?.({
          type: 'DEBUG_LOG',
          message: `[CognitiveEngine] LLM Raw Response (Parsing Failed):`,
          payload: error.rawResponse
        });
      }
      throw new Error(`Cognitive engine autonomous decision failed: ${error.message}`);
    }
  }
}

export const cognitiveEngine = new CognitiveEngine();
