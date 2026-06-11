import { SessionMemory, WorkingMemory, TaskNode, DAGPlan } from '../types/agent';
import { MEMORY_INJECTION_SYSTEM_PROMPT, AGENTIC_LOOP_PROMPT } from '../prompts';
import { skillRegistry } from './skillRegistry';

/**
 * 上下文动态组装组件 (Context Assembly Layer)
 * 职责：动静分离、精准记忆注入、上下文压缩与成本控制。
 * 已升级为支持“Agent Loop 自主规划”的全局上下文组装器。
 */
export class ContextAssembler {
  private readonly MAX_CONTEXT_LENGTH = 100000;

  /**
   * 组装最终发给 LLM 的全量 Prompt，支持自主编排
   */
  public assembleFinalPrompt(
    macroUserGoal: string,
    currentPlan: DAGPlan | undefined,
    workingMemory: WorkingMemory,
    sessionMemory: SessionMemory
  ): { systemInstruction: string; userPrompt: string } {
    // 1. 获取工具清单 (系统级静态上下文)
    const allSchemas = skillRegistry.getAllToolSchemas();
    const systemInstruction = this.assembleSystemInstruction(allSchemas);

    // 2. 构造当前任务画板的可读状态
    const planStateText = this.formatPlanState(currentPlan, sessionMemory);

    // 3. 构造精准注入的会话记忆与中间产物
    const relevantHistory = this.extractRelevantHistory(macroUserGoal, sessionMemory);
    const currentPlanId = currentPlan?.planId || workingMemory.metadata.planId || 'unknown_plan';
    const currentResults = sessionMemory.intermediateResults[currentPlanId] || {};
    const intermediateState = Object.entries(currentResults)
      .map(([nodeId, res]) => `[任务项 ${nodeId} 最终结产出成果]:\n${typeof res === 'string' ? res : JSON.stringify(res, null, 2)}`)
      .join('\n\n');

    // 4. 构造各任务节点的详细执行观察历史 (闭环反馈)
    const observationsState = this.formatAllNodeObservations(workingMemory, relevantHistory);

    // 5. 组装 Background Context
    let background = `
### 相关会话历史 (Session Memory)
${relevantHistory}

### 全局产物寄存器 (Intermediate Results - 已完成任务产出)
${intermediateState || '暂无已完成的阶段性产物'}

### 历史工具交互记录 (Tool Observations)
${observationsState || '暂无工具执行记录'}
    `.trim();

    // 6. 执行最终的占位符替换
    let userPrompt = AGENTIC_LOOP_PROMPT
      .replace('{{background_context}}', background)
      .replace('{{macro_user_goal}}', macroUserGoal)
      .replace('{{current_plan_state}}', planStateText);

    // 7. 长度限制安全裁剪
    if (userPrompt.length > this.MAX_CONTEXT_LENGTH) {
      console.warn(`[ContextAssembler] Prompt length exceeds limit, truncating history...`);
      background = background.substring(0, this.MAX_CONTEXT_LENGTH / 2) + '\n...[极长历史记录已智能截断]';
      userPrompt = AGENTIC_LOOP_PROMPT
        .replace('{{background_context}}', background)
        .replace('{{macro_user_goal}}', macroUserGoal)
        .replace('{{current_plan_state}}', planStateText);
    }

    return { systemInstruction, userPrompt };
  }

  /**
   * 组装系统级指令 (System Instruction)
   */
  public assembleSystemInstruction(toolSchemas: any[]): string {
    const enterpriseKnowledge = `
- 核心红线：管辖法院必须在甲方所在地。
- 默认账期：90天。
    `.trim();

    return MEMORY_INJECTION_SYSTEM_PROMPT
      .replace('{{enterprise_knowledge_base}}', enterpriseKnowledge)
      .replace('{{tool_schemas}}', JSON.stringify(toolSchemas, null, 2));
  }

