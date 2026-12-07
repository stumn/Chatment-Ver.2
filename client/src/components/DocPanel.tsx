import React, { useMemo, useState, useRef, useCallback, useLayoutEffect, useEffect } from 'react';
import { findDocScroller, startDragAutoScroll } from '../utils/scrollFollow';
import { useFlipReorder } from '../hooks/useFlipReorder';
import type { StreamNodeWithIndex, AuthorInfo } from '../types';
import type { LoroDoc } from 'loro-crdt';
import { DocBlock } from './DocBlock';
import { computeMovePlan } from '../loro/schema';
import { blockDomId } from '../utils/blockDom';
import { useEditingFreeze, buildFrozenView } from '../utils/editingFreeze';

interface DocPanelProps {
  nodes: StreamNodeWithIndex[];
  doc: LoroDoc | null;
  currentAuthorInfo: AuthorInfo;
  defaultEmphasis: number | 'h1';
  dragState: { dragIndex: number | null; dropIndex: number | null };
  onDragStart: (index: number) => (e: React.DragEvent) => void;
  onDragOver: (index: number) => (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (index: number) => (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onAfterEdit: () => void;
  onJumpToNode: (index: number, target: 'doc' | 'chat') => void;
  isCautiousMode?: boolean;
  readOnly?: boolean;
}

export const DocPanel: React.FC<DocPanelProps> = ({
  nodes,
  doc,
  currentAuthorInfo,
  defaultEmphasis,
  dragState,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onAfterEdit,
  onJumpToNode,
  isCautiousMode,
  readOnly = false,
}) => {


  // 空白でないブロック数（件数カウント用）
  const nonEmptyCount = nodes.filter(n => n.node.content.trim().length > 0).length;

  // ドラッグ中：実際に動く場所を moveNode と同じ計算で求め、そこに挿入位置の線を出す。
  // nodes は文書の全行を並び順どおりに持ち、index はその並びの位置と一致している
  const { dragIndex, dropIndex } = dragState;
  const indents = useMemo(() => nodes.map(n => n.node.indent || 0), [nodes]);
  const movePlan = useMemo(
    () => (dragIndex !== null && dropIndex !== null ? computeMovePlan(indents, dragIndex, dropIndex) : null),
    [indents, dragIndex, dropIndex]
  );
  // start の行と一緒に動く行（ぶら下がっている、より深く字下げした行）の最後の位置
  const groupEndOf = useCallback((start: number) => {
    let end = start;
    const base = indents[start] || 0;
    while (end + 1 < indents.length && (indents[end + 1] || 0) > base) end++;
    return end;
  }, [indents]);
  // 一緒に動く行もまとめて薄くする
  const dragGroupEnd = dragIndex === null ? -1 : groupEndOf(dragIndex);

  // ── 一緒に動く行を1つの枠で囲む（6点にマウスを乗せたとき・掴んでいる間） ──
  const [gripHoverIndex, setGripHoverIndex] = useState<number | null>(null);
  const groupStart = dragIndex ?? gripHoverIndex;
  const groupEnd = groupStart === null ? -1 : groupEndOf(groupStart);
  const paperRef = useRef<HTMLDivElement>(null);
  const [groupFrame, setGroupFrame] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  const getBlockEl = useCallback(
    (index: number) => paperRef.current?.querySelector<HTMLElement>(`#${blockDomId('doc', index)}`) ?? null,
    []
  );

  // 行は字下げの分だけ左がずれているので、行ごとに枠を付けるとガタガタになる。
  // 先頭の行（いちばん浅い）の左右と、最後の行の下端から、1つの長方形を計算して重ねる
  useLayoutEffect(() => {
    const paper = paperRef.current;
    if (groupStart === null || !paper) {
      setGroupFrame(null);
      return;
    }
    const first = getBlockEl(groupStart);
    const last = getBlockEl(groupEnd);
    if (!first || !last) {
      setGroupFrame(null);
      return;
    }
    const p = paper.getBoundingClientRect();
    const f = first.getBoundingClientRect();
    const l = last.getBoundingClientRect();
    setGroupFrame({
      top: f.top - p.top,
      left: f.left - p.left,
      width: f.width,
      height: l.bottom - f.top,
    });
  }, [groupStart, groupEnd, nodes, getBlockEl]);

  // 自分が行を書いている間は、その行より上の並びを画面上で止めておく（書いている行がガクッと動かないように）。
  // あとから上に入った行はまだ出さず、上から消えた行は同じ高さの空きとして残す。行を確定したら本当の並びに戻る。
  // 変えるのは表示だけで、行の番号（index）は文書の並びのままなので、保存や並び替えはそのまま動く。
  const freeze = useEditingFreeze();
  // 消えた行の高さ（空きの高さ）。消えたことに気づいた描画のとき、まだ画面に残っている要素から測る
  const gapHeightsRef = useRef<Map<string, number>>(new Map());
  const gapHeightsFor = useRef<typeof freeze>(null);
  const viewItems = useMemo(() => {
    const view = buildFrozenView(nodes, n => n.id, readOnly ? null : freeze);
    if (gapHeightsFor.current !== freeze) {
      gapHeightsFor.current = freeze;
      gapHeightsRef.current = new Map();
    }
    const heights = gapHeightsRef.current;
    for (const item of view) {
      if (item.kind !== 'gap' || heights.has(item.id)) continue;
      // 描画の途中なので、画面にはまだ消える前の行が残っている。次の行までの距離を高さにする（行間も含む）
      const el = paperRef.current?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(item.id)}"]`);
      let h = 0;
      if (el) {
        let next = el.nextElementSibling as HTMLElement | null;
        while (next && !next.dataset.blockId && !next.dataset.gapId) next = next.nextElementSibling as HTMLElement | null;
        h = next ? next.offsetTop - el.offsetTop : el.offsetHeight;
      }
      heights.set(item.id, Math.max(0, h));
    }
    return view;
  }, [nodes, freeze, readOnly]);
  // 画面に出す行（上から順）
  const renderNodes = useMemo(
    () => viewItems.flatMap(item => (item.kind === 'node' ? [item.node] : [])),
    [viewItems]
  );

  // 並び替えで順番が変わったら、各行を元の位置から新しい位置へすべらせる（ちらつき防止＋動きを目で追える）
  const orderedIds = useMemo(() => renderNodes.map(n => n.id), [renderNodes]);
  useFlipReorder(paperRef, orderedIds);

  // ドラッグ中だけ、画面の上下の端に近いほど速く自動スクロールする
  // （ブラウザ標準の自動スクロールは遅く、速さも変えられないため）
  useEffect(() => {
    if (dragIndex === null) return;
    const scroller = findDocScroller(paperRef.current);
    if (!scroller) return;
    return startDragAutoScroll(scroller);
  }, [dragIndex]);

  const handleGripHover = useCallback((index: number | null) => setGripHoverIndex(index), []);
  const handleBlockDragEnd = useCallback(() => {
    setGripHoverIndex(null);
    onDragEnd();
  }, [onDragEnd]);

  // ── 落とし先は、行のどこに落としてもよいよう、文書全体でマウスの高さから決める ──
  // （字下げで空いている左側や、行と行のすき間に落としても、その高さの行に入る）
  const findIndexAtY = useCallback((y: number): number | null => {
    let lastIndex: number | null = null;
    for (const n of renderNodes) { // 画面の上から順に調べる
      const el = getBlockEl(n.index);
      if (!el) continue;
      lastIndex = n.index;
      if (y < el.getBoundingClientRect().bottom) return n.index;
    }
    return lastIndex; // いちばん下より下なら最後の行
  }, [renderNodes, getBlockEl]);

  const handleAreaDragOver = useCallback((e: React.DragEvent) => {
    if (dragIndex === null) return; // 行の並び替え以外のドラッグは扱わない
    const index = findIndexAtY(e.clientY);
    if (index !== null) onDragOver(index)(e);
  }, [dragIndex, findIndexAtY, onDragOver]);

  const handleAreaDrop = useCallback((e: React.DragEvent) => {
    if (dragIndex === null) return;
    const index = findIndexAtY(e.clientY);
    if (index !== null) onDrop(index)(e);
  }, [dragIndex, findIndexAtY, onDrop]);

  if (nodes.length === 0) {
    return (
      <div className="doc-panel" id="doc-panel" style={{ position: 'relative' }}>
        <div className="doc-panel__content">
          <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
            <div className="doc-paper">
              <p style={{
                color: 'var(--text-muted)',
                fontSize: 'var(--font-size-sm)',
                marginBottom: '16px',
                padding: '0 4px',
                textAlign: 'center',
                lineHeight: '1.7',
              }}>
                {readOnly
                  ? 'ドキュメントは閲覧専用です。'
                  : <>チャットからでも、ここドキュメントからでも、書き込めます。<br />
                    ドキュメントから書き込む場合は、前の行の最後でEnter（改行）すると、次の行が作れます。</>}
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="doc-panel" style={{ position: 'relative' }}>
      <div
        className="doc-panel__content"
        onDragOver={readOnly ? undefined : handleAreaDragOver}
        onDragLeave={readOnly ? undefined : onDragLeave}
        onDrop={readOnly ? undefined : handleAreaDrop}
      >
        <div className="doc-paper" ref={paperRef} style={{ position: 'relative' }}>
          {groupFrame && (
            <div
              className={`doc-group-frame${dragIndex !== null ? ' is-dragging' : ''}`}
              style={groupFrame}
              aria-hidden="true"
            />
          )}
          {nonEmptyCount < 5 && (
            <p style={{
              color: 'var(--text-muted)',
              fontSize: 'var(--font-size-sm)',
              marginBottom: '16px',
              padding: '0 4px',
              textAlign: 'center',
              lineHeight: '1.7',
            }}>
              {readOnly
                ? 'ドキュメントは閲覧専用です。'
                : <>チャットからでも、ここドキュメントからでも、書き込めます。<br />
                  ドキュメントから書き込む場合は、前の行の最後でEnter（改行）すると、次の行が作れます。</>}
            </p>
          )}
          {viewItems.map((item) => {
            if (item.kind === 'gap') {
              // 上から消えた行の跡。行を確定するまで同じ高さの空きを残し、書いている行が上がらないようにする
              return (
                <div
                  key={`gap-${item.id}`}
                  data-gap-id={item.id}
                  aria-hidden="true"
                  style={{ height: gapHeightsRef.current.get(item.id) ?? 0 }}
                />
              );
            }
            const nodeWithIndex = item.node;
            return (
            <React.Fragment key={nodeWithIndex.id}>
              <DocBlock
                nodeWithIndex={nodeWithIndex}
                doc={doc}
                currentAuthorInfo={currentAuthorInfo}
                defaultEmphasis={defaultEmphasis}
                isFirstInDoc={nodeWithIndex === renderNodes[0]}
                isLastInDoc={nodeWithIndex === renderNodes[renderNodes.length - 1]}
                dropIndicator={movePlan && movePlan.indicatorIndex === nodeWithIndex.index ? movePlan.indicatorSide : null}
                isDragging={dragIndex !== null && nodeWithIndex.index >= dragIndex && nodeWithIndex.index <= dragGroupEnd}
                onDragStart={onDragStart(nodeWithIndex.index)}
                onDragEnd={handleBlockDragEnd}
                onGripHover={handleGripHover}
                onAfterEdit={onAfterEdit}
                onJumpToNode={onJumpToNode}
                isCautiousMode={isCautiousMode}
                readOnly={readOnly}
              />
            </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};
