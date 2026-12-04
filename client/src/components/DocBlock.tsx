import React, { useState } from 'react';
import type { StreamNodeWithIndex, EmphasisLevel, AuthorInfo } from '../types';
import type { LoroDoc } from 'loro-crdt';
import { useBlockEditor } from '../hooks/useBlockEditor';
import { BlockTimelineCircle } from './BlockTimelineCircle';
import { BlockTimelineH1Button } from './BlockTimelineH1Button';
import { BlockActionToolbar, GripDotsIcon } from './BlockActionToolbar';
import { useThemeCustomization } from '../contexts/ThemeCustomizationContext';
import {
  calculateReactionStats,
  calculateLevel,
  calculateStep,
  getDocBgIntensity,
} from '../utils/reactionUtils';
import { useRoom } from '../contexts/RoomContext';
import { blockDomId } from '../utils/blockDom';

interface DocBlockProps {
  nodeWithIndex: StreamNodeWithIndex;
  doc: LoroDoc | null;
  currentAuthorInfo: AuthorInfo;
  defaultEmphasis: number | 'h1';
  isFirstInDoc?: boolean;
  isLastInDoc?: boolean;
  /** ドラッグ中、この行の上（before）か下（after）に挿入位置の線を出す */
  dropIndicator: 'before' | 'after' | null;
  isDragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  /** 6点にマウスが乗った（index）／離れた（null）ことを文書全体に伝える。一緒に動く行を枠で囲むのに使う */
  onGripHover: (index: number | null) => void;
  onAfterEdit: () => void;
  onJumpToNode: (index: number, target: 'doc' | 'chat', source?: string) => void;
  isCautiousMode?: boolean;
  readOnly?: boolean;
}

