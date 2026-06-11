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
        
        // 检查此平面是否已经终态结账（所有节点都已 COMPLETED）
        if (plan) {
          const allNodesCompleted = Object.values(plan.nodes).every((node: any) => node.status === 'COMPLETED');
          if (allNodesCompleted) {
            console.log(`[API] Plan ${planId} is already completed. Discarding to restart.`);
            plan = undefined;
          }
        }

        if (plan) {
          console.log(`[API] Resuming autonomous execution for plan: ${planId}`);
          
          // 显式唤醒挂起或因中止而处于运行状态 of 节点，将其置为 PENDING
          Object.values(plan.nodes).forEach((node: any) => {
            if (node.status === 'SUSPENDED_FOR_HITL' || node.status === 'RUNNING') {
              node.status = 'PENDING';
            }
          });
          sendEvent({ type: 'PLAN_RESUMED', data: plan });
        }
      }

      if (!plan) {
        // 1. 意图路由
        const routeResult = await intentRouter.route(userInput, (event) => sendEvent(event));
        console.log("[API] Intent Route Result:", routeResult);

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

        // 2. 初始化全新的空白计划，派驻至自主流程中
        const { v4: uuidv4 } = await import('uuid');
        const newPlanId = uuidv4();
        plan = {
          planId: newPlanId,
          nodes: {},
          entryNodes: [],
          reviewGoal: userInput,
        };

        const wm = memoryManager.getOrCreateWorkingMemory(newPlanId);
        wm.metadata.reviewGoal = userInput;

        taskPlanner.savePlan(plan);
        console.log("[API] Generated initial blank plan for autonomous execution:", plan.planId);

        if (memoryManager.isAborted(sessionId)) {
          throw new Error('用户中止了执行');
        }

        // 播报初始面板（空白）
        sendEvent({ type: 'PLAN_GENERATED', data: plan });
      }

      // 3. 执行自主认知规划大循环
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
