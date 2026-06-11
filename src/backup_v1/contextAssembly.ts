import { SessionMemory, WorkingMemory, TaskNode } from '../types/agent';
import { MEMORY_INJECTION_SYSTEM_PROMPT, AGENTIC_LOOP_PROMPT } from '../prompts';
import { skillRegistry } from './skillRegistry';

/**
 * 上下文动态组装组件 (Context Assembly Layer)
 * 职责：动静分离、精准记忆注入、上下文压缩与成本控制。
 */
export class ContextAssembler {
  // 假设的 Token 限制安全阈值 (字符数粗略估算)
  private readonly MAX_CONTEXT_LENGTH = 100000;

  /**
   * 组装最终发给 LLM 的全量 Prompt
   */
  public assembleFinalPrompt(
    currentTask: TaskNode,
    workingMemory: WorkingMemory,
    sessionMemory: SessionMemory
  ): { systemInstruction: string; userPrompt: string } {
    // 1. 获取工具列表 (作为静态上下文的一部分)
    const allSchemas = skillRegistry.getAllToolSchemas();

    // 2. 组装 System 指令 (传入工具清单)
    const systemInstruction = this.assembleSystemInstruction(allSchemas);

    // 3. 组装动态上下文 (分离后台历史与当前节点执行信息)
    const { background, nodeExecution } = this.assembleCognitiveContext(
      currentTask,
      workingMemory,
      sessionMemory
    );

    // 4. 执行最终的占位符替换
    const userPrompt = AGENTIC_LOOP_PROMPT
      .replace('{{background_context}}', background)
      .replace('{{node_execution_context}}', nodeExecution);

    return { systemInstruction, userPrompt };
  }

  /**
   * 组装系统级指令 (System Instruction)
   * 包含：静态身份设定、安全指南、企业知识基线、工具清单
   */
  public assembleSystemInstruction(toolSchemas: any[]): string {
    // 模拟从外部知识库拉取的静态企业知识
    const enterpriseKnowledge = `
- 核心红线：管辖法院必须在甲方所在地。
- 默认账期：90天。
    `.trim();

    return MEMORY_INJECTION_SYSTEM_PROMPT
      .replace('{{enterprise_knowledge_base}}', enterpriseKnowledge)
      .replace('{{tool_schemas}}', JSON.stringify(toolSchemas, null, 2));
  }

  /**
   * 组装认知引擎所需的动态上下文 (Dynamic Context)
   * 包含：精准注入的记忆、工作区中间态，并进行必要的压缩。
   */
  public assembleCognitiveContext(
    currentTask: TaskNode,
    workingMemory: WorkingMemory,
    sessionMemory: SessionMemory
  ): { background: string; nodeExecution: string } {
    const currentTaskId = currentTask.id;
    const currentTaskName = currentTask.name;
    const currentTaskGoal = currentTask.goal || currentTask.description;

    console.log(`[ContextAssembler] assembleCognitiveContext started for task: ${currentTaskId}`);
    // 1. 精准注入：提取与当前任务最相关的会话历史
    const relevantHistory = this.extractRelevantHistory(currentTaskName, sessionMemory);

    // 2. 提取会话中的中间产物 (仅限当前计划内已完成节点的结果，避免跨计划污染)
    const currentPlanId = workingMemory.metadata.planId;
    const currentResults = sessionMemory.intermediateResults[currentPlanId] || {};
    const intermediateState = JSON.stringify(currentResults, null, 2);

    // 3. 提取当前节点的闭环观察记录，并进行智能裁剪 (避免重复长文本)
    const rawObservations = workingMemory.nodeObservations[currentTaskId] || [];
    const trimmedObservations = this.trimObservations(rawObservations, relevantHistory);
    const observationState = JSON.stringify(trimmedObservations, null, 2);

    // 4. 后角上下文 (Background Context)
    let background = `
### 相关会话历史 (Session Memory)
${relevantHistory}

### 全局产物存储 (Intermediate Results)
${intermediateState}
    `.trim();

    // 5. 节点执行上下文 (Node Execution Context)
    let nodeExecution = `
### 任务具体细节 (Task Specifics)
- **任务名称**: ${currentTaskName}
- **核心目标**: ${currentTaskGoal}

### 当前执行观察 (Node Observations)
${observationState}
    `.trim();

    // 6. 上下文压缩与成本控制 (简单示例，针对两块内容分别检查)
    if (background.length + nodeExecution.length > this.MAX_CONTEXT_LENGTH) {
      console.warn(`[ContextAssembler] Context length exceeds threshold, triggering simple truncation...`);
      if (background.length > this.MAX_CONTEXT_LENGTH / 2) {
        background = background.substring(0, this.MAX_CONTEXT_LENGTH / 2) + '\n...[Background Context Truncated]';
      }
    }

    return { background, nodeExecution };
  }

