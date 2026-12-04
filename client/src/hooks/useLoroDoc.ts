import { useState, useEffect, useRef, useCallback } from 'react';
import { LoroDoc } from 'loro-crdt';
import { createDoc } from '../loro/schema';
import { NodeCache } from '../loro/node-cache';
import { UndoHistory, resolveTargetInfo, type UndoRedoTargetInfo } from '../loro/undo-manager';
import { loadSnapshot, createAutoSave } from '../loro/local-storage';
import { LOCAL_KEYS, localStore } from '../utils/storage';
import {
  initSyncClient,
  getSocketId,
  login,
  type ConnectionState,
  type RoomStatus,
  type RoomError,
} from '../loro/sync-client';
import type { RatioEntry, StreamNodeWithIndex } from '../types';

export function useLoroDoc(
  userName: string | null,
  docId: string,
  isAdmin?: boolean,
  initialRoomStatus: RoomStatus = 'open',
) {
  const docRef = useRef<LoroDoc | null>(null);
  const undoRef = useRef<UndoHistory | null>(null);
  const [nodes, setNodes] = useState<StreamNodeWithIndex[]>([]);
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [userCount, setUserCount] = useState<number>(0);
  const [ratios, setRatios] = useState<RatioEntry[]>([]);
  // ルームの状態。終了・非公開なら閲覧のみ（管理者も書き込めない）
  const [roomStatus, setRoomStatus] = useState<RoomStatus>(initialRoomStatus);
  const isReadOnly = roomStatus !== 'open';
  const isReadOnlyRef = useRef(isReadOnly);
  isReadOnlyRef.current = isReadOnly;
  // ルームに入れなかった理由（存在しない・非公開）
  const [roomError, setRoomError] = useState<RoomError | null>(null);
  // サーバーでの読み込み・保存がうまくいっていない
  const [hasSyncProblem, setHasSyncProblem] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [hasReceivedServerSnapshot, setHasReceivedServerSnapshot] = useState(false);
  const autoSaveRef = useRef<ReturnType<typeof createAutoSave> | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [nextUndoTarget, setNextUndoTarget] = useState<UndoRedoTargetInfo | null>(null);
  const [nextRedoTarget, setNextRedoTarget] = useState<UndoRedoTargetInfo | null>(null);
  const nodesRef = useRef<StreamNodeWithIndex[]>([]);

  const updateUndoRedoStatus = useCallback((customNodes?: StreamNodeWithIndex[]) => {
    const history = undoRef.current;
    const currentNodes = customNodes || nodesRef.current;
    if (history) {
      const u = history.canUndo();
      const r = history.canRedo();
      setCanUndo(u);
      setCanRedo(r);
      setNextUndoTarget(u ? resolveTargetInfo(history.nextUndoItem(), currentNodes) : null);
      setNextRedoTarget(r ? resolveTargetInfo(history.nextRedoItem(), currentNodes) : null);
    } else {
      setCanUndo(false);
      setCanRedo(false);
      setNextUndoTarget(null);
      setNextRedoTarget(null);
    }
  }, []);

  const nodeCacheRef = useRef<NodeCache | null>(null);

  /** 一覧を画面に渡す（前と同じ配列なら描き直さない） */
  const publishNodes = useCallback((next: StreamNodeWithIndex[]) => {
    if (next === nodesRef.current) return next;
    nodesRef.current = next;
    setNodes(next);
    return next;
  }, []);

  /** 全ブロックを読み直す（中身が同じブロックは前のオブジェクトを使い回す） */
  const refreshNodes = useCallback(() => {
    const cache = nodeCacheRef.current;
    if (!cache) return;
    return publishNodes(cache.rebuild());
  }, [publishNodes]);

  // ブラウザ内への保存を予約する。サーバーへの送信は sync-client の
  // subscribeLocalUpdates が自分の変更ごとに差分を送るので、ここでは行わない。
  const triggerSave = useCallback(() => {
    if (!docRef.current) return;
    const doc = docRef.current;
    autoSaveRef.current?.(() => (doc.isDetached() ? null : doc.export({ mode: 'snapshot' })));
  }, []);

  useEffect(() => {
    // 1. Create LoroDoc
    const doc = createDoc();
    docRef.current = doc;
    const nodeCache = new NodeCache(doc);
    nodeCacheRef.current = nodeCache;
    setHasReceivedServerSnapshot(false);

    // 2. Load from LocalStorage
    const saved = loadSnapshot(docId);
    if (saved) {
      try {
        doc.import(saved);
        console.log(`[App] Restored from LocalStorage (docId: ${docId})`);
      } catch (err) {
        console.warn(`[App] Failed to restore from LocalStorage (docId: ${docId}):`, err);
      }
    }

    // 3. Init UndoManager
    const history = new UndoHistory(doc);
    undoRef.current = history;
    // 閲覧のみのときは Ctrl+Z / Ctrl+Y でも文書を変えない
    const cleanupKeys = history.bindKeys(() => !isReadOnlyRef.current);

    // 4. Auto-save
    autoSaveRef.current = createAutoSave(docId, 500);

    // 5. Subscribe to changes
    // 変わったブロックだけを読み直す（NodeCache）。自分の変更も、届いた変更も、ここを通る
    const unsubscribe = doc.subscribe((event) => {
      const nextNodes = publishNodes(nodeCache.applyEvents(event.events));
      updateUndoRedoStatus(nextNodes);
      // Auto-save and broadcast local edits (like typing, D&D, or Undo/Redo)
      // Do not save when the document is in a detached / historical state
      if (event.by === 'local' && !doc.isDetached()) {
        triggerSave();
      }
    });
    const cleanupSync = initSyncClient({
      doc,
      docId,
      isAdmin,
      // 届いた変更は doc.subscribe（上）で一覧に反映される
      onRemoteUpdate: () => {},
      onSnapshotReceived: () => setHasReceivedServerSnapshot(true),
      onConnectionChange: (state) => {
        setConnectionState(state);
        if (state === 'connected' && userName) {
          const attribute = localStore.get(LOCAL_KEYS.userAttribute) ?? '';
          const ageGroup = localStore.get(LOCAL_KEYS.userAge) ?? '';
          login(userName, attribute, ageGroup);
        }
      },
      onUserCountChange: setUserCount,
      onRatioChange: (ratioArray) => {
        const myId = getSocketId();
        setRatios(ratioArray.filter(r => r.id !== myId));
      },
      onRoomStatusChange: setRoomStatus,
      onRoomError: setRoomError,
      onSyncProblemChange: setHasSyncProblem,
    });

    // 7. Initial render
    refreshNodes();
    updateUndoRedoStatus();
    setIsReady(true);
    return () => {
      cleanupKeys();
      cleanupSync();
      unsubscribe();
      undoRef.current = null;
      docRef.current = null;
      nodeCacheRef.current = null;
      setIsReady(false);
      setUserCount(0);
    };
  }, [refreshNodes, publishNodes, docId, userName, isAdmin]);

  /** 取り消し・やり直しを実行し、対象のブロックの情報を返す（閲覧のみのときは何もしない） */
  const runHistory = useCallback((kind: 'undo' | 'redo') => {
    const history = undoRef.current;
    if (isReadOnlyRef.current || !history) return { success: false, target: null };
    const nextItem = kind === 'undo' ? history.nextUndoItem() : history.nextRedoItem();
    const targetInfo = resolveTargetInfo(nextItem, nodesRef.current);
    const res = kind === 'undo' ? history.undo() : history.redo();
    const updatedNodes = refreshNodes();
    updateUndoRedoStatus(updatedNodes);
    return { success: res.success, target: targetInfo };
  }, [refreshNodes, updateUndoRedoStatus]);

  return {
    doc: docRef.current,
    nodes,
    connectionState,
    userCount,
    isReady,
    hasReceivedServerSnapshot,
    refreshNodes,
    triggerSave,
    docId,
    ratios,
    canUndo,
    canRedo,
    nextUndoTarget,
    nextRedoTarget,
    roomStatus,
    isReadOnly,
    roomError,
    hasSyncProblem,
    undo: useCallback(() => runHistory('undo'), [runHistory]),
    redo: useCallback(() => runHistory('redo'), [runHistory]),
  };
}
