import React, { useState, useCallback, useRef, useEffect } from 'react';
import type { EmphasisLevel } from './types';
import { useLoroDoc } from './hooks/useLoroDoc';
import { emitUserAction } from './loro/user-action';
import { useOverflow } from './hooks/useOverflow';
import { useSyncedSplitView } from './hooks/useSyncedSplitView';
import { useAuthSession } from './hooks/useAuthSession';
import { usePersistentFlag } from './hooks/usePersistentFlag';
import { useDragDrop } from './hooks/useDragDrop';
import { useStableCallback } from './hooks/useStableCallback';
import { UserSetup } from './components/UserSetup';
import { SplitView } from './components/SplitView';
import { DocPanel } from './components/DocPanel';
import { ChatPanel } from './components/ChatPanel';
import { ChatInput } from './components/ChatInput';
import { GuideModal } from './components/GuideModal';
import { setDocumentTitle } from './utils/documentTitle';
import { EditNoticeToast } from './components/EditNoticeToast';
import { OutlineSidebar } from './components/OutlineSidebar';
import { ExportDialog } from './components/ExportDialog';
import { ThemeCustomizationMenu } from './components/ThemeCustomizationMenu';

import { AdminPanel } from './components/AdminPanel';
import { SummaryPage } from './components/SummaryPage';
import { CautiousConfirmProvider } from './components/CautiousConfirmModal';
import { POST_MENU_CONFIG } from './config/postMenuConfig';
import { RoomProvider } from './contexts/RoomContext';
import { LogoutDialog } from './components/LogoutDialog';
import type { RoomStatus } from './loro/sync-client';
import type { UndoRedoTargetInfo } from './loro/undo-manager';
import { LOCAL_KEYS, localStore } from './utils/storage';
import { blockDomId, flashElement } from './utils/blockDom';
import { isPersonalMode } from './utils/personalMode';
import { PersonalNav } from './components/PersonalNav';

/** 慎重モードを切り替えたときの案内を出しておく時間 */
const CAUTIOUS_TOOLTIP_MS = 10000;