  /**
   * 智能裁剪观察记录：
   * 1. 采用“阶梯式保留”：仅完整保留最后一次工具调用的详情。
   * 2. 摘要化处理：将之前的成功步骤简化为概括性描述。
   * 3. 移除冗余元数据（如 turn, action, status）。
   */
  private trimObservations(observations: any[], history: string): any[] {
    if (observations.length === 0) return [];

    return observations.map((obs, index) => {
      const isLatest = index === observations.length - 1;
      
      // 如果是之前的成功步骤，进行极致压缩
      if (!isLatest && obs.status === 'SUCCESS') {
        return {
          completed_tool: obs.toolName,
          brief_result: this.extractBriefResult(obs.result)
        };
      }

      // 否则保留核心字段，并移除元数据
      const compressedObs: any = {
        tool: obs.toolName,
        args: obs.args,
        result: obs.result,
        status: obs.status
      };

      // 对长文本进行裁剪
      this.applyLongStringTrimming(compressedObs, history);
      
      return compressedObs;
    });
  }

  /**
   * 提取简要结果（用于非最新步骤的摘要）
   */
  private extractBriefResult(result: any): any {
    if (!result || typeof result !== 'object') return result;
    
    // 提取常见的标识性字段
    const keyFields = ['id', 'count', 'baselineId', 'status', 'risks_found'];
    const summary: any = {};
    
    for (const key of keyFields) {
      if (result[key] !== undefined) summary[key] = result[key];
    }

    // 如果是数组，返回长度
    for (const key in result) {
      if (Array.isArray(result[key])) {
        summary[`${key}_count`] = result[key].length;
      }
    }

    return Object.keys(summary).length > 0 ? summary : '[已完成]';
  }

  /**
   * 复用原有的长文本裁剪逻辑
   */
  private applyLongStringTrimming(obj: any, history: string) {
    if (!obj || typeof obj !== 'object') return;
    
    for (const key in obj) {
      if (typeof obj[key] === 'string' && obj[key].length > 200) {
        if (history.includes(obj[key].substring(0, 100))) {
          obj[key] = `[...内容已在历史中提供 (长度: ${obj[key].length})，此处略...]`;
        }
      } else if (typeof obj[key] === 'object') {
        this.applyLongStringTrimming(obj[key], history);
      }
    }
  }

  /**
   * 模拟：精准提取相关历史 (实际生产中可使用向量检索或低成本小模型)
   */
  private extractRelevantHistory(taskName: string, sessionMemory: SessionMemory): string {
    if (!sessionMemory || sessionMemory.turns.length === 0) return '无历史记录';
    
    // 简单策略：提取最近的 3 轮对话作为最相关上下文
    const recentTurns = sessionMemory.turns.slice(-3);
    return recentTurns.map(t => `${t.role.toUpperCase()}: ${t.content}`).join('\n');
  }

  /**
   * 模拟：上下文压缩机制 (有损/无损压缩)
   */
  private compressContext(rawContext: string): string {
    return rawContext.substring(0, this.MAX_CONTEXT_LENGTH) + '\n...[Context Compressed due to length limits]';
  }
}

export const contextAssembler = new ContextAssembler();
