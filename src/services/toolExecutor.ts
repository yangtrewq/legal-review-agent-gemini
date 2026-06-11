import { ToolExecutionError } from '../types/agent';

/**
 * 工具执行网关 (Tool Executor & Action Gateway)
 * 职责：物理调用与基建容错（重试、熔断）。没有认知能力。
 */
export class ToolExecutor {
  
  /**
   * 执行指定的工具
   * @param toolName 工具名称
   * @param args 工具参数
   * @param onEvent 事件回调
   * @returns 执行结果
   */
  public async execute(toolName: string, args: Record<string, any>, onEvent?: (event: any) => void): Promise<any> {
    console.log(`[ToolExecutor] Executing ${toolName} with args:`, args);
    onEvent?.({
      type: 'DEBUG_LOG',
      message: `[ToolExecutor] Executing ${toolName}`,
      payload: JSON.stringify(args, null, 2)
    });

    // 模拟基建级容错防御 (重试机制)
    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      try {
        attempt++;
        // 路由到具体的物理实现
        const result = await this.routeToPhysicalTool(toolName, args);
        onEvent?.({
          type: 'DEBUG_LOG',
          message: `[ToolExecutor] ${toolName} success`,
          payload: JSON.stringify(result, null, 2)
        });
        return result;
      } catch (error: any) {
        console.warn(`[ToolExecutor] Attempt ${attempt} failed for ${toolName}:`, error.message);
        
        // 如果是不可恢复的错误，直接抛出
        if (error instanceof ToolExecutionError && !error.isRecoverable) {
          throw error;
        }

        // 达到最大重试次数，向上层抛出明确的 ToolExecutionError
        if (attempt >= maxRetries) {
          throw new ToolExecutionError(
            toolName, 
            `Failed after ${maxRetries} attempts. Last error: ${error.message}`, 
            false
          );
        }

        // 模拟退避重试延迟
        await new Promise(res => setTimeout(res, 1000 * attempt));
      }
    }
  }

  /**
   * 路由到具体的物理工具实现 (Mock 实现)
   */
  private async routeToPhysicalTool(toolName: string, args: Record<string, any>): Promise<any> {
    // 模拟网络延迟
    await new Promise(res => setTimeout(res, 500));

    switch (toolName) {
      case 'fetch_risk_baseline':
        return {
          baselineId: 'BL-2023-001',
          content: '在合同中约定A公司与第三方按照责任分工各自承担责任，不承担连带责任。备注：如合同中约定A公司与第三方不承担连带责任，但依据合同适用法律要求A公司与第三方承担连带责任，仍需按照本风险点对应条目处理。'
        };
      
      case 'identify_risk_points':
        return {
          risks: [
            { id: 'R1', type: 'LIABILITY', description: '发现无限连带责任条款，超出常规风控标准。' }
          ]
        };

      case 'generate_risk_point_opinions':
        return {
          opinions: [
            { riskId: 'R1', suggestion: '建议修改为：乙方仅在合同总金额范围内承担直接损失赔偿责任。' }
          ]
        };

      case 'search_contract_cases':
        return [
          {
            title: `关于“${args.query}”的相关案例：某某公司买卖合同纠纷案`,
            caseNumber: "(2023) 沪 01 民终 8888 号",
            court: "上海市第一中级人民法院",
            summary: `本案核心争议点在于${args.query}。法院经审理认为，合同履行过程中应遵循诚实信用原则...`,
            originalClause: "第十二条：双方应对履行本合同过程中知悉的对方商业秘密承担无限连带赔偿责任。",
            docName: "买卖合同纠纷民事判决书.pdf",
            storagePath: "/contracts/archive/2023/SH-01-CIVIL-8888.pdf",
            relevantSnippets: [
              `根据${args.key_content_keywords || '相关法律规定'}，法院最终判定支持原告诉讼请求。`
            ]
          },
          {
            title: "企业内部类似合同纠纷处理参考案例",
            caseNumber: "INTERNAL-2022-REF-05",
            court: "企业法务部合规案例库",
            summary: "针对类似条款，我司在过往处理中通常采取协商变更的方式...",
            originalClause: "第八条：如发生违约，违约方需赔偿守约方因此产生的所有直接及间接损失，且不设上限。",
            docName: "2022年度法务合规参考集.docx",
            storagePath: "/internal/legal/guidelines/REF-05-2022.docx",
            relevantSnippets: [
              "建议参考 2022 年 5 月的合规指引进行条款优化。"
            ]
          }
        ];

      case 'ask_user':
        return {
          __status: 'SUSPENDED',
          message: args.question
        };

      default:
        throw new ToolExecutionError(toolName, `Tool physical implementation not found`, false);
    }
  }
}

export const toolExecutor = new ToolExecutor();