export const ChatWorkspace: React.FC<{ docId: string; isAdmin: boolean; roomTitle: string; mobileMode?: boolean; summaryPublic?: boolean; roomStatus?: RoomStatus }> = ({ docId, isAdmin, roomTitle, mobileMode = false, summaryPublic = false, roomStatus: initialRoomStatus = 'open' }) => {
  // サマリーの入口：管理画面で「参加者に公開」がオンのとき（管理者として開いたときは常に）表示する
  const canOpenSummary = summaryPublic || isAdmin;
  const openSummary = useCallback(() => {
    emitUserAction({ type: 'summary-open', actionDetails: 'サマリーを表示' });
    const params = new URLSearchParams({ view: 'summary' });
    if (isAdmin) params.set('admin', 'true');
    window.open(`/?${params}#${docId}`, '_blank', 'noopener');
  }, [docId, isAdmin]);
  const {
    realName,
    currentAuthorInfo,
    handleNameOptions,
    userId,
    changeAuthorInfo: handleAuthorInfoChange,
    completeLogin,
    logout,
  } = useAuthSession();
  const [defaultEmphasis] = useState<EmphasisLevel | 'h1'>(0);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'chat' | 'doc'>('chat');
  const [isMobileLayout, setIsMobileLayout] = useState(() => mobileMode || window.matchMedia('(max-width: 480px)').matches);

  const [isGuideOpen, setIsGuideOpen] = useState(false);
  /** 初回に自動でガイドを開いた（まだ記録を送っていない） */
  const guideAutoOpenedRef = useRef(false);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = usePersistentFlag(LOCAL_KEYS.sidebarCollapsed, false);
  const [isCautiousMode, setIsCautiousMode] = usePersistentFlag(LOCAL_KEYS.cautiousMode, true);
  const [cautiousTooltip, setCautiousTooltip] = useState<string | null>(null);

  const toggleCautiousMode = useCallback(() => {
    const next = !isCautiousMode;
    emitUserAction({
      type: 'cautious-mode',
      before: { enabled: isCautiousMode },
      after: { enabled: next },
      actionDetails: next ? '慎重モードをONにしました' : '慎重モードをOFFにしました',
    });
    setIsCautiousMode(next);
    // 改行位置はここで決める（CSS の white-space: pre-line で \n を改行として表示）
    setCautiousTooltip(
      next
        ? 'オンになりました\n他の人が書いた行を編集するとき確認します'
        : 'オフになりました\n他の人が書いた行を編集しても確認しません'
    );
  }, [isCautiousMode]);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    return localStore.get(LOCAL_KEYS.theme) === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStore.set(LOCAL_KEYS.theme, theme);
  }, [theme]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 480px)');
    const handleChange = () => setIsMobileLayout(mobileMode || mediaQuery.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [mobileMode]);

  useEffect(() => {
    if (!cautiousTooltip) return;

    const timer = window.setTimeout(() => {
      setCautiousTooltip(null);
    }, CAUTIOUS_TOOLTIP_MS);

    return () => window.clearTimeout(timer);
  }, [cautiousTooltip]);

  const toggleTheme = useCallback(() => {
    emitUserAction({
      type: 'theme-change',
      before: { theme },
      after: { theme: theme === 'light' ? 'dark' : 'light' },
      actionDetails: `テーマ変更: ${theme} → ${theme === 'light' ? 'dark' : 'light'}`,
    });
    setTheme(prev => (prev === 'light' ? 'dark' : 'light'));
  }, [theme]);

  // チャット入力欄のチェックボックスで切り替える（Ctrl+Enter で送信）
  const [useCtrlEnter, setUseCtrlEnter] = usePersistentFlag(LOCAL_KEYS.useCtrlEnter, false);
  const handleToggleCtrlEnter = useCallback((next: boolean) => {
    if (next !== useCtrlEnter) {
      emitUserAction({
        type: 'ctrl-enter-toggle',
        before: { enabled: useCtrlEnter },
        after: { enabled: next },
        actionDetails: next ? 'Ctrl+Enterで送信にしました' : 'Enterで送信にしました',
      });
    }
    setUseCtrlEnter(next);
  }, [useCtrlEnter, setUseCtrlEnter]);

  /** 目次（サイドバー）の開閉。via：どこから操作したか（開閉ボタン／閉じた目次の上部） */
  const setSidebarCollapsedWithLog = useCallback((next: boolean, via: 'toggle-button' | 'brand') => {
    if (next === isSidebarCollapsed) return;
    emitUserAction({
      type: 'sidebar-toggle',
      before: { collapsed: isSidebarCollapsed },
      after: { collapsed: next, via },
      actionDetails: next ? '目次を閉じました' : '目次を開きました',
    });
    setIsSidebarCollapsed(next);
  }, [isSidebarCollapsed, setIsSidebarCollapsed]);
  const toggleSidebar = useCallback(() => setSidebarCollapsedWithLog(!isSidebarCollapsed, 'toggle-button'), [isSidebarCollapsed, setSidebarCollapsedWithLog]);
  const openSidebar = useCallback(() => setSidebarCollapsedWithLog(false, 'brand'), [setSidebarCollapsedWithLog]);

  // ─── 持ち出す（ダイアログを開いた・閉じた。閉じたときに、コピーかダウンロードをしたかも残す） ───
  const exportedInDialogRef = useRef(false);
  const openExport = useCallback(() => {
    exportedInDialogRef.current = false;
    emitUserAction({ type: 'export-open', actionDetails: '持ち出すを開きました' });
    setIsExportOpen(true);
  }, []);
  const closeExport = useCallback(() => {
    const exported = exportedInDialogRef.current;
    emitUserAction({
      type: 'export-close',
      after: { exported },
      actionDetails: exported ? '持ち出すを閉じました（コピーかダウンロードをした）' : '持ち出すを閉じました（何もせず）',
    });
    setIsExportOpen(false);
  }, []);
  const chatPanelRef = useRef<HTMLDivElement>(null);

  const {
    doc,
    nodes,
    connectionState,
    isReady,
    hasReceivedServerSnapshot,
    triggerSave,
    undo,
    redo,
    canUndo,
    canRedo,
    nextUndoTarget,
    nextRedoTarget,
    roomStatus,
    isReadOnly,
    roomError,
    hasSyncProblem,
  } = useLoroDoc(realName, docId, isAdmin, initialRoomStatus);
  const [isLogoutOpen, setIsLogoutOpen] = useState(false);
  const openLogout = useCallback(() => {
    emitUserAction({ type: 'logout-open', actionDetails: 'ログアウトの確認を開きました' });
    setIsLogoutOpen(true);
  }, []);
  const cancelLogout = useCallback(() => {
    emitUserAction({ type: 'logout-cancel', actionDetails: 'ログアウトをやめました' });
    setIsLogoutOpen(false);
  }, []);

  /** ログアウト：このタブのログイン状態を消してログイン画面に戻る */
  const handleLogout = useCallback((forgetOnDevice: boolean) => {
    emitUserAction({ type: 'logout', actionDetails: forgetOnDevice ? 'ログアウト（端末の記憶も消去）' : 'ログアウト' });
    logout(forgetOnDevice);
    setIsLogoutOpen(false);
  }, [logout]);
  const {
    ratio,
    isDragging,
    containerRef,
    handleMouseDown,
    handleRatioDoubleClick,
    setRatioWithCause,
  } = useSyncedSplitView({ docId, connectionState, isMobileLayout, mobilePanel });
  const { docNodes, chatNodes } = useOverflow(nodes, chatPanelRef, 36);
  const mobileChatNodes = nodes
    .filter(node => node.node.content.trim().length > 0)
    .sort((a, b) => a.node.timestamp - b.node.timestamp);
  React.useEffect(() => {
    if (currentAuthorInfo && isReady) {
      const seen = localStore.get(LOCAL_KEYS.guideSeen);
      if (!seen) {
        guideAutoOpenedRef.current = true;
        setIsGuideOpen(true);
        localStore.set(LOCAL_KEYS.guideSeen, 'true');
      }
    }
  }, [currentAuthorInfo, isReady]);
  // 初回の自動表示の記録は、入室が済んでから送る（入室前に送った記録はサーバーが受け取らないため）
  React.useEffect(() => {
    if (!guideAutoOpenedRef.current || !hasReceivedServerSnapshot) return;
    guideAutoOpenedRef.current = false;
    emitUserAction({ type: 'guide-open', after: { trigger: 'first-visit' }, actionDetails: 'ガイドを表示（初回の自動表示）' });
  }, [hasReceivedServerSnapshot, isGuideOpen]);

  // 目次・行の丸・チャットなど、描画を絞った部品から呼ばれるので、いつも同じ関数を渡しつつ
  // 呼ばれたときは最新の仕切りの位置・行の並びを使う。
  // （以前は部品が古い関数を持ち続け、仕切りを動かしたあとの目次ジャンプで仕切りが動かなかった）
  const handleJumpToNode = useStableCallback((index: number, targetPanel: 'doc' | 'chat', source?: string) => {
    let targetBlockId = '';
    const nodeObj = nodes.find(n => n.index === index);
    if (nodeObj) {
      targetBlockId = nodeObj.id;
    }
    if (source === 'chat-menu-edit') {
      emitUserAction({
        type: 'post-edit-in-doc',
        targetId: targetBlockId,
        before: null,
        after: {
          nodeType: nodeObj?.node.type || 'unknown',
          targetIndex: index,
        },
        actionDetails: `「${POST_MENU_CONFIG.EDIT_IN_DOC_LABEL}」を選択（${nodeObj?.node.type || ''}）`,
      });
    } else {
      emitUserAction({
        type: source === 'minimap' ? 'minimap-jump' : (source === 'outline' ? 'outline-jump' : 'jump-to-node'),
        after: { targetBlockId, targetIndex: index, targetPanel },
        actionDetails: `${source || 'UI'} からジャンプ機能を利用しました。`,
      });
    }

    let delay = 0;
    // ジャンプ先が隠れるほど仕切りが端に寄っているときは、半々（50%）に戻してから飛ぶ。
    // ドキュメントへ飛ぶときも、チャットへ飛ぶときと同じ 50% にそろえている（以前は 40%）
    if (targetPanel === 'doc' && ratio < 0.2) {
      setRatioWithCause(0.5, 'jump');
      delay = 150;
    } else if (targetPanel === 'chat' && ratio > 0.8) {
      setRatioWithCause(0.5, 'jump');
      delay = 150;
    }

    setTimeout(() => {
      const elem = document.getElementById(blockDomId(targetPanel, index));
      if (elem) {
        elem.scrollIntoView({ behavior: 'smooth', block: 'center' });
        flashElement(elem);

        // 4章: ジャンプしたあと、その行の末尾にカーソルを置く【仮】
        if (source === 'chat-menu-edit' && targetPanel === 'doc') {
          const contentEl = elem.querySelector<HTMLElement>('.doc-block__content');
          if (contentEl) {
            contentEl.focus();
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(contentEl);
              if (POST_MENU_CONFIG.CURSOR_POSITION_AFTER_JUMP === 'end') {
                range.collapse(false); // false = 末尾
              } else if (POST_MENU_CONFIG.CURSOR_POSITION_AFTER_JUMP === 'start') {
                range.collapse(true); // true = 先頭
              }
              // select-all のときは collapse しない
              sel.removeAllRanges();
              sel.addRange(range);
            }
          }
        }
      }
    }, delay);
  });

  const handleAfterEdit = useCallback(() => {
    triggerSave();
  }, [triggerSave]);

  const [hoveredHistoryBtn, setHoveredHistoryBtn] = useState<'undo' | 'redo' | null>(null);

  // Undo / Redo ボタンホバー時に対象ブロックをハイライト表示
  useEffect(() => {
    const prevUndoEls = document.querySelectorAll('.history-target-highlight--undo');
    prevUndoEls.forEach(el => el.classList.remove('history-target-highlight--undo'));
    const prevRedoEls = document.querySelectorAll('.history-target-highlight--redo');
    prevRedoEls.forEach(el => el.classList.remove('history-target-highlight--redo'));

    if (!hoveredHistoryBtn) return;

    const target = hoveredHistoryBtn === 'undo' ? nextUndoTarget : nextRedoTarget;
    if (!target) return;

    let elem: HTMLElement | null = null;
    if (target.domId) {
      elem = document.getElementById(target.domId);
    }
    if (!elem && target.nodeIndex !== undefined) {
      elem = document.getElementById(blockDomId(target.panel, target.nodeIndex));
    }

    if (elem) {
      const cls = hoveredHistoryBtn === 'undo' ? 'history-target-highlight--undo' : 'history-target-highlight--redo';
      elem.classList.add(cls);
    }

    return () => {
      if (elem) {
        elem.classList.remove('history-target-highlight--undo', 'history-target-highlight--redo');
      }
    };
  }, [hoveredHistoryBtn, nextUndoTarget, nextRedoTarget]);

  /** 取り消し・やり直しの対象までスクロールし、光らせる */
  const revealHistoryTarget = useCallback((target: UndoRedoTargetInfo | null) => {
    if (!target) return;
    setTimeout(() => {
      const targetId = target.domId || (target.nodeIndex !== undefined ? blockDomId(target.panel, target.nodeIndex) : null);
      const el = targetId ? document.getElementById(targetId) : null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        flashElement(el);
      }
    }, 50);
  }, []);

  const handleExecuteUndo = useCallback(() => {
    emitUserAction({ type: 'undo', actionDetails: '取り消し操作' });
    const { success, target } = undo();
    if (success) revealHistoryTarget(target);
  }, [undo, revealHistoryTarget]);

  const handleExecuteRedo = useCallback(() => {
    emitUserAction({ type: 'redo', actionDetails: 'やり直し操作' });
    const { success, target } = redo();
    if (success) revealHistoryTarget(target);
  }, [redo, revealHistoryTarget]);

  const {
    dragState,
    handleDragStart,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleDragEnd,
  } = useDragDrop(doc, currentAuthorInfo, handleAfterEdit);

  if (!currentAuthorInfo) {
    return <UserSetup docId={docId} onComplete={completeLogin} />;
  }

  if (!isReady) {
    return (
      <div className="loading-screen">
        <div className="loading-spinner" />
        <p>読み込み中...</p>
      </div>
    );
  }

  return (
    <div className={`app ${isSidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'} ${isMobileLayout ? 'mobile-mode' : ''}`} id="app">
      <OutlineSidebar
        nodes={nodes}
        onJumpToNode={handleJumpToNode}
        isCollapsed={isSidebarCollapsed}
        onToggle={toggleSidebar}
        onOpenSidebar={openSidebar}
        roomTitle={roomTitle}
      />

      <header className="app-header" id="app-header">
        <div className="app-header__main-row">

          <div className="app-header__center-toolbar" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {/* 履歴操作 */}
            <div className="toolbar-group" style={{ display: 'flex', gap: '2px' }}>
              <div
                className="history-btn-wrapper"
                onMouseEnter={() => setHoveredHistoryBtn('undo')}
                onMouseLeave={() => setHoveredHistoryBtn(null)}
              >
                <button
                  className="toolbar-btn"
                  onClick={handleExecuteUndo}
                  disabled={!canUndo || isReadOnly}
                  aria-label="取り消し (Ctrl+Z)"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14">
                    <path fill="currentColor" d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C23.77 10.96 18.66 8 12.5 8z" />
                  </svg>
                </button>
                {hoveredHistoryBtn === 'undo' && (
                  <div className="history-tooltip" role="tooltip">
                    <div className="history-tooltip__header">
                      <span>取り消し</span>
                      <span className="history-tooltip__shortcut">Ctrl+Z</span>
                    </div>
                    {canUndo && nextUndoTarget ? (
                      <div className="history-tooltip__body">
                        <div className="history-tooltip__target-row">
                          <span className="history-tooltip__target-badge">
                            📍 {nextUndoTarget.locationLabel}
                          </span>
                          <span className="history-tooltip__action-label">
                            {nextUndoTarget.actionLabel}
                          </span>
                        </div>
                        {nextUndoTarget.snippet ? (
                          <div className="history-tooltip__snippet">
                            {nextUndoTarget.snippet}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="history-tooltip__empty">
                        元に戻せる操作はありません
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div
                className="history-btn-wrapper"
                onMouseEnter={() => setHoveredHistoryBtn('redo')}
                onMouseLeave={() => setHoveredHistoryBtn(null)}
              >
                <button
                  className="toolbar-btn"
                  onClick={handleExecuteRedo}
                  disabled={!canRedo || isReadOnly}
                  aria-label="やり直し (Ctrl+Y)"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14">
                    <path fill="currentColor" d="M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-6.16 0-11.27 2.96-12.87 7.22l2.37.78c1.05-3.19 4.06-5.5 7.6-5.5 1.96 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z" />
                  </svg>
                </button>
                {hoveredHistoryBtn === 'redo' && (
                  <div className="history-tooltip" role="tooltip">
                    <div className="history-tooltip__header">
                      <span>やり直し</span>
                      <span className="history-tooltip__shortcut">Ctrl+Y</span>
                    </div>
                    {canRedo && nextRedoTarget ? (
                      <div className="history-tooltip__body">
                        <div className="history-tooltip__target-row">
                          <span className="history-tooltip__target-badge history-tooltip__target-badge--redo">
                            📍 {nextRedoTarget.locationLabel}
                          </span>
                          <span className="history-tooltip__action-label">
                            {nextRedoTarget.actionLabel}
                          </span>
                        </div>
                        {nextRedoTarget.snippet ? (
                          <div className="history-tooltip__snippet">
                            {nextRedoTarget.snippet}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="history-tooltip__empty">
                        やり直せる操作はありません
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="toolbar-divider" style={{ width: '1px', height: '18px', background: 'var(--border-medium)' }} />

            {/* 各種メタ操作 */}
            <div className="app-header__meta-actions" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div className="cautious-mode-container" title={isCautiousMode ? "慎重モードをオフにする" : "慎重モードをオンにする"} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <span className="cautious-mode-label" style={{ display: 'flex', alignItems: 'center' }}>
                  <svg
                    viewBox="0 0 24 24"
                    width="13"
                    height="13"
                    style={{ marginRight: '4px' }}
                  >
                    <defs>
                      <linearGradient id="leafGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#b8f05a" />
                        <stop offset="100%" stopColor="#7ccf3d" />
                      </linearGradient>
                    </defs>

                    <path
                      d="M12 11
       C11 6.5 7 5.2 3.5 6.2
       C4.2 10.8 7.8 13 12 11Z"
                      fill="url(#leafGradient)"
                    />

                    <path
                      d="M12 11
       C13 7.5 16.8 7.2 20.5 8.6
       C19.8 12.2 16.5 13.4 12 11Z"
                      fill="url(#leafGradient)"
                    />

                    {/* 茎 */}
                    <path
                      d="M12 11V20"
                      stroke="#78c63a"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span className="btn-label-text">慎重モード</span>
                </span>
                <button
                  role="switch"
                  aria-checked={isCautiousMode}
                  className={`cautious-mode-switch ${isCautiousMode ? 'is-active' : ''}`}
                  onClick={toggleCautiousMode}
                >
                  <span className="cautious-mode-switch__thumb" />
                </button>
                {cautiousTooltip && (
                  <div className="cautious-mode-tooltip">
                    {cautiousTooltip}
                  </div>
                )}
              </div>

              <button
                className="guide-toggle-btn"
                onClick={() => { emitUserAction({ type: 'guide-open', after: { trigger: 'button' }, actionDetails: 'ガイドを表示' }); setIsGuideOpen(true); }}
                title="体験ガイドを表示"
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
                <span className="btn-label-text">ガイド</span>
              </button>
              {canOpenSummary && (
                <button className="guide-toggle-btn" onClick={openSummary} title="ルームのサマリーを新しいタブで開く">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
                  </svg>
                  <span className="btn-label-text">サマリー</span>
                </button>
              )}
              <button
                className="guide-toggle-btn"
                onClick={openExport}
                disabled={!hasReceivedServerSnapshot}
                title={hasReceivedServerSnapshot ? '文章を持ち出す' : '同期中です'}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v12" />
                  <path d="m7 10 5 5 5-5" />
                  <path d="M5 21h14" />
                </svg>
                <span className="btn-label-text">{hasReceivedServerSnapshot ? '持ち出す' : '同期中です'}</span>
              </button>

            </div>
          </div>

          <div className="app-header__right" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {isMobileLayout ? (
              <>
                {mobileMode && (
                  <button
                    className="mobile-version-link"
                    onClick={() => {
                      const url = new URL(window.location.href);
                      url.searchParams.delete('mobile');
                      url.hash = docId;
                      window.location.href = url.toString();
                    }}
                    title="パソコン版に戻る"
                  >
                    PC版
                  </button>
                )}
                <button
                  className={`mobile-view-btn ${mobilePanel === 'doc' ? 'is-active' : ''}`}
                  onClick={() => setMobilePanel('doc')}
                  aria-label="ドキュメント表示"
                  aria-pressed={mobilePanel === 'doc'}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 3h9l3 3v15H6z" />
                    <path d="M15 3v4h4" />
                    <path d="M9 12h6M9 16h6" />
                  </svg>
                </button>
                <button
                  className={`mobile-view-btn ${mobilePanel === 'chat' ? 'is-active' : ''}`}
                  onClick={() => setMobilePanel('chat')}
                  aria-label="チャット表示"
                  aria-pressed={mobilePanel === 'chat'}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H7l-4 2 1.5-4A7.5 7.5 0 1 1 20 11.5Z" />
                  </svg>
                </button>
              </>
            ) : (
              <button
                className="mobile-version-link"
                onClick={() => {
                  const url = new URL(window.location.href);
                  url.searchParams.set('mobile', 'true');
                  url.hash = docId;
                  emitUserAction({ type: 'mobile-version-open', actionDetails: 'スマホ版に切り替えました' });
                  // ページを移る前に、記録をサーバーへ送り終えるよう少し待つ
                  window.setTimeout(() => { window.location.href = url.toString(); }, 150);
                }}
                title="スマホ版を開く"
              >
                スマホ版
              </button>
            )}
            {isMobileLayout && (
              <>
                <button
                  className="mobile-header-action"
                  onClick={() => { emitUserAction({ type: 'guide-open', after: { trigger: 'button' }, actionDetails: 'ガイドを表示' }); setIsGuideOpen(true); }}
                  title="体験ガイドを表示"
                  aria-label="体験ガイドを表示"
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="16" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12.01" y2="8" />
                  </svg>
                </button>
                {canOpenSummary && (
                  <button
                    className="mobile-header-action"
                    onClick={openSummary}
                    title="ルームのサマリーを開く"
                    aria-label="ルームのサマリーを開く"
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
                    </svg>
                  </button>
                )}
                <button
                  className="mobile-header-action"
                  onClick={openExport}
                  disabled={!hasReceivedServerSnapshot}
                  title={hasReceivedServerSnapshot ? '文章を持ち出す' : '同期中です'}
                  aria-label={hasReceivedServerSnapshot ? '文章を持ち出す' : '同期中です'}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v12" />
                    <path d="m7 10 5 5 5-5" />
                    <path d="M5 21h14" />
                  </svg>
                </button>
                <button
                  className="mobile-header-action"
                  onClick={toggleTheme}
                  title={theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え'}
                  aria-label={theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え'}
                >
                  {theme === 'light' ? (
                    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                      <path fill="currentColor" d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9c0-.46-.04-.92-.1-1.36-.98 1.37-2.58 2.26-4.4 2.26-2.98 0-5.4-2.42-5.4-5.4 0-1.81.89-3.42 2.26-4.4-.44-.06-.9-.1-1.36-.1z" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                      <path fill="currentColor" d="M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45-1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58c-.39-.39-1.03-.39-1.41 0s-.39 1.03 0 1.41 1.03.39 1.41 0l1.06-1.06c.39-.39.39-1.03 0-1.41s-1.03-.39-1.41 0L5.99 4.58zm12.37 12.37c-.39-.39-1.03-.39-1.41 0s-.39 1.03 0 1.41 1.03.39 1.41 0 1.03-.39 1.41 0l1.06 1.06c.39.39.39 1.03 0 1.41s-1.03.39-1.41 0l-1.06-1.06z" />
                    </svg>
                  )}
                </button>
              </>
            )}
            {!isMobileLayout && isPersonalMode() && <PersonalNav currentDocId={docId} />}
            {!isMobileLayout && <ThemeCustomizationMenu />}
            <button
              className="toolbar-btn theme-toggle-btn"
              onClick={toggleTheme}
              title={theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え'}
              style={{ marginRight: '4px' }}
            >
              {theme === 'light' ? (
                <svg viewBox="0 0 24 24" width="15" height="15">
                  <path fill="currentColor" d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9c0-.46-.04-.92-.1-1.36-.98 1.37-2.58 2.26-4.4 2.26-2.98 0-5.4-2.42-5.4-5.4 0-1.81.89-3.42 2.26-4.4-.44-.06-.9-.1-1.36-.1z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="15" height="15">
                  <path fill="currentColor" d="M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58c-.39-.39-1.03-.39-1.41 0s-.39 1.03 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37c-.39-.39-1.03-.39-1.41 0s-.39 1.03 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41l-1.06-1.06zm1.06-12.37c-.39-.39-1.02-.39-1.41 0l-1.06 1.06c-.39.38-.39 1.02 0 1.41s1.02.39 1.41 0l1.06-1.06c.38-.38.38-1.02 0-1.41zm-12.37 12.37l-1.06 1.06c-.39.39-.39 1.02 0 1.41s1.02.39 1.41 0l1.06-1.06c.39-.38.39-1.02 0-1.41z" />
                </svg>
              )}
            </button>
            {isExportOpen && (
              <ExportDialog
                nodes={nodes}
                roomTitle={roomTitle}
                roomUrl={`${window.location.origin}/#${docId}`}
                isAdmin={isAdmin}
                onClose={closeExport}
                onLog={({ type, order, format, settings, lines }) => {
                  exportedInDialogRef.current = true;
                  const logSettings = order === 'both' ? settings.doc : settings[order];
                  emitUserAction({
                    type: `export-${type}`,
                    actionDetails: JSON.stringify({ order, format, includeAuthor: logSettings.includeAuthor, includeTime: logSettings.includeTime, includeReactions: logSettings.includeReactions, lines }),
                  });
                }}
              />
            )}
            <span className="app-header__user">
              <span>{currentAuthorInfo?.displayName || realName}</span>
            </span>
            <button
              className="guide-toggle-btn logout-btn"
              onClick={openLogout}
              title="ログアウト"
              aria-label="ログアウト"
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <path d="m16 17 5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
              {!isMobileLayout && <span className="btn-label-text">ログアウト</span>}
            </button>
          </div>
        </div>
      </header>

      {/* ルームの状態や、サーバーとのやり取りの問題を知らせる帯 */}
      {roomError ? (
        <div className="room-notice room-notice--error" role="alert">{roomError.message}</div>
      ) : hasSyncProblem ? (
        <div className="room-notice room-notice--error" role="alert">
          サーバーに接続できていません。書き込みは保存されていない可能性があります。自動で接続をやり直しています。
        </div>
      ) : isReadOnly ? (
        <div className="room-notice" role="status">
          {roomStatus === 'closed'
            ? 'このルームは終了しました。閲覧と「持ち出す」だけ利用できます。'
            : 'このルームは非公開になりました。閲覧だけ利用できます。'}
        </div>
      ) : null}

      {isLogoutOpen && (
        <LogoutDialog
          userName={realName || currentAuthorInfo?.displayName || ''}
          onConfirm={handleLogout}
          onCancel={cancelLogout}
        />
      )}

      <main className="app-main" style={{ position: 'relative' }}>
        <div className="split-view-shell">
          {isMobileLayout ? (
            <>
              <div className="mobile-view">
                {mobilePanel === 'doc' ? (
                  <DocPanel
                    nodes={docNodes}
                    doc={doc}
                    currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId: '' }}
                    defaultEmphasis={defaultEmphasis}
                    dragState={dragState}
                    onDragStart={handleDragStart}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onDragEnd={handleDragEnd}
                    onAfterEdit={handleAfterEdit}
                    onJumpToNode={handleJumpToNode}
                    isCautiousMode={isCautiousMode}
                    readOnly
                  />
                ) : (
                  <ChatPanel
                    nodes={mobileChatNodes}
                    doc={doc}
                    userName={currentAuthorInfo?.displayName || ''}
                    userId={userId}
                    currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId }}
                    panelRef={chatPanelRef}
                    ratio={ratio}
                    onAfterEdit={handleAfterEdit}
                    onJumpToNode={handleJumpToNode}
                    isMobile
                    readOnly={isReadOnly}
                  />
                )}
              </div>
              {mobilePanel === 'chat' && !isReadOnly && (
                <div className="split-view__footer">
                  <ChatInput
                    doc={doc}
                    currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId: '' }}
                    handleNameOptions={handleNameOptions}
                    onHandleNameChange={handleAuthorInfoChange}
                    onAfterSend={handleAfterEdit}
                    useCtrlEnter={useCtrlEnter}
                    onToggleCtrlEnter={handleToggleCtrlEnter}
                  />
                </div>
              )}
            </>
          ) : <SplitView
            ratio={ratio}
            onHandleMouseDown={handleMouseDown}
            onHandleDoubleClick={handleRatioDoubleClick}
            containerRef={containerRef}
            isDragging={isDragging}
            docPanel={
              <DocPanel
                nodes={docNodes}
                doc={doc}
                currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId: '' }}
                defaultEmphasis={defaultEmphasis}
                dragState={dragState}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onDragEnd={handleDragEnd}
                onAfterEdit={handleAfterEdit}
                onJumpToNode={handleJumpToNode}
                isCautiousMode={isCautiousMode}
                readOnly={isReadOnly}
              />
            }
            chatPanel={
              <ChatPanel
                nodes={chatNodes}
                doc={doc}
                userName={currentAuthorInfo?.displayName || ''}
                userId={userId}
                currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId }}
                panelRef={chatPanelRef}
                ratio={ratio}
                onAfterEdit={handleAfterEdit}
                onJumpToNode={handleJumpToNode}
                readOnly={isReadOnly}
              />
            }
            onSelectRatio={(newRatio) => setRatioWithCause(newRatio, 'telomere')}
          />}
          {!isMobileLayout && !isReadOnly && <div className="split-view__footer">
            <ChatInput
              doc={doc}
              currentAuthorInfo={currentAuthorInfo || { displayName: '', realName: '', userId: '' }}
              handleNameOptions={handleNameOptions}
              onHandleNameChange={handleAuthorInfoChange}
              onAfterSend={handleAfterEdit}
              useCtrlEnter={useCtrlEnter}
              onToggleCtrlEnter={handleToggleCtrlEnter}
            />
          </div>}
        </div>
      </main>
      <GuideModal isOpen={isGuideOpen} onClose={() => setIsGuideOpen(false)} isMobile={isMobileLayout} />
      <EditNoticeToast />
    </div>
  );
};

interface RoomState {
  loading: boolean;
  error: string | null;
  verifiedDocId: string | null;
  isAdmin: boolean;
  title: string;
  expectedParticipants?: number;
  summaryPublic?: boolean;
  status: RoomStatus;
}

const DEFAULT_ROOM_TITLE = 'Chatment';
const DEFAULT_EXPECTED_PARTICIPANTS = 50;

/** ルームに入れないときの状態 */
const roomErrorState = (error: string): RoomState => ({
  loading: false,
  error,
  verifiedDocId: null,
  isAdmin: false,
  title: DEFAULT_ROOM_TITLE,
  expectedParticipants: DEFAULT_EXPECTED_PARTICIPANTS,
  status: 'open',
});

const isAdminHash = (hash: string) => hash === '#admin' || hash === '#/admin';
/** URL のハッシュからルームの ID を取り出す（#<docId> または #/<docId>） */
const docIdFromHash = (hash: string) => hash.replace(/^#\/?/, '').split('?')[0];

export const App: React.FC = () => {
  // URL のハッシュ（#<docId>・#admin）。変わったら入り直すので、状態として持つ。
  // （以前は管理画面かどうかしか見ておらず、同じタブで別のルームの URL に変えても
  //   画面は前のルームのままで、投稿も前のルームに送られていた）
  const [hash, setHash] = useState(() => window.location.hash);
  const isAdminPanel = isAdminHash(hash);
  const hashDocId = docIdFromHash(hash);
  // 最後に始めた確認の番号。ルームを素早く切り替えたとき、古い確認の結果で上書きしない
  const verifySeqRef = useRef(0);

  const [roomState, setRoomState] = useState<RoomState>({
    ...roomErrorState(''),
    loading: true,
    error: null,
  });

  const verifyRoom = useCallback(async (targetDocId: string) => {
    const seq = ++verifySeqRef.current;
    const isLatest = () => seq === verifySeqRef.current;
    try {
      // 確認が終わるまで前のルームは閉じておく（前のルームへ書き込まないように）
      setRoomState(prev => ({ ...prev, loading: true, error: null, verifiedDocId: null }));

      const res = await fetch(`/api/rooms/${encodeURIComponent(targetDocId)}`);
      if (!isLatest()) return;
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error('指定されたルームが存在しないか、アクセスできません。');
        }
        throw new Error('ルームの接続確認に失敗しました。');
      }
      const room = await res.json();
      if (!isLatest()) return;

      const isAdminParam = new URLSearchParams(window.location.search).get('admin') === 'true';

      // 終了（closed）したルームは閲覧のみで入れる。非公開（hidden）は管理者だけ。
      if (room.status === 'hidden' && !isAdminParam) {
        throw new Error('このルームにはアクセスできません。');
      }

      setRoomState({
        loading: false,
        error: null,
        verifiedDocId: targetDocId,
        isAdmin: isAdminParam,
        title: room.title || DEFAULT_ROOM_TITLE,
        expectedParticipants: room.expectedParticipants || DEFAULT_EXPECTED_PARTICIPANTS,
        summaryPublic: !!room.summaryPublic,
        status: room.status === 'closed' || room.status === 'hidden' ? room.status : 'open',
      });
    } catch (err) {
      if (!isLatest()) return;
      setRoomState(roomErrorState((err instanceof Error && err.message) || 'エラーが発生しました。'));
    }
  }, []);

  useEffect(() => {
    const handleHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  // サマリー画面（/?view=summary#<docId>）。見てよいかはサーバーのAPIが判断する
  const isSummaryView = new URLSearchParams(window.location.search).get('view') === 'summary';

  // タブ名：管理画面は「管理 - Chatment」、ルームは「ルーム名 - Chatment」。
  // サマリー画面はルーム名を自分で受け取るので、SummaryPage の中で設定する
  useEffect(() => {
    if (isSummaryView) return;
    if (isAdminPanel) {
      setDocumentTitle('管理');
    } else {
      setDocumentTitle(roomState.verifiedDocId ? roomState.title : null);
    }
  }, [isAdminPanel, isSummaryView, roomState.verifiedDocId, roomState.title]);

  useEffect(() => {
    if (isAdminPanel || isSummaryView) return;
    if (!hashDocId) {
      // ハッシュが空＝ルームIDなし → エラー
      verifySeqRef.current++; // 確認中のものがあれば、その結果は使わない
      setRoomState(roomErrorState('ルームURLが指定されていません。管理者からルームのURLを受け取ってください。'));
      return;
    }
    verifyRoom(hashDocId);
  }, [isAdminPanel, isSummaryView, verifyRoom, hashDocId]);

  if (isAdminPanel) {
    return <AdminPanel />;
  }

  if (isSummaryView) {
    const isAdminParam = new URLSearchParams(window.location.search).get('admin') === 'true';
    return <SummaryPage key={hashDocId} docId={hashDocId} isAdmin={isAdminParam} />;
  }

  if (roomState.loading) {
    return (
      <div className="loading-screen">
        <div className="loading-spinner" />
        <p>ルームを確認中...</p>
      </div>
    );
  }

  if (roomState.error) {
    return (
      <div className="loading-screen loading-screen--error">
        <div className="loading-screen__icon">⚠️</div>
        <h2 className="loading-screen__title">アクセスできません</h2>
        <p className="loading-screen__message">{roomState.error}</p>
      </div>
    );
  }

  if (roomState.verifiedDocId) {
    return (
      // ルームが変わったら、接続や文書・入力中の内容をすべて作り直す
      <CautiousConfirmProvider key={roomState.verifiedDocId}>
        <RoomProvider expectedParticipants={roomState.expectedParticipants}>
          <ChatWorkspace
            docId={roomState.verifiedDocId}
            isAdmin={roomState.isAdmin}
            roomTitle={roomState.title}
            roomStatus={roomState.status}
            mobileMode={new URLSearchParams(window.location.search).get('mobile') === 'true'}
            summaryPublic={roomState.summaryPublic}
          />
        </RoomProvider>
      </CautiousConfirmProvider>
    );
  }

  return null;
};
