import { IntentRouteResult } from '../types/agent';
import { callLLMWithJSON } from './llm';
import { INTENT_ROUTING_PROMPT } from '../prompts';

/**
 * 意图路由与感知分发网关 (Intent Routing & Perception Gateway)
 * 职责：宏观路由与能力发现，不负责具体工具的槽位提取。
 */
export class IntentRouter {
  
  /**
   * 对用户输入进行宏观意图分类
   * @param userInput 用户的原始输入
   * @returns 意图路由结果
   */
  public async route(userInput: string, onEvent?: (event: any) => void): Promise<IntentRouteResult> {
    // 1. 组装 Prompt
    const prompt = INTENT_ROUTING_PROMPT.replace('{{user_input}}', userInput);

    onEvent?.({
      type: 'DEBUG_LOG',
      message: `[IntentRouter] Full Prompt:\n\n${prompt}`
    });

    // 2. 请求大模型进行分类 (强制 JSON 输出)
    try {
      const result = await callLLMWithJSON(prompt);
      
      onEvent?.({
        type: 'DEBUG_LOG',
        message: `[IntentRouter] LLM Response:`,
        payload: JSON.stringify(result, null, 2)
      });
      
      // 3. 校验并返回结果 (增加 trim 和 toUpperCase 提高鲁棒性)
      return {
        intent: (result.intent || 'OUT_OF_SCOPE').trim().toUpperCase(),
        confidence: result.confidence || 0,
        reasoning: result.reasoning || 'No reasoning provided',
      };
    } catch (error: any) {
      console.error('[IntentRouter] Failed to route intent:', error);
      // 移除静默兜底策略，直接向上抛出异常，让前端显示 [系统异常] 而不是误导性的旁路响应
      throw new Error(`Intent Routing Failed: ${error.message}`);
    }
  }
}

export const intentRouter = new IntentRouter();
