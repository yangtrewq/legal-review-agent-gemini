import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import dotenv from "dotenv";
import fs from "fs";

import { DAGPlan } from "./src/types/agent";

dotenv.config({ override: true });

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // ============================================================================
  // API Routes (Control Plane & Data Plane)
  // ============================================================================

  // API routes go here
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // 模拟入口网关：接收用户多模态输入
  app.post("/api/chat", async (req, res) => {
    const { userInput, sessionId = "default-session", planId } = req.body;

    // 设置 SSE 响应头
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (event: any) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      const { intentRouter } = await import("./src/services/intentRouter");
      const { taskPlanner } = await import("./src/services/taskPlanner");
      const { agentOrchestrator } = await import("./src/services/orchestrator");
      const { memoryManager } = await import("./src/services/memoryManager");

      // 记录会话历史
      memoryManager.addSessionTurn(sessionId, "user", userInput);

      let plan;
      
      // 如果提供了 planId，尝试恢复执行
      if (planId) {
        plan = taskPlanner.getPlan(planId);
        
        // 【特性增加】：检查此平面是否已经终态结账（所有节点都已 COMPLETED）
        if (plan) {
          const allNodesCompleted = Object.values(plan.nodes).every((node: any) => node.status === 'COMPLETED');
          if (allNodesCompleted) {
            console.log(`[API] Plan ${planId} is already completed. Discarding to restart Intent Routing.`);
            plan = undefined; // 丢弃旧图，跌入后续新建流程
          }
        }

        if (plan) {
          const wm = memoryManager.getWorkingMemory(planId);
          
          // 关键：检查是否是“规划器”发出的澄清请求
          if (wm?.metadata.isAwaitingPlannerClarification) {
            console.log(`[API] Resuming from Planner Clarification for plan: ${planId}`);
            
            // 1. 清除标记
            wm.metadata.isAwaitingPlannerClarification = false;

            // 2. 直接调用 TaskPlanner 进行重规划，将用户输入作为反馈
            const planningResult = await taskPlanner.generatePlan(
              plan.reviewGoal || wm.metadata.reviewGoal || '任务执行',
              sessionId,
              (event) => sendEvent(event),
              plan,
              userInput
            );

            // 3. 处理重规划结果 (可能又是澄清，也可能是新计划)
            if ('type' in planningResult && planningResult.type === 'CLARIFICATION') {
              wm.metadata.isAwaitingPlannerClarification = true;
              memoryManager.addSessionTurn(sessionId, 'agent', `[规划挂起] ${planningResult.message}`);
              sendEvent({ 
                type: "BYPASS", 
                data: { status: "SUSPENDED", intent: "COMPLEX_TASK", message: planningResult.message }
              });
              res.end();
              return;
            }

            const newPlan = planningResult as DAGPlan;
            sendEvent({ type: 'PLAN_GENERATED', data: newPlan });

            // 4. 迁移记忆并热替换
            const newWm = memoryManager.getOrCreateWorkingMemory(newPlan.planId);
            newWm.nodeObservations = { ...wm.nodeObservations };
            newWm.metadata = { ...wm.metadata, planId: newPlan.planId };
            
            plan = newPlan;
          } else {
            console.log(`[API] Resuming Node Execution for plan: ${planId}`);
            // 显式唤醒挂起或因中止而处于运行状态的节点，将其重置为 PENDING 状态
            Object.values(plan.nodes).forEach((node: any) => {
              if (node.status === 'SUSPENDED_FOR_HITL' || node.status === 'RUNNING') {
                node.status = 'PENDING';
              }
            });
            sendEvent({ type: 'PLAN_RESUMED', data: plan });
          }
        }
      }

      if (!plan) {
        // 1. 意图路由
        const routeResult = await intentRouter.route(userInput, (event) => sendEvent(event));
        console.log("[API] Intent Route Result:", routeResult);

        // 路由后检查中止
        if (memoryManager.isAborted(sessionId)) {
          throw new Error('用户中止了执行');
        }

        if (routeResult.intent === "CHITCHAT") {
          const { chitchatService } = await import("./src/services/chitchatService");
          const responseText = await chitchatService.generateResponse(userInput);
          
          memoryManager.addSessionTurn(sessionId, 'agent', responseText);
          
          sendEvent({ 
            type: "BYPASS", 
            data: {
              status: "BYPASS", 
              intent: "CHITCHAT", 
              message: responseText 
            }
          });
          res.end();
          return;
        }

        if (routeResult.intent === "OUT_OF_SCOPE") {
          const { guidanceService } = await import("./src/services/guidanceService");
          const responseText = await guidanceService.generateOutOfScopeResponse(userInput);
          
          memoryManager.addSessionTurn(sessionId, 'agent', responseText);
          
          sendEvent({ 
            type: "BYPASS", 
            data: {
              status: "BYPASS", 
              intent: "OUT_OF_SCOPE", 
              message: responseText 
            }
          });
          res.end();
          return;
        }

        if (routeResult.intent !== "COMPLEX_TASK") {
          const bypassMsg = "当前请求未进入复杂任务执行链路。";
          memoryManager.addSessionTurn(sessionId, 'agent', bypassMsg);
          sendEvent({ 
            type: "BYPASS", 
            data: {
              status: "BYPASS", 
              intent: routeResult.intent, 
              message: bypassMsg 
            }
          });
          res.end();
          return;
        }

        // 2. 任务规划 (主链路)
        const planningResult = await taskPlanner.generatePlan(userInput, sessionId, (event) => sendEvent(event));
        
        // 处理澄清请求 (Planner HITL)
        if ('type' in planningResult && planningResult.type === 'CLARIFICATION') {
          console.log(`[API] Planner requested clarification: ${planningResult.message}`);
          
          // 记录到会话历史
          memoryManager.addSessionTurn(sessionId, 'agent', `[规划挂起] ${planningResult.message}`);
          
          sendEvent({ 
            type: "BYPASS", 
            data: {
              status: "SUSPENDED", 
              intent: "LEGAL_REVIEW", 
              message: planningResult.message 
            }
          });
          res.end();
          return;
        }

        plan = planningResult as DAGPlan;
        console.log("[API] Generated Plan:", plan.planId);
        
        sendEvent({
          type: 'DEBUG_LOG',
          message: `[Server] Planner output nodes count: ${Object.keys(plan.nodes).length}`,
          payload: JSON.stringify(plan.nodes, null, 2)
        });

        // 初始化工作区记忆并存入目标
        const wm = memoryManager.getOrCreateWorkingMemory(plan.planId);
        wm.metadata.reviewGoal = userInput;

        // 规划后检查中止
        if (memoryManager.isAborted(sessionId)) {
          throw new Error('用户中止了执行');
        }

        sendEvent({ type: 'PLAN_GENERATED', data: plan });
      }

      // 3. 异步执行计划 (无论是新计划还是恢复计划)
      await agentOrchestrator.executePlan(plan, sessionId, (event) => {
        sendEvent(event);
      });

      res.end();

    } catch (error: any) {
      console.error("[API] Chat Error:", error);
      sendEvent({ type: 'ERROR', message: error.message });
      res.end();
    }
  });

  // 中止执行接口
  app.post("/api/chat/abort", async (req, res) => {
    const { sessionId } = req.body;
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }

    const { memoryManager } = await import("./src/services/memoryManager");
    memoryManager.setAbortSignal(sessionId);
    console.log(`[API] Abort signal set for session: ${sessionId}`);
    res.json({ status: "ok", message: "Abort signal received" });
  });

  // ============================================================================
  // Vite Middleware (Frontend Delivery)
  // ============================================================================
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
