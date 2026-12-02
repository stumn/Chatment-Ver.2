import { useRef, useCallback, useState } from 'react';
import type { LoroDoc } from 'loro-crdt';
import type { AuthorInfo } from '../types';
import { moveNode, EMPTY_AUTHOR } from '../loro/schema';

interface DragDropState {
  dragIndex: number | null;
  dropIndex: number | null;
}

export function useDragDrop(
  doc: LoroDoc | null,
  authorInfo: AuthorInfo | null,
  onAfterMove: () => void
) {
  const [dragState, setDragState] = useState<DragDropState>({
    dragIndex: null,
    dropIndex: null,
  });
  const dragIndexRef = useRef<number | null>(null);

  const handleDragStart = useCallback((index: number) => {
    return (e: React.DragEvent) => {
      dragIndexRef.current = index;
      setDragState({ dragIndex: index, dropIndex: null });
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(index));
      // ドラッグ中の見た目は React の className（doc-block--dragging）に任せる。
      // 以前はここで classList を直接書き換えて、浮き上がるアニメーションを付けていたが、
      // 半透明にする指定とぶつかり、元の行が「薄いのに大きく浮く」見た目になっていた。
    };
  }, []);

  const handleDragOver = useCallback((index: number) => {
    return (e: React.DragEvent) => {
      // 行の並び替え以外（ファイルや文字のドラッグなど）には反応しない
      if (dragIndexRef.current === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      // dragover はマウスが動かなくても何度も来るので、値が変わったときだけ更新する（無駄な再描画を防ぐ）
      setDragState(prev => (prev.dropIndex === index ? prev : { ...prev, dropIndex: index }));
    };
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // 行の中の部品（本文・丸印など）へ移っただけのときも dragleave は来る。
    // そのたびに消すと線がちらつくので、行の外へ出たときだけ消す
    const next = e.relatedTarget as Node | null;
    if (next && (e.currentTarget as HTMLElement).contains(next)) return;
    setDragState(prev => (prev.dropIndex === null ? prev : { ...prev, dropIndex: null }));
  }, []);

  const handleDrop = useCallback((toIndex: number) => {
    return (e: React.DragEvent) => {
      e.preventDefault();
      const fromIndex = dragIndexRef.current;
      if (fromIndex === null || fromIndex === toIndex || !doc) return;

      moveNode(doc, fromIndex, toIndex, authorInfo || EMPTY_AUTHOR);
      onAfterMove();

      setDragState({ dragIndex: null, dropIndex: null });
      dragIndexRef.current = null;
    };
  }, [doc, authorInfo, onAfterMove]);

  const handleDragEnd = useCallback(() => {
    setDragState({ dragIndex: null, dropIndex: null });
    dragIndexRef.current = null;
  }, []);

  return {
    dragState,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleDragEnd,
  };
}
