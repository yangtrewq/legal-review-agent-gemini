import { GoogleGenAI } from '@google/genai';

let aiInstance: GoogleGenAI | null = null;

function getAIInstance(): GoogleGenAI {
  if (!aiInstance) {
    const apiKey = process.env.GEMINI_API_KEY;
    
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      console.error('[LLM] CRITICAL: GEMINI_API_KEY is missing or is a placeholder!');
      throw new Error('GEMINI_API_KEY is not configured correctly. Please check your AI Studio Secrets.');
    }

    console.log('[LLM] Initializing AI Instance...');
    aiInstance = new GoogleGenAI({ apiKey });
  }
  return aiInstance;
}

/**
 * 基础 LLM 调用封装
 * 负责与底层的 Gemini API 交互
 */
export async function callLLM(prompt: string, systemInstruction?: string): Promise<string> {
  try {
    const ai = getAIInstance();
    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite-preview',
      contents: prompt,
      config: {
        systemInstruction: systemInstruction,
        temperature: 0.2, // 法律场景通常需要较低的温度以保证确定性
      }
    });

    return response.text || '';
  } catch (error: any) {
    console.error('[LLM Error]', error);
    throw error;
  }
}

/**
 * 结构化输出 LLM 调用封装 (JSON Mode)
 * 适用于 Intent Routing, Task Planning, Agentic Loop 等需要返回 JSON 的场景
 */
export async function callLLMWithJSON(prompt: string, systemInstruction?: string): Promise<any> {
  console.log(`[LLM] callLLMWithJSON started...`);
  try {
    const ai = getAIInstance();
    console.log(`[LLM] Requesting Gemini API (model: gemini-3.1-flash-lite-preview)...`);
    
    // 添加超时控制，防止 API 调用无限挂起
    const timeoutPromise = new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Gemini API request timed out after 120s')), 120000)
    );

    const apiPromise = ai.models.generateContent({
      model: 'gemini-3.1-flash-lite-preview',
      contents: prompt,
      config: {
        systemInstruction: systemInstruction,
        temperature: 0.1,
        responseMimeType: 'application/json',
      }
    });

    const response: any = await Promise.race([apiPromise, timeoutPromise]);
    console.log(`[LLM] Gemini API response received.`);

    const text = response.text || '{}';
    console.log(`[LLM] Raw response text length: ${text.length}`);
    
    let jsonText = text;
    // 鲁棒性处理：提取第一个 { 和最后一个 } 之间的内容
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      jsonText = text.substring(firstBrace, lastBrace + 1);
    } else {
      // 备选方案：移除 Markdown 代码块标记
      jsonText = text.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();
    }
    
    try {
      // 尝试直接解析
      return JSON.parse(jsonText);
    } catch (parseError: any) {
      // 如果直接解析失败，尝试从头开始寻找第一个合法的 JSON 对象
      console.log(`[LLM] Initial JSON.parse failed, attempting robust extraction...`);
      const first = text.indexOf('{');
      if (first !== -1) {
        for (let last = text.lastIndexOf('}'); last > first; last = text.lastIndexOf('}', last - 1)) {
          const candidate = text.substring(first, last + 1);
          try {
            const parsed = JSON.parse(candidate);
            console.log(`[LLM] Robust extraction succeeded.`);
            return parsed;
          } catch (e) {
            // 继续尝试更短的字符串
          }
        }
      }

      console.error('[LLM JSON Error] JSON.parse failed. Text snippet:', jsonText.substring(0, 500));
      // 将原始文本附加到错误对象中，方便上层记录日志
      (parseError as any).rawResponse = text;
      throw parseError;
    }
  } catch (error: any) {
    console.error('[LLM JSON Error] Failed to parse or call API:', error);
    throw error;
  }
}
