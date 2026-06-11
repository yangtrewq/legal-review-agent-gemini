import { callLLM } from './llm';
import { OUT_OF_SCOPE_PROMPT } from '../prompts';

/**
 * 超出能力范围引导服务 (Guidance Service)
 * 职责：处理超出助手能力范围的请求，提供专业的解释与引导。
 */
export class GuidanceService {
  /**
   * 生成超出范围的引导回复
   * @param userInput 用户输入
   * @returns 回复文本
   */
  public async generateOutOfScopeResponse(userInput: string): Promise<string> {
    const prompt = OUT_OF_SCOPE_PROMPT.replace('{{user_input}}', userInput);
    
    try {
      const response = await callLLM(prompt);
      return response.trim();
    } catch (error) {
      console.error('[GuidanceService] Failed to generate response:', error);
      return "抱歉，您提出的请求超出了我目前作为法律评审助手的专业范畴。我擅长处理合同风险识别、合规性检查及法律条款解读等任务，建议您可以尝试提供相关法律事务的具体需求。";
    }
  }
}

export const guidanceService = new GuidanceService();