export const DocBlockComponent: React.FC<DocBlockProps> = ({
  nodeWithIndex,
  doc,
  currentAuthorInfo,
  defaultEmphasis,
  isFirstInDoc,
  isLastInDoc,
  dropIndicator,
  isDragging,
  onDragStart,
  onDragEnd,
  onGripHover,
  onAfterEdit,
  onJumpToNode,
  isCautiousMode,
  readOnly = false,
}) => {
  // 現れるときのアニメーションは、この行が新しく作られたときだけ付ける。
  // ブラウザは、並び替えで部品が付け直されるとアニメーションを最初からやり直すため、
  // 付けたままだと、並び替えのたびに行が一瞬消えて現れ直し、ちらついて見えていた
  const [isEntering, setIsEntering] = useState(true);
  // 念のため：アニメーションの終わり（animationend）が届かなくても、少し後に必ず外す
  React.useEffect(() => {
    const t = setTimeout(() => setIsEntering(false), 500);
    return () => clearTimeout(t);
  }, []);

  // マウスが行の右半分にあるときだけ、右のホバーメニューを出す
  const [isPointerOnRight, setIsPointerOnRight] = useState(false);
  // 左の6点をクリックして開くメニュー
  const [isGripMenuOpen, setIsGripMenuOpen] = useState(false);
  const gripAreaRef = React.useRef<HTMLDivElement>(null);

  // メニューの外をクリックするか Esc を押したら閉じる
  React.useEffect(() => {
    if (!isGripMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (gripAreaRef.current && !gripAreaRef.current.contains(e.target as Node)) {
        setIsGripMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsGripMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isGripMenuOpen]);
  const { node, index, loroText, loroMap } = nodeWithIndex;
  const blockIndent = node.indent || 0;
  const blockHeading = node.heading ?? (/^[#＃]/.test(node.content) ? 'h1' : null);
  const isChat = node.type === 'chat';

  // このブロックの著者情報
  const blockAuthor: AuthorInfo = node.author;
  const blockSubAuthors = node.subAuthors || [];

  // エディタロジックとイベントをフックへ移管
  const {
    contentRef,
    isDraggable,
    setIsDraggable,
    isFocused,
    setIsFocused,
    handleFocus,
    handleBlur,
    handleInput,
    handleKeyDown,
    adjustIndent,
    setBlockStyle,
  } = useBlockEditor({
    doc,
    index,
    node,
    loroText,
    loroMap,
    currentAuthorInfo,
    defaultEmphasis,
    isFirstInDoc,
    isLastInDoc,
    isCautiousMode,
    onAfterEdit,
  });

  // 6点（左横・右のホバーメニュー）にマウスが乗った／離れたとき：
  // 行を掴める状態にし、一緒に動く行を枠で囲むよう文書全体に知らせる
  const setGripActive = (active: boolean) => {
    setIsDraggable(active);
    onGripHover(active ? index : null);
  };

  const getIndentMargin = (indent: number) => {
    if (indent === 1) return 32;
    if (indent >= 2) return 60;
    return 0;
  };

  const { R } = useRoom();

  // Read emphasis level from Map for doc blocks (block level styling)
  const blockEmphasis = blockHeading === 'h1' ? 0 : (loroMap?.get('emphasis') as EmphasisLevel || 0);

  // 共通ユーティリティから集計
  const stats = calculateReactionStats(node);
  const totalReactions = stats.attention;
  const emojiReactionCount = stats.emojiTotal;
  const hasEmojiReactions = emojiReactionCount > 0;
  const voteScore = stats.voteScore;

  const level = calculateLevel(voteScore, R);
  const step = calculateStep(level);

  const { themeSettings } = useThemeCustomization();
  const showEmojiIndicator = hasEmojiReactions && themeSettings.reactionIcon === 'smile';

  let dynamicStyle: React.CSSProperties = {
    marginLeft: `${getIndentMargin(blockIndent)}px`,
    width: `calc(100% - ${getIndentMargin(blockIndent)}px)`,
    transition: 'background 0.3s ease, margin-left 0.2s ease, width 0.2s ease',
  };

  if (voteScore !== 0) {
    const isPositive = voteScore > 0;
    // 背景色の濃さ: 強度 = 0.12 + (現行上限 - 0.12) * level。soft設定時は従来係数
    const effectiveIntensity = getDocBgIntensity(level, themeSettings.bgIntensity === 'soft');

    const hsl = isPositive ? '130, 60%, 45%' : '0, 70%, 55%';

    // ベースの背景（通常ベタ塗り vs グラデーション）
    // 「緑と赤の背景色について、右端から左にかけて薄くなっていき、中央で消えるようなグラデーションにする」
    const baseBackground = themeSettings.bgStyle === 'gradient'
      ? `linear-gradient(to left, hsla(${hsl}, ${effectiveIntensity}) 0%, hsla(${hsl}, ${effectiveIntensity * 0.35}) 35%, transparent 50%, transparent 100%)`
      : `hsla(${hsl}, ${effectiveIntensity})`;

    // インデントが最も深い部分（indent >= 2, margin = 60px）の投稿の半分と同じ幅
    // 最深ブロック幅 = (100% - 60px)。その半分 = 50% - 30px (親幅基準)。
    // 現在のブロック幅 = 100% - indentMargin。
    // したがって、現在のブロックに対する幅は calc(50% + (indentMargin / 2 - 30)px)
    const indentMargin = getIndentMargin(blockIndent);
    const maxIndentMargin = 60;
    const offsetPx = indentMargin / 2 - maxIndentMargin / 2;
    const stripeWidth = offsetPx === 0
      ? '50%'
      : `calc(50% ${offsetPx > 0 ? '+' : '-'} ${Math.abs(offsetPx)}px)`;

    // ストライプ（緑：右上がり＝135deg、赤：右下がり＝45deg、どの行でも最深インデントの半分幅）
    if (themeSettings.stripes === 'stripe') {
      const angle = isPositive ? '135deg' : '45deg';
      // 文字が重なっても邪魔にならないよう大幅に薄く調整
      const stripeAlpha = Math.min(0.09, effectiveIntensity * 0.08 + 0.03);
      const stripeColor = isPositive
        ? `hsla(130, 60%, 40%, ${stripeAlpha})`
        : `hsla(0, 70%, 50%, ${stripeAlpha})`;

      // 絵文字記号がある場合はその部分（右端44px）にストライプがかからないようにする
      const rightOffset = showEmojiIndicator ? 44 : 0;
      const finalStripeWidth = rightOffset > 0 ? `calc(${stripeWidth} - ${rightOffset}px)` : stripeWidth;
      const finalStripePos = rightOffset > 0 ? `right ${rightOffset}px center` : 'right center';

      dynamicStyle = {
        ...dynamicStyle,
        background: `repeating-linear-gradient(${angle}, ${stripeColor} 0px, ${stripeColor} 2px, transparent 2px, transparent 8px) ${finalStripePos} / ${finalStripeWidth} 100% no-repeat, ${baseBackground}`,
      };
    } else {
      dynamicStyle = {
        ...dynamicStyle,
        background: baseBackground,
      };
    }
  }
  const showDragHandle = true;
  const isContentEmpty = node.content === '';
  const showIndentMark = (blockIndent > 0) && (!isContentEmpty || isFocused);
  const isIndentPending = isFocused;

  const blockClass = [
    'doc-block',
    `doc-block--indent-${blockIndent}`,
    isChat ? 'doc-block--chat' : 'doc-block--doc',
    blockHeading === 'h1' ? 'doc-block--h1' : '',
    `doc-emphasis-${blockEmphasis}`,
    dropIndicator ? `doc-block--drop-${dropIndicator}` : '',
    isDragging ? 'doc-block--dragging' : '',
    isContentEmpty ? 'doc-block--empty' : '',
    isEntering ? 'doc-block--entering' : '',
  ].filter(Boolean).join(' ');

  // マウスが動くたびに左右どちらにいるかを調べる（変わったときだけ state を更新するので再描画は少ない）
  const handleBlockMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const onRight = event.clientX >= left + width / 2;
    if (onRight !== isPointerOnRight) setIsPointerOnRight(onRight);
  };

  // Render content safely via HTML for contentEditable support without React child fights
  const renderContentAsHTML = (): string => {
    let text = node.content || '';
    if (!isFocused && blockHeading === 'h1') {
      text = text.replace(/^[#＃]\s*/, '');
    }
    const urlRegex = /(https?:\/\/[^\s\u3000-\u9fff\uff00-\uffef<>"]+)/g;
    return text.replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
      .replace(urlRegex, (url) =>
        `<a href="${url}" target="_blank" rel="noopener noreferrer" class="doc-inline-link" onclick="event.stopPropagation()">${url}</a>`
      );
  };

  // 入力中の行は、まだ保存していない入力がある間、ほかの人の変更で画面を描き直さない。
  // （描き直すと、保存前の入力が画面から消えてしまう。ほかの人の変更は、
  //   入力欄から離れたときに自分の変更と合わせて保存され、その結果が表示される）
  // lastRenderedTextRef: この部品が最後に画面に描いた文。画面の文がこれと違えば「保存前の入力がある」。
  const lastRenderedTextRef = React.useRef<string | null>(null);
  const displayedHtmlRef = React.useRef<string | null>(null);
  const hasUnsavedTyping = (): boolean => {
    const el = contentRef.current;
    return !!el && isFocused && lastRenderedTextRef.current !== null && el.textContent !== lastRenderedTextRef.current;
  };
  if (displayedHtmlRef.current === null || !hasUnsavedTyping()) {
    displayedHtmlRef.current = renderContentAsHTML();
  }

  React.useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (hasUnsavedTyping()) return;
    const html = renderContentAsHTML();
    if (el.innerHTML !== html) {
      el.innerHTML = html;
    }
    lastRenderedTextRef.current = el.textContent;
  }, [isFocused, blockHeading, node.content]);

  return (
    <div
      className={blockClass}
      data-lv={step}
      style={dynamicStyle}
      draggable={!readOnly && isDraggable}
      onDragStart={readOnly ? undefined : onDragStart}
      // 落とし先の判定は DocPanel が文書全体でまとめて行う（行のどこに落としてもよいように）
      onDragEnd={readOnly ? undefined : () => {
        // ドラッグ中はマウスのイベントが来ないため、6点から離れたこと（mouseleave）が伝わらず、
        // 掴める状態のまま残ることがある。残ると、本文を選ぼうとしただけで並び替えが始まるので、ここで必ず戻す
        setGripActive(false);
        onDragEnd();
      }}
      onMouseMove={readOnly ? undefined : handleBlockMouseMove}
      onMouseLeave={readOnly ? undefined : () => setIsPointerOnRight(false)}
      id={blockDomId('doc', index)}
      // 並び替えのとき、行を見分けて元の位置からすべらせるのに使う（DocPanel の useFlipReorder）
      data-block-id={nodeWithIndex.id}
      onAnimationEnd={isEntering ? (e) => {
        if (e.target === e.currentTarget) setIsEntering(false);
      } : undefined}
    >
      {/* 左横の6点：掴めば並び替え、クリックすればメニュー（並び替え以外） */}
      {!readOnly && (
        <div className="doc-block__grip-area" ref={gripAreaRef}>
          {/* <button> だと一部のブラウザ（Firefox など）でドラッグを始められないため div にしている */}
          <div
            role="button"
            tabIndex={0}
            className={`doc-block__grip${isGripMenuOpen ? ' is-open' : ''}`}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setIsGripMenuOpen(prev => !prev);
              }
            }}
            title="ドラッグで並び替え／クリックでメニュー"
            aria-label="ドラッグで並び替え、クリックでメニュー"
            aria-haspopup="menu"
            aria-expanded={isGripMenuOpen}
            // 掴める状態にするのは、6点にマウスが乗っている間だけ（本文の文字選択を邪魔しないため）
            // ※ onMouseDown で preventDefault してはいけない。ブラウザは押した瞬間の動作を止められると、
            //   ドラッグも始めなくなる（以前これで6点が掴めなかった）
            onMouseEnter={() => setGripActive(true)}
            onMouseLeave={() => setGripActive(false)}
            // ドラッグしたときはブラウザが click を出さないので、ここに来るのは「クリック」だけ
            onClick={(e) => {
              e.stopPropagation();
              setIsGripMenuOpen(prev => !prev);
            }}
          >
            <GripDotsIcon />
          </div>
          {isGripMenuOpen && (
            <BlockActionToolbar
              showDragHandle={false}
              blockIndent={blockIndent}
              blockHeading={blockHeading}
              blockEmphasis={blockEmphasis}
              setIsDraggable={setIsDraggable}
              adjustIndent={adjustIndent}
              setBlockStyle={setBlockStyle}
              variant="popup"
            />
          )}
        </div>
      )}
      {blockHeading === 'h1' ? (
        <BlockTimelineH1Button
          index={index}
          isFocused={isFocused}
          blockAuthor={blockAuthor}
          blockSubAuthors={blockSubAuthors}
          timestamp={node.timestamp}
          totalReactions={totalReactions}
          onJumpToNode={onJumpToNode}
        />
      ) : (
        <BlockTimelineCircle
          index={index}
          blockIndent={blockIndent}
          isChat={isChat}
          isIndentPending={isIndentPending}
          showIndentMark={showIndentMark}
          isContentEmpty={isContentEmpty}
          isFocused={isFocused}
          blockAuthor={blockAuthor}
          blockSubAuthors={blockSubAuthors}
          timestamp={node.timestamp}
          totalReactions={totalReactions}
          onJumpToNode={onJumpToNode}
        />
      )}
      <div className="doc-block__body">
        <div
          key={node.blockId}
          ref={contentRef}
          className="doc-block__content"
          contentEditable={!readOnly}
          suppressContentEditableWarning
          onFocus={readOnly ? undefined : handleFocus}
          onBlur={readOnly ? undefined : handleBlur}
          onInput={readOnly ? undefined : handleInput}
          onKeyDown={readOnly ? undefined : handleKeyDown}
          dangerouslySetInnerHTML={{ __html: displayedHtmlRef.current ?? '' }}
          style={{ cursor: readOnly ? 'default' : 'text', userSelect: 'text' }}
        />
      </div>
      {showEmojiIndicator && (
        <button
          type="button"
          className="doc-block__reaction-jump"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onJumpToNode(index, 'chat', 'doc-reaction');
          }}
          title={`絵文字リアクションへジャンプ (${emojiReactionCount}件)`}
          aria-label={`絵文字リアクションへジャンプ (${emojiReactionCount}件)`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="doc-block__reaction-jump-icon">
            <circle cx="12" cy="12" r="8.5" />
            <circle className="doc-block__reaction-jump-eye" cx="9" cy="10" r="1" />
            <circle className="doc-block__reaction-jump-eye" cx="15" cy="10" r="1" />
            <path d="M8.5 14c1.8 2.2 5.2 2.2 7 0" />
          </svg>
          <span className="doc-block__reaction-jump-count">{emojiReactionCount}</span>
        </button>
      )}
      {/* 右側のホバーメニュー（従来どおり）。左の6点メニューが開いている間は出さない */}
      {!readOnly && isPointerOnRight && !isGripMenuOpen && (
        <BlockActionToolbar
          showDragHandle={showDragHandle}
          blockIndent={blockIndent}
          blockHeading={blockHeading}
          blockEmphasis={blockEmphasis}
          setIsDraggable={setGripActive}
          adjustIndent={adjustIndent}
          setBlockStyle={setBlockStyle}
          variant="hover"
        />
      )}
    </div>
  );
};

/**
 * 描画を減らすため、変わったときだけ描き直す props を絞っている。
 * ここに書いていない props は、変わっても古い値のまま使われてしまうので、
 * 新しい props を足したときは必ずここにも足すこと。
 * （以前は書き手の名前・関数などが抜けており、ハンドルネームを変えても古い名前で記録されていた）
 */
export const DocBlock = React.memo(DocBlockComponent, (prevProps, nextProps) => {
  if (prevProps.doc !== nextProps.doc) return false;
  if (!isSameAuthorInfo(prevProps.currentAuthorInfo, nextProps.currentAuthorInfo)) return false;
  if (prevProps.isFirstInDoc !== nextProps.isFirstInDoc) return false;
  if (prevProps.isLastInDoc !== nextProps.isLastInDoc) return false;
  if (prevProps.onAfterEdit !== nextProps.onAfterEdit) return false;
  if (prevProps.onJumpToNode !== nextProps.onJumpToNode) return false;
  if (prevProps.onGripHover !== nextProps.onGripHover) return false;
  if (prevProps.onDragEnd !== nextProps.onDragEnd) return false;
  // onDragStart は行の位置（index）ごとに作り直されるが、中身は index だけで決まるので比べない
  if (prevProps.dropIndicator !== nextProps.dropIndicator) return false;
  if (prevProps.isDragging !== nextProps.isDragging) return false;
  if (prevProps.isCautiousMode !== nextProps.isCautiousMode) return false;
  if (prevProps.readOnly !== nextProps.readOnly) return false;
  if (prevProps.defaultEmphasis !== nextProps.defaultEmphasis) return false;
  if (prevProps.nodeWithIndex.index !== nextProps.nodeWithIndex.index) return false;
  if (prevProps.nodeWithIndex.id !== nextProps.nodeWithIndex.id) return false;

  const prevNode = prevProps.nodeWithIndex.node;
  const nextNode = nextProps.nodeWithIndex.node;
  if (prevNode.content !== nextNode.content) return false;
  if (prevNode.timestamp !== nextNode.timestamp) return false;
  if (prevNode.reactions !== nextNode.reactions) return false;
  if (prevNode.emojiReactions !== nextNode.emojiReactions) return false;
  if ((prevNode as any).emphasis !== (nextNode as any).emphasis) return false;
  if ((prevNode as any).heading !== (nextNode as any).heading) return false;
  if ((prevNode as any).indent !== (nextNode as any).indent) return false;

  return true;
});

function isSameAuthorInfo(a: AuthorInfo, b: AuthorInfo): boolean {
  return a === b || (a.displayName === b.displayName && a.realName === b.realName && a.userId === b.userId);
}
