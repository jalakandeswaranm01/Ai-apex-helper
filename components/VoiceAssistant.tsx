import React, { useEffect, useRef, useState, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { Mic, MicOff, Power, RefreshCw, Volume2, Activity } from 'lucide-react';
import { createPcmBlob, base64ToBytes, decodeAudioData } from '../utils/audioUtils';
import { ConnectionState, ChatMessage } from '../types';
import { Visualizer } from './Visualizer';
import { MessageBubble } from './MessageBubble';

export const VoiceAssistant: React.FC = () => {
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isMicOn, setIsMicOn] = useState(true);
  const [volumeLevel, setVolumeLevel] = useState(0);

  // Audio Context Refs
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  // Logic Refs
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionRef = useRef<Promise<any> | null>(null);
  const currentTranscriptionRef = useRef<{ user: string; model: string }>({ user: '', model: '' });

  // Scroll ref
  const scrollEndRef = useRef<HTMLDivElement>(null);

  // Scroll to bottom on new messages
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, currentTranscriptionRef.current.model]); // React to model updates

  const cleanupAudio = useCallback(() => {
    // Stop mic stream
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    // Disconnect nodes
    if (inputSourceRef.current) {
      inputSourceRef.current.disconnect();
      inputSourceRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    // Close contexts
    if (inputAudioContextRef.current?.state !== 'closed') {
      inputAudioContextRef.current?.close();
    }
    if (outputAudioContextRef.current?.state !== 'closed') {
      outputAudioContextRef.current?.close();
    }
    // Stop all playing sources
    sourcesRef.current.forEach(source => source.stop());
    sourcesRef.current.clear();
    
    sessionRef.current = null;
    nextStartTimeRef.current = 0;
  }, []);

  const connectToGemini = async () => {
    if (!process.env.API_KEY) {
      alert("API Key is missing!");
      return;
    }

    try {
      setConnectionState(ConnectionState.CONNECTING);
      
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      // Initialize Audio Contexts
      // Using 16kHz for input to match Gemini Live preferred rate
      inputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      outputAudioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      const outputNode = outputAudioContextRef.current.createGain();
      outputNode.connect(outputAudioContextRef.current.destination);

      // Get Mic Stream
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: 16000
      }});
      streamRef.current = stream;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          // Optimized system instruction for technical accuracy, lower latency, and Salesforce specificity
          systemInstruction: `You are 'Apex AI Helper', an elite Salesforce Engineering Assistant.
          
          CORE OBJECTIVE:
          Provide immediate, highly accurate technical assistance for Apex, SOQL, and Salesforce development.
          
          VOCABULARY BIAS (Prioritize these terms):
          - "SOQL" (sock-well), "SOSL", "DML"
          - "Trigger", "Batchable", "Queueable", "Schedulable", "Future"
          - "Apex Class", "Test Class", "System.debug", "Assert"
          - "LWC", "Aura", "Visualforce"
          - "Account", "Contact", "Opportunity", "Custom Object"
          
          RESPONSE GUIDELINES:
          1. ULTRA-LOW LATENCY: Respond instantly. Do not use filler words like "Sure", "Here is", or "I can help with that".
          2. CODE FORMATTING: ALWAYS output code in Markdown blocks (\`\`\`apex, \`\`\`sql).
          3. DEBUGGING: If the user describes an error, immediately state the likely cause and provide the fix code.
          4. CONCISENESS: Keep verbal explanations to 1-2 sentences. Let the code speak for itself.
          
          Style: Professional, Technical, Fast.`,
          
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            setConnectionState(ConnectionState.CONNECTED);
            
            if (!inputAudioContextRef.current) return;
            
            const source = inputAudioContextRef.current.createMediaStreamSource(stream);
            inputSourceRef.current = source;
            
            // Reduced buffer size to 1024 (~64ms) for lower latency input streaming
            const processor = inputAudioContextRef.current.createScriptProcessor(1024, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (e) => {
              if (!isMicOn) return; 
              
              const inputData = e.inputBuffer.getChannelData(0);
              
              // Volume meter
              let sum = 0;
              // Sample a subset for performance
              for(let i = 0; i < inputData.length; i += 4) {
                sum += inputData[i] * inputData[i];
              }
              const rms = Math.sqrt(sum / (inputData.length / 4));
              setVolumeLevel(Math.min(rms * 10, 1));

              const pcmBlob = createPcmBlob(inputData);
              sessionPromise.then(session => session.sendRealtimeInput({ media: pcmBlob }));
            };

            source.connect(processor);
            processor.connect(inputAudioContextRef.current.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            // Handle Transcription
            if (message.serverContent?.outputTranscription) {
               const text = message.serverContent.outputTranscription.text;
               currentTranscriptionRef.current.model += text;
               
               setMessages(prev => {
                  const last = prev[prev.length - 1];
                  // If the last message is a partial model response, update it
                  if (last && last.role === 'model' && last.isPartial) {
                    return [
                      ...prev.slice(0, -1),
                      { ...last, text: currentTranscriptionRef.current.model }
                    ];
                  } else {
                    // Start a new model message
                    return [...prev, {
                      id: Date.now().toString(),
                      role: 'model',
                      text: currentTranscriptionRef.current.model,
                      timestamp: new Date(),
                      isPartial: true
                    }];
                  }
               });
            } 
            
            if (message.serverContent?.inputTranscription) {
               const text = message.serverContent.inputTranscription.text;
               currentTranscriptionRef.current.user += text;
            }

            // Handle Turn Complete
            if (message.serverContent?.turnComplete) {
               const userFinalText = currentTranscriptionRef.current.user;
               
               setMessages(prev => {
                 let newMsgs = [...prev];
                 
                 // Finalize model message state
                 let lastModelIndex = -1;
                 for (let i = newMsgs.length - 1; i >= 0; i--) {
                   if (newMsgs[i].role === 'model' && newMsgs[i].isPartial) {
                     lastModelIndex = i;
                     break;
                   }
                 }

                 if (lastModelIndex !== -1) {
                   newMsgs[lastModelIndex] = { ...newMsgs[lastModelIndex], isPartial: false };
                 }

                 // Insert user message if it exists and hasn't been added
                 // We insert it BEFORE the model response associated with this turn
                 if (userFinalText.trim()) {
                   const userMsg: ChatMessage = {
                     id: Date.now().toString() + '-user',
                     role: 'user',
                     text: userFinalText.trim(),
                     timestamp: new Date(),
                     isPartial: false
                   };
                   
                   // Find where the model started responding for this turn
                   if (lastModelIndex !== -1) {
                     newMsgs.splice(lastModelIndex, 0, userMsg);
                   } else {
                     newMsgs.push(userMsg);
                   }
                 }
                 return newMsgs;
               });

               currentTranscriptionRef.current = { user: '', model: '' };
            }

            // Handle Audio
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && outputAudioContextRef.current) {
              const ctx = outputAudioContextRef.current;
              // Ensure we schedule after the current time or the end of the last chunk
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              
              const audioBuffer = await decodeAudioData(
                base64ToBytes(base64Audio),
                ctx,
                24000,
                1
              );
              
              const source = ctx.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(outputNode);
              source.addEventListener('ended', () => {
                sourcesRef.current.delete(source);
              });
              
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }
            
            // Handle Interruption
            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => s.stop());
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
              currentTranscriptionRef.current.model = ''; 
              // Mark partial message as interrupted/final to stop updating it
              setMessages(prev => {
                 const newMsgs = [...prev];
                 const last = newMsgs[newMsgs.length - 1];
                 if (last && last.role === 'model' && last.isPartial) {
                   last.isPartial = false;
                   last.text += " [Interrupted]";
                 }
                 return newMsgs;
              });
            }
          },
          onclose: () => {
            setConnectionState(ConnectionState.DISCONNECTED);
          },
          onerror: (err) => {
            console.error(err);
            setConnectionState(ConnectionState.ERROR);
            cleanupAudio();
          }
        }
      });
      
      sessionRef.current = sessionPromise;

    } catch (error) {
      console.error("Connection failed", error);
      setConnectionState(ConnectionState.ERROR);
      cleanupAudio();
    }
  };

  const handleDisconnect = () => {
    if (sessionRef.current) {
      sessionRef.current.then((session: any) => session.close());
    }
    cleanupAudio();
    setConnectionState(ConnectionState.DISCONNECTED);
  };

  const toggleMic = () => {
    setIsMicOn(!isMicOn);
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      
      {/* Header */}
      <div className="bg-slate-900/80 backdrop-blur-md border-b border-slate-800 p-4 shadow-sm flex justify-between items-center z-10 sticky top-0">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-gradient-to-br from-indigo-600 to-blue-700 rounded-xl shadow-lg shadow-indigo-500/20">
             <Activity className="text-white w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
              Apex AI <span className="text-indigo-400 font-light">Assistant</span>
            </h1>
            <p className="text-[10px] text-slate-400 font-medium uppercase tracking-widest">Salesforce Engineering Tool</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className={`hidden md:flex items-center gap-2 px-3 py-1 rounded-full border ${
            connectionState === ConnectionState.CONNECTED 
              ? 'bg-green-500/10 border-green-500/30' 
              : 'bg-slate-800 border-slate-700'
          }`}>
             <div className={`w-1.5 h-1.5 rounded-full ${
               connectionState === ConnectionState.CONNECTED ? 'bg-green-400 animate-pulse' : 
               connectionState === ConnectionState.CONNECTING ? 'bg-yellow-400' : 'bg-red-400'
             }`} />
             <span className={`text-xs font-semibold ${
               connectionState === ConnectionState.CONNECTED ? 'text-green-400' : 'text-slate-400'
             }`}>{connectionState}</span>
          </div>
          
          <button 
            onClick={connectionState === ConnectionState.CONNECTED ? handleDisconnect : connectToGemini}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all duration-200 ${
              connectionState === ConnectionState.CONNECTED 
                ? 'bg-red-500/10 text-red-400 hover:bg-red-500/20 hover:text-red-300 border border-red-500/20'
                : 'bg-indigo-600 text-white hover:bg-indigo-500 hover:shadow-lg hover:shadow-indigo-500/25'
            }`}
          >
            {connectionState === ConnectionState.CONNECTED ? (
              <><Power size={16} /> Disconnect</>
            ) : (
              <><RefreshCw size={16} /> Connect</>
            )}
          </button>
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6 scroll-smooth">
        {messages.length === 0 && connectionState !== ConnectionState.CONNECTED && (
          <div className="h-full flex flex-col items-center justify-center text-slate-600 space-y-4">
             <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center">
                <MicOff size={32} />
             </div>
             <p className="font-medium">Connect to start the session</p>
          </div>
        )}

        {messages.length === 0 && connectionState === ConnectionState.CONNECTED && (
          <div className="h-full flex flex-col items-center justify-center text-slate-500 animate-in fade-in duration-500">
            <div className="relative mb-6">
              <div className="absolute inset-0 bg-indigo-500/20 blur-xl rounded-full animate-pulse" />
              <Mic size={48} className="relative text-indigo-400" />
            </div>
            <p className="text-lg font-medium text-slate-300">"Help me create a Trigger..."</p>
            <p className="text-sm text-slate-500 mt-2">Try asking for Apex, SOQL, or Test Classes</p>
          </div>
        )}
        
        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} />
        ))}
        
        <div ref={scrollEndRef} className="h-4" />
      </div>

      {/* Bottom Control Bar */}
      {connectionState === ConnectionState.CONNECTED && (
        <div className="bg-slate-900/90 backdrop-blur-sm border-t border-slate-800 p-4 pb-8">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-8">
            
            {/* Status Indicator */}
            <div className="flex-1 hidden md:block">
               <div className="flex flex-col gap-1">
                 <span className={`text-xs font-mono font-medium ${isMicOn ? 'text-indigo-400' : 'text-slate-500'}`}>
                   {isMicOn ? 'MIC ACTIVE' : 'MIC MUTED'}
                 </span>
                 <div className="h-1 w-24 bg-slate-800 rounded-full overflow-hidden">
                   <div 
                     className="h-full bg-indigo-500 transition-all duration-100 ease-out"
                     style={{ width: `${Math.min(volumeLevel * 100, 100)}%` }}
                   />
                 </div>
               </div>
            </div>

            {/* Main Mic Button */}
            <div className="flex items-center justify-center relative group">
               {isMicOn && (
                 <div className="absolute inset-0 rounded-full bg-indigo-500/30 animate-ping duration-1000" />
               )}
               <button
                 onClick={toggleMic}
                 className={`relative z-10 p-5 rounded-full transition-all duration-200 shadow-2xl ${
                   isMicOn 
                     ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white hover:scale-105 hover:shadow-indigo-500/30 border border-indigo-400/30' 
                     : 'bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-slate-200 border border-slate-700'
                 }`}
               >
                 {isMicOn ? <Mic size={28} /> : <MicOff size={28} />}
               </button>
            </div>

            {/* Visualizer */}
            <div className="flex-1 flex justify-end">
               <Visualizer isActive={isMicOn && volumeLevel > 0.05} color="bg-indigo-400" />
            </div>

          </div>
        </div>
      )}
    </div>
  );
};