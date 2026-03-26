/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Play, Square, RotateCcw, Settings, Activity, Cpu, Lightbulb, Power } from 'lucide-react';

// --- Types ---
type ElementType = 'NO' | 'NC' | 'COIL' | 'INV_COIL' | 'SET' | 'RESET' | 'TON';

interface LadderElement {
  id: string;
  type: ElementType;
  address: string;
  preset?: number; // for TON
}

interface Rung {
  id: string;
  elements: LadderElement[]; // Series contacts
  output: LadderElement | null;
}

interface PLCTimer {
  id: string;
  preset: number; // ms
  accumulated: number;
  done: boolean;
  enabled: boolean;
  tt: boolean; // Timer Timing
}

interface PLCState {
  variables: Record<string, boolean>;
  timers: Record<string, PLCTimer>;
}

// --- Constants ---
const SCAN_TIME = 100; // ms

const AVAILABLE_ADDRESSES = [
  'START', 'STOP', 'RESET', 
  'RUN', 
  'GREEN_A', 'YELLOW_A', 'RED_A', 
  'GREEN_B', 'YELLOW_B', 'RED_B',
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8',
  'T1.DN', 'T2.DN', 'T3.DN', 'T4.DN',
  'T1.TT', 'T2.TT', 'T3.TT', 'T4.TT',
  'T1.EN', 'T2.EN', 'T3.EN', 'T4.EN',
];

const COMPONENT_PALETTE: { type: ElementType; label: string; icon: string }[] = [
  { type: 'NO', label: 'Contacto NA', icon: '┤ ├' },
  { type: 'NC', label: 'Contacto NC', icon: '┤/├' },
  { type: 'COIL', label: 'Bobina Directa', icon: '( )' },
  { type: 'INV_COIL', label: 'Bobina Inversa', icon: '(/)' },
  { type: 'SET', label: 'Bobina SET', icon: '(S)' },
  { type: 'RESET', label: 'Bobina RESET', icon: '(R)' },
  { type: 'TON', label: 'Temporizador TON', icon: '[TON]' },
];

