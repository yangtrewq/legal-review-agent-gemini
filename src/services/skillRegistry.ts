import { ToolSchema } from '../types/agent';

/**
 * 技能与工具注册表 (Skill & Tool Registry)
 * 开发态对业务能力的规范化组织，是 Agent 运行时查阅的“静态工具说明书”。
 */
class SkillRegistry {
  private tools: Map<string, ToolSchema> = new Map();

  constructor() {
    this.registerDefaultTools();
  }

  /**
   * 注册工具 Schema
   */
  public registerTool(schema: ToolSchema) {
    this.tools.set(schema.name, schema);
  }

  /**
   * 获取指定的工具 Schema (JIT 动态加载使用)
   */
  public getToolSchema(name: string): ToolSchema | undefined {
    return this.tools.get(name);
  }

  /**
   * 获取所有可用的工具 Schema 列表 (供 Planner 使用)
   */
  public getAllToolSchemas(): ToolSchema[] {
    return Array.from(this.tools.values());
  }

  /**
   * 注册默认的法律审查基础技能
   */
  private registerDefaultTools() {
    this.registerTool({
      name: 'fetch_risk_baseline',
      description: '拉取企业风险条款基线库，用于对比当前合同条款。',
      parameters: {
        contractType: { type: 'string', description: '合同类型，如 NDA, 采购合同', required: true },
        partyRole: { type: 'string', description: '我方角色，如 甲方, 乙方', required: true }
      }
    });

    this.registerTool({
      name: 'identify_risk_points',
      description: '对比基线，识别当前条款中的潜在法律与商业风险点。',
      parameters: {
        clauseText: { type: 'string', description: '需要审查的具体条款文本', required: true },
        baselineId: { type: 'string', description: '参考的基线ID', required: true }
      }
    });

    this.registerTool({
      name: 'generate_risk_point_opinions',
      description: '针对已确诊的风险点，生成修改建议和法务批注。',
      parameters: {
        riskPoints: { type: 'array', description: '确诊的风险点列表', required: true },
        strictnessLevel: { type: 'string', description: '审查严厉程度', required: false, enum: ['HIGH', 'MEDIUM', 'LOW'] }
      }
    });

    this.registerTool({
      name: 'search_contract_cases',
      description: '查找系统合同数据，支持通过关键词检索，并能定位文档中的关键内容。在用户要求检索合同或参考案例时使用。',
      parameters: {
        query: { type: 'string', description: '检索核心关键词', required: true },
        case_category: { type: 'string', description: '案例类别，如 买卖合同, 建设工程, 劳动争议', required: false },
        key_content_keywords: { type: 'string', description: '文档内关键内容过滤词，用于定位特定论述', required: false },
        year_range: { type: 'string', description: '案例年份范围，例如 2020-2024', required: false },
        limit: { type: 'number', description: '返回结果的数量限制', required: false }
      }
    });

    this.registerTool({
      name: 'ask_user',
      description: '当需要向用户追问缺失的信息、澄清意图或请求进一步指示时使用。调用此工具将挂起当前任务流，等待用户回复。',
      parameters: {
        question: { type: 'string', description: '向用户询问的具体问题或话术', required: true }
      }
    });
  }
}

// 导出单例
export const skillRegistry = new SkillRegistry();
