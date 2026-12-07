import React from 'react';
import { Telomere } from './Telomere';
import type { RatioEntry } from '../types';

interface SplitViewProps {
  ratio: number;
  onHandleMouseDown: (e: React.MouseEvent) => void;
  onHandleDoubleClick: () => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  docPanel: React.ReactNode;
  chatPanel: React.ReactNode;
  ratios?: RatioEntry[];
  onSelectRatio: (ratio: number) => void;
  isDragging?: boolean;
}

export const SplitView: React.FC<SplitViewProps> = ({
  ratio,
  onHandleMouseDown,
  onHandleDoubleClick,
  containerRef,
  docPanel,
  chatPanel,
  ratios,
  onSelectRatio,
  isDragging,
}) => {
  // 仕切り（.split-handle）は高さ12px。上下の欄から半分ずつ（6px）引くと、合計がちょうど100%になる
  const docHeight = `calc(max(0px, ${ratio * 100}% - 6px))`;
  const chatHeight = `calc(max(0px, ${(1 - ratio) * 100}% - 6px))`;

  return (
    <div className="split-view" ref={containerRef as React.RefObject<HTMLDivElement>} id="split-view">
      <div className="split-panel split-panel--doc" style={{ height: docHeight }}>
        {docPanel}
      </div>
      <div
        className={`split-handle ${isDragging ? 'is-dragging' : ''}`}
        onMouseDown={onHandleMouseDown}
        onDoubleClick={onHandleDoubleClick}
        id="split-handle"
      >
        <div className="split-handle__grip" />
      </div>
      <div className="split-panel split-panel--chat" style={{ height: chatHeight }}>
        {chatPanel}
      </div>
      <Telomere
        ratios={ratios}
        myRatio={ratio}
        onSelectRatio={onSelectRatio}
        isDragging={isDragging}
      />
    </div>
  );
};
