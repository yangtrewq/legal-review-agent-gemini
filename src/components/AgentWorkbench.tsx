import React from 'react';
import { motion } from 'motion/react';
import { CheckCircle, Clock, AlertCircle, PlayCircle, Activity, Loader2 } from 'lucide-react';

interface AgentWorkbenchProps {
  plan: any;
  executionResult?: any;
  isIntegrated?: boolean;
}

export function AgentWorkbench({ plan }: AgentWorkbenchProps) {
  if (!plan) return null;

  const nodes = Object.values(plan.nodes || {});

  return (
    <div className="sticky top-0 z-20 bg-white/90 backdrop-blur-xl border-b border-slate-200 shadow-sm px-6 py-3 transition-all max-h-[240px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-200">
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center space-x-2">
            <Activity className="w-3.5 h-3.5 text-blue-600" />
            <h3 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">任务清单</h3>
          </div>
          <span className="text-[9px] font-medium text-slate-400 font-mono">PLAN_ID: {plan.planId.slice(0, 8)}</span>
        </div>
        
        <div className="space-y-1.5">
          {nodes.map((node: any, idx: number) => (
            <div key={node.id} className="flex items-center py-1 group">
              <div className="flex-shrink-0 w-5 flex justify-center mr-3">
                {node.status === 'RUNNING' ? (
                  <motion.div 
                    animate={{ rotate: 360 }} 
                    transition={{ repeat: Infinity, duration: 2, ease: "linear" }}
                  >
                    <Loader2 className="w-3.5 h-3.5 text-blue-500" />
                  </motion.div>
                ) : node.status === 'COMPLETED' ? (
                  <CheckCircle className="w-3.5 h-3.5 text-green-500" />
                ) : node.status === 'FAILED' ? (
                  <AlertCircle className="w-3.5 h-3.5 text-red-500" />
                ) : node.status === 'SUSPENDED_FOR_HITL' ? (
                  <Clock className="w-3.5 h-3.5 text-amber-500" />
                ) : (
                  <div className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                )}
              </div>
              
              <div className="flex-1 flex items-center justify-between min-w-0">
                <span className={`text-xs truncate transition-colors ${
                  node.status === 'RUNNING' ? 'text-blue-600 font-medium' : 
                  node.status === 'COMPLETED' ? 'text-slate-400 line-through decoration-slate-300' : 
                  'text-slate-600'
                }`}>
                  {node.name}
                </span>
                
                <div className="flex items-center ml-4">
                  {node.status === 'RUNNING' && (
                    <div className="flex space-x-0.5 mr-3">
                      <motion.div animate={{ opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1 }} className="w-1 h-1 bg-blue-500 rounded-full" />
                      <motion.div animate={{ opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1, delay: 0.2 }} className="w-1 h-1 bg-blue-500 rounded-full" />
                      <motion.div animate={{ opacity: [0.3, 1, 0.3] }} transition={{ repeat: Infinity, duration: 1, delay: 0.4 }} className="w-1 h-1 bg-blue-500 rounded-full" />
                    </div>
                  )}
                  <span className={`text-[9px] font-bold uppercase tracking-tighter ${
                    node.status === 'RUNNING' ? 'text-blue-500' : 
                    node.status === 'COMPLETED' ? 'text-green-500' : 
                    node.status === 'FAILED' ? 'text-red-500' : 
                    node.status === 'SUSPENDED_FOR_HITL' ? 'text-amber-500' : 
                    'text-slate-300'
                  }`}>
                    {node.status === 'RUNNING' ? '执行中' : 
                     node.status === 'COMPLETED' ? '已完成' : 
                     node.status === 'FAILED' ? '失败' : 
                     node.status === 'SUSPENDED_FOR_HITL' ? '等待' : '待处理'}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

