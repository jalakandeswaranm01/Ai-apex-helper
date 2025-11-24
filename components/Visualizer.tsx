import React from 'react';

interface VisualizerProps {
  isActive: boolean;
  color?: string;
}

export const Visualizer: React.FC<VisualizerProps> = ({ isActive, color = 'bg-cyan-400' }) => {
  return (
    <div className="flex items-center justify-center gap-1 h-8 w-24">
      {[...Array(5)].map((_, i) => (
        <div
          key={i}
          className={`w-1.5 rounded-full ${color} bar`}
          style={{
            height: isActive ? '100%' : '3px',
            animationDuration: `${400 + i * 100}ms`,
            animationPlayState: isActive ? 'running' : 'paused',
          }}
        />
      ))}
    </div>
  );
};