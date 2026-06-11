import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Send, Bot, User, ShieldAlert, Terminal, Activity, Square, Wrench, CheckCircle2, AlertCircle, Loader2, ChevronDown, ChevronUp, Cpu, Zap, Globe } from 'lucide-react';
import { AgentWorkbench } from './components/AgentWorkbench';

interface Message {
  id: string;
  role: 'user' | 'agent' | 'plan' | 'tool';
  content: string;
  reasoning?: string;
  data?: any; // For plan data or tool data
  toolName?: string;
  toolArgs?: any;
  toolStatus?: 'calling' | 'success' | 'error';
  toolResult?: any;
  error?: string;
}

interface LogEntry {
  id: string;
  timestamp: string;
  type: 'DEBUG' | 'INFO' | 'ERROR' | 'USER';
  message: string;
  payload?: string;
}

export default function App() {
  const [sessionId, setSessionId] = useState(() => `session-${Math.random().toString(36).substring(7)}`);
  const [messages, setMessages] = useState<Message[]>([
    { id: '1', role: 'agent', content: '您好，我是您的智能助手。请告诉我您的需求，我将为您制定计划并执行。' }
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  
  // 状态：保存后端的规划与执行结果
  const [currentPlan, setCurrentPlan] = useState<any>(null);
  const currentPlanRef = useRef<any>(null);
  
  // 同步 ref
  useEffect(() => {
    currentPlanRef.current = currentPlan;
  }, [currentPlan]);

  const [executionResult, setExecutionResult] = useState<any>({ results: {} });
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);

  const addLog = (type: LogEntry['type'], message: string, payload?: string) => {
    setLogs(prev => [...prev, {
      id: Math.random().toString(36).substring(7),
      timestamp: new Date().toLocaleTimeString(),
      type,
      message,
      payload
    }]);
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const scrollLogsToBottom = () => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  useEffect(() => {
    scrollLogsToBottom();
  }, [logs]);

  const handleSend = async () => {
    if (!input.trim() || isLoading) return;

    const userMsg: Message = { id: Date.now().toString(), role: 'user', content: input };
    setMessages(prev => [...prev, userMsg]);
    setInput('');
    setIsLoading(true);
    // Note: We don't clear currentPlan here if we want to resume
    addLog('USER', `用户输入: ${userMsg.content}`);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          userInput: userMsg.content, 
          sessionId: sessionId,
          // If there's an existing plan, we might want to pass its ID to resume
          planId: currentPlan?.planId 
        })
      });

      if (!response.body) throw new Error('ReadableStream not supported');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const event = JSON.parse(line.slice(6));
              processAgentEvent(event);
            } catch (e) {
              console.error("Error parsing SSE event:", e);
            }
          }
        }
      }
    } catch (error: any) {
      setMessages(prev => [...prev, { 
        id: Date.now().toString(), 
        role: 'agent', 
        content: `[系统异常] 任务执行失败: ${error.message}` 
      }]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAbort = async () => {
    if (!isLoading) return;
    
    addLog('INFO', '正在请求中止执行...');
    try {
      const response = await fetch('/api/chat/abort', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId })
      });
      
      if (response.ok) {
        addLog('INFO', '中止信号已发送。');
        // 前端先行停止加载状态
        setIsLoading(false);
        // 立即在对话流中添加中止消息
        setMessages(prev => [...prev, { 
          id: `abort-${Date.now()}`, 
          role: 'agent', 
          content: '[用户中止了本次执行]' 
        }]);
      } else {
        addLog('ERROR', '中止请求失败。');
      }
    } catch (error: any) {
      addLog('ERROR', `中止请求异常: ${error.message}`);
    }
  };

  const processAgentEvent = (event: any) => {
    switch (event.type) {
      case 'DEBUG_LOG':
        addLog('DEBUG', event.message.startsWith('[DEBUG]') ? event.message.replace('[DEBUG]', '').trim() : event.message, event.payload);
        break;
      case 'BYPASS': {
        const intent = event.data.intent;
        const status = event.data.status;
        let prefix = '[助手回复]';
        
        if (status === 'SUSPENDED') {
          prefix = '[需要补充信息]';
        } else if (intent === 'OUT_OF_SCOPE') {
          prefix = '[服务引导]';
        } else if (intent === 'CHITCHAT') {
          prefix = '[助手闲聊]';
        }

        setMessages(prev => [...prev, { 
          id: Date.now().toString(), 
          role: 'agent', 
          content: `${prefix} ${event.data.message}` 
        }]);
        break;
      }
      case 'PLAN_GENERATED': {
        // 如果是从旧 Plan 发起的“重新规划/生成新 Plan”，我们会直接覆盖 currentPlan
        // 前端 UI 会自然地从 旧的完成态任务列表 切换到 新的任务列表
        setCurrentPlan(event.data);
        const nodeCount = Object.keys(event.data?.nodes || {}).length;
        if (nodeCount === 0) {
          addLog('INFO', `初始化自主执行画布，分派 Plan ID: ${event.data.planId}`);
        } else {
          addLog('INFO', `自主规划完成，已建立/更新 ${nodeCount} 项子任务阶段`);
        }
        break;
      }
      case 'PLAN_RESUMED':
        setCurrentPlan(event.data);
        addLog('INFO', `任务执行已恢复，Plan ID: ${event.data.planId}`);
        break;
      case 'NODE_STARTED':
        if (event.nodeName) {
          addLog('INFO', `开始执行任务: ${event.nodeName}`);
        }
        setCurrentPlan(prev => {
          if (!prev) return prev;
          const newNodes = { ...prev.nodes };
          if (newNodes[event.nodeId]) {
            newNodes[event.nodeId] = { ...newNodes[event.nodeId], status: 'RUNNING' };
          }
          return { ...prev, nodes: newNodes };
        });
        break;
      case 'NODE_COMPLETED':
        if (event.nodeName) {
          addLog('INFO', `任务已完成: ${event.nodeName}`);
          // 幂等性检查：防止重复显示相同节点的完成消息
          setMessages(prev => {
            const planContext = event.planId || 'unknown_plan';
            const prefix = `result-${planContext}-${event.nodeId}-`;
            const exists = prev.some(m => m.id.startsWith(prefix));
            if (exists) return prev;
            
            return [...prev, {
              id: `${prefix}${Date.now()}`,
              role: 'agent',
              content: `**[任务完成] ${event.nodeName}**\n\n${event.result}`,
              reasoning: event.reasoning
            }];
          });
        }
        setCurrentPlan(prev => {
          if (!prev) return prev;
          const newNodes = { ...prev.nodes };
          if (newNodes[event.nodeId]) {
            newNodes[event.nodeId] = { ...newNodes[event.nodeId], status: 'COMPLETED' };
          }
          return { ...prev, nodes: newNodes };
        });
        setExecutionResult((prev: any) => ({
          ...prev,
          results: { ...prev.results, [event.nodeId]: event.result }
        }));
        break;
      case 'NODE_SUSPENDED':
        if (event.nodeName) {
          addLog('INFO', `等待用户输入: ${event.nodeName}`);
        }
        setCurrentPlan(prev => {
          if (!prev) return prev;
          const newNodes = { ...prev.nodes };
          if (newNodes[event.nodeId]) {
            newNodes[event.nodeId] = { ...newNodes[event.nodeId], status: 'SUSPENDED_FOR_HITL' };
          }
          return { ...prev, nodes: newNodes };
        });
        setMessages(prev => [...prev, { 
          id: Date.now().toString(), 
          role: 'agent', 
          content: `[等待用户] ${event.messageToUser}`,
          reasoning: event.reasoning
        }]);
        break;
      case 'NODE_ACTION':
        if (event.toolName) {
          // 仅在工具执行成功或失败时产生显性卡片，跳过 calling 状态以避免冗余
          if (event.toolStatus === 'calling') {
            addLog('INFO', `工具开始物理执行: ${event.toolName}`);
            return;
          }

          setMessages(prev => [
            ...prev,
            {
              id: `tool-${event.callId || Date.now()}-${event.toolStatus}`,
              role: 'tool',
              content: `**[调用工具: ${event.toolName}]**\n\n${event.message || ''}`,
              toolName: event.toolName,
              toolArgs: event.toolArgs,
              toolStatus: event.toolStatus,
              toolResult: event.toolResult,
              error: event.error,
              reasoning: event.reasoning
            }
          ]);
        } else {
          // 处理不带 toolName 的进度消息，作为普通 Agent 消息展示
          setMessages(prev => [...prev, {
            id: `action-${event.nodeId}-${Date.now()}`,
            role: 'agent',
            content: event.message || '',
            reasoning: event.reasoning
          }]);
        }
        break;
      case 'NODE_FAILED':
        if (event.nodeName) {
          addLog('ERROR', `任务执行失败: ${event.nodeName} - ${event.error}`);
        }
        setCurrentPlan(prev => {
          if (!prev) return prev;
          const newNodes = { ...prev.nodes };
          if (newNodes[event.nodeId]) {
            newNodes[event.nodeId] = { ...newNodes[event.nodeId], status: 'FAILED' };
          }
          return { ...prev, nodes: newNodes };
        });
        break;
      case 'EXECUTION_FINISHED':
        const finishMsg = event.status === 'SUCCESS' 
          ? `整个流程已圆满完成` 
          : event.status === 'SUSPENDED'
            ? `流程已挂起，等待人工介入`
            : `流程异常中断: ${event.error}`;
        
        addLog(event.status === 'FAILED' ? 'ERROR' : 'INFO', finishMsg);
        
        // 仅在非挂起且非成功（即失败）时发送总结消息，因为成功时每个节点已经发过详细结论了
        if (event.status === 'FAILED') {
          setMessages(prev => [...prev, { 
            id: Date.now().toString(), 
            role: 'agent', 
            content: `任务执行失败: ${event.error}`
          }]);
        } else if (event.status === 'SUCCESS') {
          setMessages(prev => {
            const exists = prev.some(m => m.id === `finish-success-${currentPlanRef.current?.planId}`);
            if (exists) return prev;

            return [...prev, { 
              id: `finish-success-${currentPlanRef.current?.planId}`, 
              role: 'agent', 
              content: `✨ 所有任务已完成。请回顾上方各阶段的详细结论。`
            }];
          });
        }
        break;
      case 'ERROR':
        setMessages(prev => [...prev, { 
          id: Date.now().toString(), 
          role: 'agent', 
          content: `[系统错误] ${event.message}` 
        }]);
        break;
    }
  };

  const handleNewChat = () => {
    setMessages([{ id: '1', role: 'agent', content: '您好，我是您的智能助手。请告诉我您的需求，我将为您制定计划并执行。' }]);
    setCurrentPlan(null);
    setExecutionResult({ results: {} });
    setLogs([]);
    setSessionId(`session-${Math.random().toString(36).substring(7)}`);
    addLog('INFO', '已开启新会话，记忆已重置。');
  };

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans text-slate-900">
      
      {/* 左侧：主对话区域 */}
      <div className="flex-1 flex flex-col bg-white border-r border-slate-200 relative">
        <div className="p-4 border-b border-slate-200 bg-white/80 backdrop-blur-xl flex items-center justify-between z-10">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-blue-50 rounded-lg border border-blue-100">
              <ShieldAlert className="w-5 h-5 text-blue-600" />
            </div>
            <div>
              <h1 className="font-bold text-slate-800 tracking-tight text-sm">LRS Agent</h1>
              <div className="flex items-center space-x-2">
                <span className={`flex h-1.5 w-1.5 rounded-full ${isLoading ? 'bg-green-500 animate-pulse' : 'bg-slate-300'}`} />
                <span className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">
                  {isLoading ? '正在处理' : '就绪'}
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center space-x-4">
            <button 
              onClick={handleNewChat}
              className="px-3 py-1.5 rounded-md text-[10px] font-bold text-blue-600 uppercase tracking-widest hover:bg-blue-50 border border-blue-100 transition-all active:scale-95"
            >
              开启新会话
            </button>
          </div>
        </div>
        
        <div className="flex-1 relative flex flex-col overflow-hidden z-10">
          {/* 吸顶任务清单 */}
          {currentPlan && (
            <motion.div 
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              className="z-20"
            >
              <AgentWorkbench plan={currentPlan} />
            </motion.div>
          )}
          
          <div className="flex-1 overflow-y-auto p-6 space-y-8 scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent">
            <AnimatePresence mode="popLayout">
              {messages.map((msg, idx) => (
                <motion.div 
                  key={msg.id} 
                  initial={{ opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.3, delay: idx === messages.length - 1 ? 0.1 : 0 }}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {msg.role === 'tool' ? (
                    <div className="flex flex-row max-w-full w-full">
                      <div className="flex-shrink-0 h-8 w-8 rounded-lg bg-slate-50 mr-4 flex items-center justify-center border border-slate-200">
                        <Wrench className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                      <div className="flex-1 max-w-[85%]">
                        <div className="py-2.5 px-4 rounded-xl border border-slate-100 bg-slate-50/50 backdrop-blur-sm flex items-center justify-between group transition-all hover:border-slate-200">
                          <div className="flex items-center space-x-3">
                            <div className="flex items-center justify-center">
                              {msg.toolStatus === 'calling' && <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />}
                              {msg.toolStatus === 'success' && <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />}
                              {msg.toolStatus === 'error' && <AlertCircle className="w-3.5 h-3.5 text-red-500" />}
                            </div>
                            <span className="text-xs font-medium text-slate-600 tracking-wide">
                              {msg.content}
                            </span>
                          </div>
                          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-md uppercase tracking-tighter border ${
                            msg.toolStatus === 'calling' ? 'text-blue-500 border-blue-100 bg-blue-50' :
                            msg.toolStatus === 'success' ? 'text-green-600 border-green-100 bg-green-50' :
                            'text-red-600 border-red-100 bg-red-50'
                          }`}>
                            {msg.toolStatus === 'calling' ? '执行中' : msg.toolStatus === 'success' ? '已完成' : '失败'}
                          </span>
                        </div>
                        {msg.error && (
                          <p className="mt-1.5 ml-1 text-[10px] text-red-500 font-medium flex items-center space-x-1">
                            <AlertCircle className="w-3 h-3" />
                            <span>{msg.error}</span>
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className={`flex w-full ${msg.role === 'user' ? 'flex-row-reverse max-w-[85%]' : 'flex-row max-w-full'}`}>
                      <div className={`flex-shrink-0 h-9 w-9 rounded-xl flex items-center justify-center shadow-sm ${msg.role === 'user' ? 'bg-blue-600 ml-4' : 'bg-slate-800 mr-4'}`}>
                        {msg.role === 'user' ? <User className="w-5 h-5 text-white" /> : <Bot className="w-5 h-5 text-white" />}
                      </div>
                      
                      <div className="flex-1">
                        <div className={`p-4 rounded-2xl text-sm leading-relaxed shadow-sm whitespace-pre-wrap relative overflow-hidden ${
                          msg.role === 'user' 
                            ? 'bg-blue-600 text-white rounded-tr-none' 
                            : 'bg-slate-100 text-slate-800 rounded-tl-none border border-slate-200'
                        }`}>
                          {msg.content}
                          
                          {msg.reasoning && (
                            <details className="mt-4 pt-4 border-t border-slate-200">
                              <summary className="cursor-pointer text-[10px] font-bold text-slate-400 hover:text-blue-600 transition-colors uppercase tracking-widest flex items-center space-x-2">
                                <Zap className="w-3 h-3" />
                                <span>核心推理过程</span>
                              </summary>
                              <div className="mt-3 text-[11px] text-slate-500 italic leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-100">
                                {msg.reasoning}
                              </div>
                            </details>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </motion.div>
              ))}
            </AnimatePresence>
            
            {isLoading && (
              <motion.div 
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                className="flex justify-start"
              >
                <div className="flex flex-row max-w-[80%]">
                  <div className="flex-shrink-0 h-9 w-9 rounded-xl bg-slate-800 mr-4 flex items-center justify-center shadow-sm">
                    <Bot className="w-5 h-5 text-white" />
                  </div>
                  <div className="p-4 rounded-2xl bg-slate-100 text-slate-500 text-sm flex items-center space-x-4 border border-slate-200 rounded-tl-none">
                    <div className="flex space-x-1.5">
                      <motion.div animate={{ scale: [1, 1.5, 1] }} transition={{ repeat: Infinity, duration: 1 }} className="w-1.5 h-1.5 bg-blue-400 rounded-full" />
                      <motion.div animate={{ scale: [1, 1.5, 1] }} transition={{ repeat: Infinity, duration: 1, delay: 0.2 }} className="w-1.5 h-1.5 bg-blue-400 rounded-full" />
                      <motion.div animate={{ scale: [1, 1.5, 1] }} transition={{ repeat: Infinity, duration: 1, delay: 0.4 }} className="w-1.5 h-1.5 bg-blue-400 rounded-full" />
                    </div>
                    <span className="font-medium italic tracking-wide">正在思考并生成回复...</span>
                  </div>
                </div>
              </motion.div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        <div className="p-6 border-t border-slate-100 bg-white">
          <div className="relative flex items-center bg-slate-50 border border-slate-200 rounded-2xl p-1.5 shadow-sm focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 transition-all group">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSend()}
              placeholder="请输入您的指令或问题..."
              className="flex-1 bg-transparent border-none focus:ring-0 text-sm px-4 py-3 text-slate-800 placeholder-slate-400"
              disabled={isLoading}
            />
            
            <motion.button
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={isLoading ? handleAbort : handleSend}
              disabled={!isLoading && !input.trim()}
              className={`p-3 rounded-xl transition-all shadow-sm flex items-center justify-center min-w-[48px] ${
                isLoading 
                  ? 'bg-red-50 text-red-600 border border-red-100 hover:bg-red-100' 
                  : 'bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-30 disabled:grayscale shadow-blue-600/10'
              }`}
            >
              {isLoading ? (
                <Square className="w-5 h-5 fill-current" />
              ) : (
                <Send className="w-5 h-5" />
              )}
            </motion.button>
          </div>
          <div className="mt-4 flex items-center justify-center space-x-6 opacity-40 grayscale hover:grayscale-0 transition-all">
            <div className="flex items-center space-x-1.5">
              <Globe className="w-3 h-3" />
              <span className="text-[9px] font-bold uppercase tracking-widest text-slate-600">全局节点</span>
            </div>
            <div className="flex items-center space-x-1.5">
              <Zap className="w-3 h-3" />
              <span className="text-[9px] font-bold uppercase tracking-widest text-slate-600">极速引擎</span>
            </div>
            <div className="flex items-center space-x-1.5">
              <ShieldAlert className="w-3 h-3" />
              <span className="text-[9px] font-bold uppercase tracking-widest text-slate-600">安全协议</span>
            </div>
          </div>
        </div>
      </div>

      {/* 右侧：实时调试日志窗口 */}
      <div className="w-[420px] bg-slate-900 flex flex-col shadow-2xl border-l border-slate-800 relative overflow-hidden">
        <div className="p-4 border-b border-slate-800 bg-slate-900/80 backdrop-blur-md flex items-center justify-between z-10">
          <div className="flex items-center space-x-3">
            <div className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
            <h2 className="text-[10px] font-bold text-slate-400 uppercase tracking-[0.2em]">系统观测矩阵 (Logs)</h2>
          </div>
          <div className="flex items-center space-x-2">
            <Activity className="w-3.5 h-3.5 text-slate-600" />
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto p-5 font-mono text-[10px] space-y-4 scrollbar-thin scrollbar-thumb-slate-800 scrollbar-track-transparent z-10">
          {logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-700 space-y-4">
              <div className="p-4 rounded-full bg-slate-800/50 border border-slate-800">
                <Terminal className="w-8 h-8 opacity-20" />
              </div>
              <p className="italic text-[11px] tracking-wide">等待系统遥测数据...</p>
            </div>
          ) : (
            logs.map((log) => (
              <motion.div 
                key={log.id} 
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                className={`p-3 rounded-xl border transition-all hover:bg-white/5 ${
                  log.type === 'DEBUG' ? 'bg-blue-500/5 border-blue-500/10 text-blue-300/70' :
                  log.type === 'ERROR' ? 'bg-red-500/5 border-red-500/10 text-red-400' :
                  log.type === 'USER' ? 'bg-green-500/5 border-green-500/10 text-green-300/70' :
                  'bg-slate-800/20 border-slate-800/40 text-slate-500'
                }`}
              >
                <div className="flex items-center justify-between mb-2 opacity-60">
                  <div className="flex items-center space-x-2">
                    <span className={`text-[8px] font-black px-1.5 py-0.5 rounded uppercase tracking-tighter ${
                      log.type === 'DEBUG' ? 'bg-blue-500/20 text-blue-400' :
                      log.type === 'ERROR' ? 'bg-red-500/20 text-red-400' :
                      log.type === 'USER' ? 'bg-green-500/20 text-green-400' :
                      'bg-slate-700 text-slate-300'
                    }`}>
                      {log.type}
                    </span>
                    <span className="text-[9px] font-medium text-slate-600">{log.timestamp}</span>
                  </div>
                </div>
                <div className="whitespace-pre-wrap break-all leading-relaxed font-medium">
                  {log.message}
                </div>
                {log.payload && (
                  <details className="mt-3 group">
                    <summary className="cursor-pointer text-[9px] font-bold text-blue-400/60 hover:text-blue-400 transition-all uppercase tracking-widest flex items-center space-x-1.5">
                      <ChevronDown className="w-3 h-3 group-open:rotate-180 transition-transform" />
                      <span>查看原始载荷 (Payload)</span>
                    </summary>
                    <div className="mt-3 p-3 bg-black/60 rounded-xl border border-slate-800/50 overflow-x-auto shadow-inner">
                      <pre className="text-[9px] text-slate-400 whitespace-pre-wrap leading-relaxed">
                        {log.payload}
                      </pre>
                    </div>
                  </details>
                )}
              </motion.div>
            ))
          )}
          <div ref={logsEndRef} />
        </div>
      </div>
    </div>
  );
}