  /**
   * 将 DAG 工作画板格式化为直观的高可读文本，传递给大模型阅读
   */
  private formatPlanState(plan: DAGPlan | undefined, sessionMemory: SessionMemory): string {
    if (!plan || !plan.nodes || Object.keys(plan.nodes).length === 0) {
      return '【看板初始为空，请立刻执行 UPDATE_PLAN 动作为用户生成合理规划图】';
    }

    const currentPlanId = plan.planId;
    const currentResults = sessionMemory.intermediateResults[currentPlanId] || {};

    let text = '';
    Object.values(plan.nodes).forEach((node) => {
      const deps = node.dependencies.length > 0 ? ` [依赖项: ${node.dependencies.join(', ')}]` : ' [无前置依赖]';
      const hasResult = currentResults[node.id] ? ' (有可用成果)' : '';
      text += `- **${node.id}**: 【${node.name}】 -> ${node.status}${deps}${hasResult}\n`;
      text += `  - 任务描述: ${node.description}\n`;
      text += `  - 完结检验标准: ${node.goal}\n`;
    });
    return text.trim();
  }

  /**
   * 格式化所有任务节点的执行观察信息，进行智能摘要和去重
   */
  private formatAllNodeObservations(workingMemory: WorkingMemory, history: string): string {
    const records: string[] = [];

    Object.entries(workingMemory.nodeObservations).forEach(([nodeId, observations]) => {
      if (!observations || observations.length === 0) return;

      const trimmed = this.trimObservations(observations, history);
      records.push(`[子任务 ${nodeId} 执行反馈记录]:\n${JSON.stringify(trimmed, null, 2)}`);
    });

    return records.join('\n\n');
  }

  /**
   * 智能裁剪观察记录，实行“阶梯式压缩”
   */
  private trimObservations(observations: any[], history: string): any[] {
    if (observations.length === 0) return [];

    return observations.map((obs, index) => {
      const isLatest = index === observations.length - 1;

      // 前期成功步骤极致压缩
      if (!isLatest && obs.status === 'SUCCESS') {
        return {
          completed_tool: obs.toolName,
          brief_result: this.extractBriefResult(obs.result)
        };
      }

      // 保留最新步骤详情
      const compressedObs: any = {
        tool: obs.toolName,
        args: obs.args,
        result: obs.result,
        status: obs.status
      };

      this.applyLongStringTrimming(compressedObs, history);
      return compressedObs;
    });
  }

  /**
   * 提取结构化数据中代表性的字段用于摘要展示
   */
  private extractBriefResult(result: any): any {
    if (!result || typeof result !== 'object') return result;

    const keyFields = ['id', 'count', 'baselineId', 'status', 'risks_found'];
    const summary: any = {};

    for (const key of keyFields) {
      if (result[key] !== undefined) summary[key] = result[key];
    }

    for (const key in result) {
      if (Array.isArray(result[key])) {
        summary[`${key}_count`] = result[key].length;
      }
    }

    return Object.keys(summary).length > 0 ? summary : '[工具执行合格]';
  }

  /**
   * 递归对长文本信息进行去重裁剪
   */
  private applyLongStringTrimming(obj: any, history: string) {
    if (!obj || typeof obj !== 'object') return;

    for (const key in obj) {
      if (typeof obj[key] === 'string' && obj[key].length > 200) {
        if (history.includes(obj[key].substring(0, 100))) {
          obj[key] = `[...与历史对话中一致，省略字符数 ${obj[key].length}...]`;
        }
      } else if (typeof obj[key] === 'object') {
        this.applyLongStringTrimming(obj[key], history);
      }
    }
  }

  /**
   * 提取最相关的近期会话历史
   */
  private extractRelevantHistory(goal: string, sessionMemory: SessionMemory): string {
    if (!sessionMemory || sessionMemory.turns.length === 0) return '无历史记录';
    const recentTurns = sessionMemory.turns.slice(-4);
    return recentTurns.map(t => `${t.role === 'user' ? 'USER' : 'AGENT'}: ${t.content}`).join('\n');
  }
}

export const contextAssembler = new ContextAssembler();
