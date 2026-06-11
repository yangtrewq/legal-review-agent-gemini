import { callLLM } from './llm';
import { CHITCHAT_PROMPT } from '../prompts';

/**
 * 闲聊与打招呼服务 (Chitchat Service)
 * 职责：处理非复杂任务类的日常对话，提供有温度的助手式回复。
 */
export class ChitchatService {
  /**
   * 生成有温度的回复
   * @param userInput 用户输入
   * @returns 回复文本
   */
  public async generateResponse(userInput: string): Promise<string> {
    const prompt = CHITCHAT_PROMPT.replace('{{user_input}}', userInput);
    
    try {
      const response = await callLLM(prompt);
      return response.trim();
    } catch (error) {
      console.error('[ChitchatService] Failed to generate response:', error);
      return "您好！我是您的法律评审助理。请问今天有什么合同需要我帮您把关吗？";
    }
  }
}

export const chitchatService = new ChitchatService();