export default function App() {
  // --- PLC State ---
  const [plcState, setPlcState] = useState<PLCState>({
    variables: {
      'START': false, 'STOP': false, 'RESET': false,
      'RUN': false,
      'GREEN_A': false, 'YELLOW_A': false, 'RED_A': false,
      'GREEN_B': false, 'YELLOW_B': false, 'RED_B': false,
    },
    timers: {
      'T1': { id: 'T1', preset: 5000, accumulated: 0, done: false, enabled: false, tt: false },
      'T2': { id: 'T2', preset: 2000, accumulated: 0, done: false, enabled: false, tt: false },
      'T3': { id: 'T3', preset: 5000, accumulated: 0, done: false, enabled: false, tt: false },
      'T4': { id: 'T4', preset: 2000, accumulated: 0, done: false, enabled: false, tt: false },
    },
  });

  // --- Ladder State ---
  const [rungs, setRungs] = useState<Rung[]>([
    {
      id: 'rung-0',
      elements: [
        { id: 'e1', type: 'NO', address: 'START' }
      ],
      output: { id: 'o1', type: 'SET', address: 'RUN' }
    },
    {
      id: 'rung-1',
      elements: [
        { id: 'e2', type: 'NO', address: 'STOP' }
      ],
      output: { id: 'o2', type: 'RESET', address: 'RUN' }
    }
  ]);

  const [isRunning, setIsRunning] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [draggedType, setDraggedType] = useState<ElementType | null>(null);

  const mousePosRef = useRef({ x: 0, y: 0 });
  const scrollRafRef = useRef<number | null>(null);

  // --- Auto-scroll during drag ---
  useEffect(() => {
    if (!draggedType) {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      return;
    }

    const handleDragOver = (e: DragEvent) => {
      mousePosRef.current = { x: e.clientX, y: e.clientY };
    };

    const autoScroll = () => {
      const { y } = mousePosRef.current;
      const threshold = 80; // pixels from edge
      const maxSpeed = 20;
      
      if (y > 0 && y < threshold) {
        // Scroll up - speed depends on proximity to edge
        const speed = Math.max(5, (1 - y / threshold) * maxSpeed);
        window.scrollBy(0, -speed);
      } else if (y > window.innerHeight - threshold) {
        // Scroll down
        const distanceToBottom = window.innerHeight - y;
        const speed = Math.max(5, (1 - distanceToBottom / threshold) * maxSpeed);
        window.scrollBy(0, speed);
      }
      scrollRafRef.current = requestAnimationFrame(autoScroll);
    };

    window.addEventListener('dragover', handleDragOver);
    scrollRafRef.current = requestAnimationFrame(autoScroll);

    return () => {
      window.removeEventListener('dragover', handleDragOver);
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [draggedType]);

  // --- PLC Engine ---
  const scanCycle = useCallback(() => {
    setPlcState(prev => {
      // Create fresh copies to avoid state mutation
      const nextVars = { ...prev.variables };
      const nextTimers = Object.fromEntries(
        Object.entries(prev.timers).map(([id, t]) => [id, { ...t }])
      );

      // Helper to get variable value (handling timer bits)
      const getVal = (addr: string) => {
        if (addr.includes('.')) {
          const [id, bit] = addr.split('.');
          const t = nextTimers[id];
          if (!t) return false;
          if (bit === 'DN') return t.done;
          if (bit === 'TT') return t.tt;
          if (bit === 'EN') return t.enabled;
          return false;
        }
        return nextVars[addr] || false;
      };

      // 1. Update Timers (using enabled bits from previous scan)
      Object.keys(nextTimers).forEach(id => {
        const t = nextTimers[id];
        if (t.enabled) {
          if (!t.done) {
            t.tt = true;
            t.accumulated += SCAN_TIME;
            if (t.accumulated >= t.preset) {
              t.done = true;
              t.tt = false;
            }
          } else {
            t.tt = false;
          }
        } else {
          // Reset timer if disabled
          t.accumulated = 0;
          t.done = false;
          t.tt = false;
        }
      });

      // 2. Evaluate Rungs
      rungs.forEach(rung => {
        // Calculate power flow (series)
        let powerFlow = true;
        rung.elements.forEach(el => {
          const val = getVal(el.address);
          if (el.type === 'NO') powerFlow = powerFlow && val;
          if (el.type === 'NC') powerFlow = powerFlow && !val;
        });

        // Apply to output
        if (rung.output) {
          const out = rung.output;
          if (out.type === 'COIL') nextVars[out.address] = powerFlow;
          if (out.type === 'INV_COIL') nextVars[out.address] = !powerFlow;
          if (out.type === 'SET' && powerFlow) nextVars[out.address] = true;
          if (out.type === 'RESET' && powerFlow) nextVars[out.address] = false;
          
          if (out.type === 'TON') {
            const tId = out.address;
            if (nextTimers[tId]) {
              nextTimers[tId].enabled = powerFlow;
            }
          }
        }
      });

      return { variables: nextVars, timers: nextTimers };
    });
  }, [rungs]);

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isRunning) {
      interval = setInterval(scanCycle, SCAN_TIME);
    }
    return () => clearInterval(interval);
  }, [isRunning, scanCycle]);

  // --- Handlers ---
  const handleInput = (id: string, value: boolean) => {
    setPlcState(prev => ({
      ...prev,
      variables: { ...prev.variables, [id]: value }
    }));
  };

  const addRung = () => {
    setRungs([...rungs, { id: `rung-${Date.now()}`, elements: [], output: null }]);
  };

  const removeRung = (id: string) => {
    setRungs(rungs.filter(r => r.id !== id));
  };

  const addElementToRung = (rungId: string, type: ElementType) => {
    setRungs(rungs.map(r => {
      if (r.id !== rungId) return r;
      const newEl: LadderElement = { id: `el-${Date.now()}`, type, address: AVAILABLE_ADDRESSES[0] };
      if (['COIL', 'INV_COIL', 'SET', 'RESET', 'TON'].includes(type)) {
        return { ...r, output: newEl };
      }
      return { ...r, elements: [...r.elements, newEl] };
    }));
  };

  const updateElementAddress = (rungId: string, elId: string, address: string) => {
    setRungs(rungs.map(r => {
      if (r.id !== rungId) return r;
      if (r.output?.id === elId) return { ...r, output: { ...r.output, address } };
      return {
        ...r,
        elements: r.elements.map(el => el.id === elId ? { ...el, address } : el)
      };
    }));
  };

  const removeElement = (rungId: string, elId: string) => {
    setRungs(rungs.map(r => {
      if (r.id !== rungId) return r;
      if (r.output?.id === elId) return { ...r, output: null };
      return { ...r, elements: r.elements.filter(el => el.id !== elId) };
    }));
  };

  const updateTimerPreset = (id: string, preset: number) => {
    setPlcState(prev => ({
      ...prev,
      timers: {
        ...prev.timers,
        [id]: { ...prev.timers[id], preset: Math.max(500, preset) }
      }
    }));
  };

  const resetSystem = () => {
    setPlcState(prev => ({
      ...prev,
      variables: Object.fromEntries(
        Object.keys(prev.variables).map(k => [k, false])
      ),
      timers: Object.fromEntries(
        (Object.entries(prev.timers) as [string, PLCTimer][]).map(([id, t]) => [
          id, 
          { ...t, accumulated: 0, done: false, enabled: false, tt: false }
        ])
      )
    }));
    setIsRunning(false);
  };

  const clearRungs = () => {
    setRungs([]);
  };

  const loadExample = () => {
    resetSystem();
    setRungs([
      {
        id: 'r1',
        elements: [{ id: 'e1', type: 'NO', address: 'START' }],
        output: { id: 'o1', type: 'SET', address: 'RUN' }
      },
      {
        id: 'r2',
        elements: [{ id: 'e2', type: 'NO', address: 'STOP' }],
        output: { id: 'o2', type: 'RESET', address: 'RUN' }
      },
      {
        id: 'r3',
        elements: [
          { id: 'e3', type: 'NO', address: 'RUN' },
          { id: 'e4', type: 'NC', address: 'T4.DN' }
        ],
        output: { id: 'o3', type: 'TON', address: 'T1' }
      },
      {
        id: 'r4',
        elements: [
          { id: 'e5', type: 'NO', address: 'T1.DN' }
        ],
        output: { id: 'o4', type: 'TON', address: 'T2' }
      },
      {
        id: 'r5',
        elements: [
          { id: 'e6', type: 'NO', address: 'T2.DN' }
        ],
        output: { id: 'o5', type: 'TON', address: 'T3' }
      },
      {
        id: 'r6',
        elements: [
          { id: 'e7', type: 'NO', address: 'T3.DN' }
        ],
        output: { id: 'o6', type: 'TON', address: 'T4' }
      },
      {
        id: 'r7',
        elements: [
          { id: 'e8', type: 'NO', address: 'RUN' },
          { id: 'e9', type: 'NC', address: 'T1.DN' }
        ],
        output: { id: 'o7', type: 'COIL', address: 'GREEN_A' }
      },
      {
        id: 'r8',
        elements: [
          { id: 'e10', type: 'NO', address: 'T1.DN' },
          { id: 'e11', type: 'NC', address: 'T2.DN' }
        ],
        output: { id: 'o8', type: 'COIL', address: 'YELLOW_A' }
      },
      {
        id: 'r9',
        elements: [
          { id: 'e12', type: 'NO', address: 'T2.DN' }
        ],
        output: { id: 'o9', type: 'COIL', address: 'RED_A' }
      }
    ]);
  };

  return (
    <div className="min-h-screen bg-[#0f172a] text-slate-200 font-sans selection:bg-blue-500/30">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/50 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-600 rounded-lg shadow-lg shadow-blue-900/20">
              <Cpu className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white">PLC Simulator</h1>
              <p className="text-xs text-slate-400 font-mono">v2.4.0 // Traffic Control</p>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-800 rounded-full border border-slate-700">
              <div className={`w-2 h-2 rounded-full ${isRunning ? 'bg-green-500 animate-pulse' : 'bg-slate-600'}`} />
              <span className="text-xs font-medium uppercase tracking-wider">
                {isRunning ? 'System Active' : 'System Idle'}
              </span>
            </div>
            <button 
              onClick={() => setShowSettings(!showSettings)}
              className="p-2 hover:bg-slate-800 rounded-lg transition-colors"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        {/* Left Column: Visualization & Control */}
        <div className="lg:col-span-5 space-y-8">
          
          {/* Traffic Lights Visualization */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 right-0 p-4 opacity-10">
              <Activity className="w-24 h-24" />
            </div>
            
            <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-500 mb-8 flex items-center gap-2">
              <Lightbulb className="w-4 h-4" /> Intersection Monitor
            </h2>

            <div className="flex justify-around items-end gap-8 h-64">
              {/* Light A */}
              <div className="flex flex-col items-center gap-4">
                <div className="w-20 bg-slate-950 p-3 rounded-3xl border-4 border-slate-800 shadow-inner flex flex-col gap-3">
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['RED_A'] ? 'bg-red-500 shadow-[0_0_20px_rgba(239,68,68,0.6)]' : 'bg-red-950'}`} />
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['YELLOW_A'] ? 'bg-yellow-400 shadow-[0_0_20px_rgba(250,204,21,0.6)]' : 'bg-yellow-950'}`} />
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['GREEN_A'] ? 'bg-green-500 shadow-[0_0_20px_rgba(34,197,94,0.6)]' : 'bg-green-950'}`} />
                </div>
                <span className="text-xs font-mono text-slate-500 uppercase">Street A</span>
              </div>

              {/* Light B */}
              <div className="flex flex-col items-center gap-4">
                <div className="w-20 bg-slate-950 p-3 rounded-3xl border-4 border-slate-800 shadow-inner flex flex-col gap-3">
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['RED_B'] ? 'bg-red-500 shadow-[0_0_20px_rgba(239,68,68,0.6)]' : 'bg-red-950'}`} />
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['YELLOW_B'] ? 'bg-yellow-400 shadow-[0_0_20px_rgba(250,204,21,0.6)]' : 'bg-yellow-950'}`} />
                  <div className={`w-12 h-12 rounded-full transition-all duration-300 ${plcState.variables['GREEN_B'] ? 'bg-green-500 shadow-[0_0_20px_rgba(34,197,94,0.6)]' : 'bg-green-950'}`} />
                </div>
                <span className="text-xs font-mono text-slate-500 uppercase">Street B</span>
              </div>
            </div>
          </section>

          {/* Control Panel */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
            <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-500 mb-6">Control Panel</h2>
            <div className="grid grid-cols-2 gap-4">
              <button
                onMouseDown={() => handleInput('START', true)}
                onMouseUp={() => handleInput('START', false)}
                onMouseLeave={() => handleInput('START', false)}
                className="flex items-center justify-center gap-3 py-4 bg-green-600/10 hover:bg-green-600/20 border border-green-600/30 text-green-400 rounded-xl transition-all active:scale-95 group"
              >
                <Play className="w-5 h-5 group-hover:fill-current" />
                <span className="font-bold uppercase tracking-wider">Start</span>
              </button>
              <button
                onMouseDown={() => handleInput('STOP', true)}
                onMouseUp={() => handleInput('STOP', false)}
                onMouseLeave={() => handleInput('STOP', false)}
                className="flex items-center justify-center gap-3 py-4 bg-red-600/10 hover:bg-red-600/20 border border-red-600/30 text-red-400 rounded-xl transition-all active:scale-95 group"
              >
                <Square className="w-5 h-5 group-hover:fill-current" />
                <span className="font-bold uppercase tracking-wider">Stop</span>
              </button>
              <button
                onClick={resetSystem}
                className="col-span-2 flex items-center justify-center gap-3 py-4 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 rounded-xl transition-all active:scale-95 group"
              >
                <RotateCcw className="w-5 h-5 group-hover:rotate-180 transition-transform duration-500" />
                <span className="font-bold uppercase tracking-wider">Reset</span>
              </button>
              <button
                onClick={() => setIsRunning(!isRunning)}
                className={`col-span-2 flex items-center justify-center gap-3 py-4 rounded-xl transition-all font-bold uppercase tracking-wider ${
                  isRunning 
                    ? 'bg-amber-600/10 border border-amber-600/30 text-amber-400 hover:bg-amber-600/20' 
                    : 'bg-blue-600 border border-blue-500 text-white hover:bg-blue-500 shadow-lg shadow-blue-900/20'
                }`}
              >
                <Power className="w-5 h-5" />
                {isRunning ? 'Pause Simulation' : 'Run Simulation'}
              </button>
            </div>
          </section>

          {/* I/O Status */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-500">I/O Status</h2>
            </div>
            
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <p className="text-[10px] font-bold text-slate-600 uppercase tracking-tighter">Variables</p>
                  {Object.entries(plcState.variables).map(([id, val]) => (
                    <div key={id} className="flex items-center justify-between p-2 bg-slate-950 rounded-lg border border-slate-800">
                      <span className="text-xs font-mono text-slate-400">{id}</span>
                      <div className={`w-3 h-3 rounded-sm ${val ? 'bg-blue-500' : 'bg-slate-800'}`} />
                    </div>
                  ))}
                </div>
                <div className="space-y-2">
                  <p className="text-[10px] font-bold text-slate-600 uppercase tracking-tighter">Timers</p>
                  {(Object.entries(plcState.timers) as [string, PLCTimer][]).map(([id, t]) => (
                    <div key={id} className="p-2 bg-slate-950 rounded-lg border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-mono text-slate-400">{id}</span>
                        <div className={`w-2 h-2 rounded-full ${t.done ? 'bg-green-500' : t.enabled ? 'bg-blue-500 animate-pulse' : 'bg-slate-800'}`} />
                      </div>
                      <div className="w-full h-1 bg-slate-900 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-500" style={{ width: `${(t.accumulated / t.preset) * 100}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Ladder Logic Editor */}
        <div className="lg:col-span-7 space-y-6">
          
          {/* Palette */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-xl">
            <h2 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-4">Component Palette</h2>
            <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
              {COMPONENT_PALETTE.map(comp => (
                <div
                  key={comp.type}
                  draggable
                  onDragStart={() => setDraggedType(comp.type)}
                  onDragEnd={() => setDraggedType(null)}
                  className="px-2 py-3 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl cursor-grab active:cursor-grabbing flex flex-col items-center gap-2 transition-all hover:scale-105 active:scale-95 group"
                >
                  <div className="w-10 h-10 flex items-center justify-center bg-slate-950 rounded-lg border border-slate-800 group-hover:border-blue-500/50 transition-colors">
                    <span className="text-sm font-mono font-bold text-blue-400">{comp.icon}</span>
                  </div>
                  <span className="text-[8px] text-slate-500 uppercase font-bold text-center leading-tight">{comp.label}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl min-h-[600px] flex flex-col">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-500 flex items-center gap-2">
                <RotateCcw className="w-4 h-4" /> Ladder Logic Editor
              </h2>
              <div className="flex gap-2">
                <button
                  onClick={loadExample}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-400 text-[10px] font-bold uppercase rounded-lg transition-colors border border-slate-700"
                >
                  Load Example
                </button>
                <button
                  onClick={clearRungs}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-400 text-[10px] font-bold uppercase rounded-lg transition-colors border border-slate-700"
                >
                  Clear All
                </button>
                <button
                  onClick={addRung}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-bold uppercase rounded-lg transition-colors shadow-lg shadow-blue-900/20"
                >
                  Add Rung
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-8 font-mono overflow-x-auto pb-4">
              {rungs.map((rung, index) => (
                <div key={rung.id} className="relative pl-12 pr-12 group">
                  {/* Rails */}
                  <div className={`absolute left-0 top-0 bottom-0 w-1 bg-slate-800`} />
                  <div className="absolute right-0 top-0 bottom-0 w-1 bg-slate-800" />
                  
                  {/* Label & Remove */}
                  <div className="absolute -left-2 top-0 -translate-x-full text-[10px] text-slate-600 font-bold">{index.toString().padStart(4, '0')}</div>
                  <button 
                    onClick={() => removeRung(rung.id)}
                    className="absolute -right-2 top-0 translate-x-full p-1 text-slate-600 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <Square className="w-3 h-3" />
                  </button>

                  <div 
                    className="relative flex items-center min-h-[80px] border-y border-slate-800/50 hover:bg-slate-800/20 transition-colors"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => draggedType && addElementToRung(rung.id, draggedType)}
                  >
                    {/* Contacts Area */}
                    <div className="flex items-center gap-2 flex-1">
                      {rung.elements.map(el => (
                        <div key={el.id} className="relative group/el">
                          <ContactEditor 
                            element={el} 
                            onUpdate={(addr) => updateElementAddress(rung.id, el.id, addr)}
                            onRemove={() => removeElement(rung.id, el.id)}
                            plcState={plcState}
                          />
                        </div>
                      ))}
                      {rung.elements.length === 0 && (
                        <div className="text-[10px] text-slate-700 italic px-4">Drop contacts here...</div>
                      )}
                    </div>

                    <div className="w-12 h-0.5 bg-slate-800" />

                    {/* Output Area */}
                    <div className="w-32 flex justify-center">
                      {rung.output ? (
                        <OutputEditor 
                          element={rung.output}
                          onUpdate={(addr) => updateElementAddress(rung.id, rung.output!.id, addr)}
                          onRemove={() => removeElement(rung.id, rung.output!.id)}
                          plcState={plcState}
                        />
                      ) : (
                        <div className="text-[10px] text-slate-700 italic border border-dashed border-slate-800 rounded p-2">Drop coil...</div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </main>

      {/* Configuration / Settings Overlay */}
      <AnimatePresence>
        {showSettings && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
            <motion.section
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl max-w-2xl w-full"
            >
              <div className="flex justify-between items-center mb-8">
                <h2 className="text-lg font-bold uppercase tracking-widest text-white">Timer Configuration</h2>
                <button 
                  onClick={() => setShowSettings(false)}
                  className="p-2 hover:bg-slate-800 rounded-lg text-slate-400"
                >
                  <Square className="w-5 h-5 rotate-45" />
                </button>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                {(Object.entries(plcState.timers) as [string, PLCTimer][]).map(([id, timer]) => (
                  <div key={id} className="space-y-4 bg-slate-950 p-4 rounded-xl border border-slate-800">
                    <div className="flex justify-between items-center">
                      <span className="text-sm font-mono font-bold text-slate-200">{id}</span>
                      <span className="text-xs font-mono text-blue-400 bg-blue-500/10 px-2 py-1 rounded">{timer.preset}ms</span>
                    </div>
                    <input 
                      type="range"
                      min="500"
                      max="15000"
                      step="500"
                      value={timer.preset}
                      onChange={(e) => updateTimerPreset(id, parseInt(e.target.value))}
                      className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500"
                    />
                    <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                      <span>0.5s</span>
                      <span>15s</span>
                    </div>
                  </div>
                ))}
              </div>
              
              <button 
                onClick={() => setShowSettings(false)}
                className="mt-8 w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-bold uppercase tracking-widest rounded-xl transition-all"
              >
                Save & Close
              </button>
            </motion.section>
          </div>
        )}
      </AnimatePresence>

      {/* Footer */}
      <footer className="max-w-7xl mx-auto px-4 py-8 border-t border-slate-800 flex flex-col md:flex-row justify-between items-center gap-4 text-slate-500 text-xs font-mono">
        <p>© 2026 PLC Simulation Systems // Industrial Automation Division</p>
        <div className="flex gap-6">
          <span className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full bg-blue-500" /> Logic Engine: OK</span>
          <span className="flex items-center gap-1.5"><div className="w-2 h-2 rounded-full bg-green-500" /> I/O Bridge: OK</span>
        </div>
      </footer>
    </div>
  );
}

// --- Sub-components ---

function ContactEditor({ element, onUpdate, onRemove, plcState }: { 
  element: LadderElement; 
  onUpdate: (addr: string) => void; 
  onRemove: () => void;
  plcState: PLCState;
}) {
  const getVal = (addr: string) => {
    if (addr.includes('.')) {
      const [id, bit] = addr.split('.');
      const t = plcState.timers[id];
      if (!t) return false;
      if (bit === 'DN') return t.done;
      if (bit === 'TT') return t.tt;
      if (bit === 'EN') return t.enabled;
      return false;
    }
    return plcState.variables[addr] || false;
  };

  const active = element.type === 'NO' ? getVal(element.address) : !getVal(element.address);

  return (
    <div className="flex flex-col items-center gap-1 px-2 border border-transparent hover:border-slate-700 rounded p-1">
      <div className="relative flex items-center justify-center w-10 h-8">
        <div className={`absolute inset-y-0 left-0 w-0.5 ${active ? 'bg-blue-500' : 'bg-slate-700'}`} />
        <div className={`absolute inset-y-0 right-0 w-0.5 ${active ? 'bg-blue-500' : 'bg-slate-700'}`} />
        {element.type === 'NC' && (
          <div className={`absolute w-10 h-0.5 rotate-[45deg] ${active ? 'bg-blue-500' : 'bg-slate-700'}`} />
        )}
      </div>
      <select 
        value={element.address} 
        onChange={(e) => onUpdate(e.target.value)}
        className="text-[8px] bg-slate-950 text-slate-400 border-none p-0 cursor-pointer"
      >
        {AVAILABLE_ADDRESSES.filter(a => !['GREEN_A', 'YELLOW_A', 'RED_A', 'GREEN_B', 'YELLOW_B', 'RED_B'].includes(a)).map(a => (
          <option key={a} value={a}>{a}</option>
        ))}
      </select>
      <button onClick={onRemove} className="text-[8px] text-red-500 opacity-0 group-hover/el:opacity-100">Del</button>
    </div>
  );
}

function OutputEditor({ element, onUpdate, onRemove, plcState }: { 
  element: LadderElement; 
  onUpdate: (addr: string) => void; 
  onRemove: () => void;
  plcState: PLCState;
}) {
  const active = plcState.variables[element.address] || (element.type === 'TON' && plcState.timers[element.address]?.enabled);

  return (
    <div className="flex flex-col items-center gap-1 px-2 border border-transparent hover:border-slate-700 rounded p-1">
      <div className="relative flex items-center justify-center w-12 h-8">
        {element.type === 'TON' ? (
          <div className={`w-full h-full border-2 rounded flex items-center justify-center text-[8px] font-bold ${active ? 'border-blue-500 bg-blue-500/10 text-blue-400' : 'border-slate-700 text-slate-600'}`}>
            TON
          </div>
        ) : (
          <div className={`absolute inset-0 border-2 rounded-full flex items-center justify-center text-[8px] font-bold ${active ? 'border-blue-500 bg-blue-500/10 text-blue-400' : 'border-slate-700 text-slate-600'}`}>
            {element.type === 'SET' ? 'S' : element.type === 'RESET' ? 'R' : element.type === 'INV_COIL' ? '/' : ''}
          </div>
        )}
      </div>
      <select 
        value={element.address} 
        onChange={(e) => onUpdate(e.target.value)}
        className="text-[8px] bg-slate-950 text-slate-400 border-none p-0 cursor-pointer"
      >
        {element.type === 'TON' ? (
          Object.keys(plcState.timers).map(t => <option key={t} value={t}>{t}</option>)
        ) : (
          AVAILABLE_ADDRESSES.filter(a => !a.includes('.')).map(a => (
            <option key={a} value={a}>{a}</option>
          ))
        )}
      </select>
      <button onClick={onRemove} className="text-[8px] text-red-500 opacity-0 group-hover:opacity-100">Del</button>
    </div>
  );
}
